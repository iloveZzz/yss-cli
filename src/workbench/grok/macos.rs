use super::{
    Runtime, Session,
    acp::{self, protocol},
    launch::{self, Installation, RunOptions, Scratch},
    model_changed, not_ready, source,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::Root,
    model::{RelPath, Sha256},
    workbench::{
        agent::ProjectMode,
        agent::acp::{initialize_params, matches_reply, request as acp_request, stdio::Acp},
        agent_protocol::pi::workspace::{Location, Projects},
        agent_protocol::{PiModel, ThinkingLevel},
        assistant_ui::REPLY_GUIDANCE,
        jobs::JobContext,
    },
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, TryLockError},
    thread,
    time::{Duration, Instant},
};

pub(super) struct Entry {
    pub model: PiModel,
    pub display_name: Option<String>,
    pub effort: Option<ThinkingLevel>,
    pub efforts: Vec<ThinkingLevel>,
}

pub(super) struct Catalog {
    pub entries: Vec<Entry>,
    current: String,
}

fn effort(value: &Value) -> Option<ThinkingLevel> {
    serde_json::from_value(value.clone()).ok()
}

impl Catalog {
    fn read(state: &Value) -> Result<Self> {
        let state = state
            .get("models")
            .or_else(|| state["_meta"].get("modelState"))
            .ok_or_else(|| not_ready("catalog", "Grok Build 未返回本会话的模型目录"))?;
        let current = state["currentModelId"]
            .as_str()
            .ok_or_else(|| not_ready("catalog", "无法确认 Grok Build 当前模型"))?;
        let available = state["availableModels"]
            .as_array()
            .ok_or_else(|| not_ready("catalog", "Grok Build 模型目录格式无法核对"))?;
        let mut entries = Vec::new();
        for item in available {
            let Some(model) = item["modelId"]
                .as_str()
                .and_then(|id| PiModel::new("xai", id))
            else {
                continue;
            };
            let meta = &item["_meta"];
            let mut efforts = Vec::new();
            for option in meta["reasoningEfforts"].as_array().into_iter().flatten() {
                let level = option
                    .get("value")
                    .or_else(|| option.get("id"))
                    .and_then(effort);
                if let Some(level) = level
                    && !efforts.contains(&level)
                {
                    efforts.push(level);
                }
            }
            let level = effort(&meta["reasoningEffort"]);
            let effort = if efforts.is_empty() {
                None
            } else {
                level.filter(|level| efforts.contains(level))
            };
            entries.push(Entry {
                model,
                display_name: item["name"]
                    .as_str()
                    .filter(|name| {
                        !name.trim().is_empty()
                            && name.len() <= 256
                            && !name.chars().any(char::is_control)
                    })
                    .map(str::to_owned),
                efforts,
                effort,
            });
        }
        if !entries.iter().any(|entry| entry.model.id == current) {
            return Err(not_ready("catalog", "Grok Build 当前模型不在本会话目录内"));
        }
        Ok(Self {
            entries,
            current: current.into(),
        })
    }

    pub(super) fn select(&self, selected: Option<&PiModel>) -> Result<&Entry> {
        self.entries
            .iter()
            .find(|entry| {
                selected.map_or(entry.model.id == self.current, |model| {
                    model == &entry.model
                })
            })
            .ok_or_else(|| {
                not_ready(
                    "modelUnavailable",
                    "所选 Grok Build 模型已不可用，请重新选择",
                )
            })
    }
}

fn initialize(
    acp: &mut Acp,
    installation: &Installation,
    client_files: bool,
    cancel: &Cancellation,
) -> Result<String> {
    // Grok routes file tools through ACP when both client methods are available.
    // The tool allowlist and FileScope enforce each turn's actual permissions.
    let mut params = initialize_params(client_files);
    params["_meta"] = json!({"clientType":"extension"});
    let response = acp.request("initialize", params, cancel)?;
    let meta = &response["_meta"];
    if response["protocolVersion"] != 1
        || response["agentCapabilities"]["sessionCapabilities"]
            .get("resume")
            .is_none()
        || response["agentCapabilities"]["promptCapabilities"]["embeddedContext"] != true
        || meta["mcpServers"]
            .as_array()
            .is_none_or(|servers| !servers.is_empty())
    {
        return Err(protocol("Grok Build ACP 协议或受控会话能力无法核对"));
    }
    if !response["authMethods"]
        .as_array()
        .is_some_and(|methods| methods.iter().any(|method| method["id"] == "cached_token"))
    {
        return Err(launch::credentials());
    }
    acp.request(
        "authenticate",
        json!({
            "methodId":"cached_token", "_meta":{"headless":true}
        }),
        cancel,
    )
    .map_err(|error| {
        if error
            .context
            .get("grokIssue")
            .is_some_and(|issue| issue == "credentials")
        {
            launch::credentials()
        } else {
            error
        }
    })?;
    let account = acp.request("_x.ai/auth/info", json!({}), cancel)?;
    let identity = |key: &str| {
        account[key].as_str().filter(|value| {
            !value.trim().is_empty() && value.len() <= 512 && !value.chars().any(char::is_control)
        })
    };
    let (Some(principal), Some(kind)) = (identity("principalId"), identity("principalType")) else {
        return Err(not_ready(
            "credentials",
            "Grok Build 未返回可核验的登录身份",
        ));
    };
    if !account["userBlockedReason"].is_null()
        || account["teamBlockedReasons"]
            .as_array()
            .is_some_and(|reasons| !reasons.is_empty())
    {
        return Err(not_ready(
            "modelAccess",
            "当前 Grok Build 登录身份无法使用模型服务",
        ));
    }
    // Persist a one-way identifier scoped to the CLI and auth profile. Account
    // labels and credential material never enter workbench records.
    let fields = json!([
        installation.identity(),
        kind,
        principal,
        identity("teamId"),
        identity("organizationId")
    ]);
    Ok(Sha256::of(fields.to_string().as_bytes()).as_str().into())
}

fn new_session(acp: &mut Acp, cwd: &Path, cancel: &Cancellation) -> Result<Value> {
    acp.request("session/new", json!({"cwd":cwd,"mcpServers":[]}), cancel)
}

fn session_id(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|value| {
            (1..=128).contains(&value.len())
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        })
        .ok_or_else(|| protocol("Grok Build 原生会话标识无法核对"))
}

fn close_session(acp: &mut Acp, id: &str, cancel: &Cancellation) {
    let _ = acp.request("session/close", json!({"sessionId":id}), cancel);
}

type Probe = (Installation, Catalog, String);
type CachedProbe = (Vec<PathBuf>, Instant, Arc<Probe>);
static PROBE: Mutex<Option<CachedProbe>> = Mutex::new(None);

pub(super) fn inspect_cached(
    cancel: &Cancellation,
    protected: &[PathBuf],
    refresh: bool,
) -> Result<Arc<Probe>> {
    let started = Instant::now();
    let mut cache = loop {
        cancel.check()?;
        match PROBE.try_lock() {
            Ok(value) => break value,
            Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(20)),
            Err(TryLockError::Poisoned(_)) => return Err(protocol("Grok Build 探测状态失效")),
        }
    };
    if let Some((scope, completed, probe)) = &*cache
        && scope == protected
        && completed.elapsed() < Duration::from_secs(20)
        && (!refresh || *completed >= started)
        && probe.0.matches_cached_probe()
    {
        return Ok(probe.clone());
    }
    *cache = None;
    let probe = Arc::new(inspect(cancel, protected)?);
    *cache = Some((protected.to_vec(), Instant::now(), probe.clone()));
    Ok(probe)
}

fn inspect(
    cancel: &Cancellation,
    protected: &[PathBuf],
) -> Result<(Installation, Catalog, String)> {
    let installation = Installation::discover(protected, cancel)?;
    let (catalog, identity) = (|| -> Result<(Catalog, String)> {
        let scratch = Scratch::new()?;
        let sessions = launch::storage(scratch.path(), "catalog-sessions")?;
        let cwd = launch::storage(scratch.path(), "catalog-cwd")?;
        let mut acp = installation.start(&scratch, &cwd, &sessions, None, cancel)?;
        let identity = initialize(&mut acp, &installation, false, cancel)?;
        let session = new_session(&mut acp, &cwd, cancel)?;
        let id = session_id(&session["sessionId"])?;
        let mut catalog = Catalog::read(&session)?;
        if let Some(default) = installation.configured_default()
            && catalog
                .entries
                .iter()
                .any(|entry| entry.model.id == default)
        {
            catalog.current = default.to_owned();
        }
        close_session(&mut acp, id, cancel);
        acp.stop()?;
        installation.revalidate(cancel)?;
        Ok((catalog, identity))
    })()
    .map_err(|error| {
        error
            .context("executable", installation.binary.display())
            .context("version", &installation.version)
    })?;
    Ok((installation, catalog, identity))
}

fn activate_session(
    acp: &mut Acp,
    cwd: &Path,
    saved: Option<&Session>,
    cancel: &Cancellation,
) -> Result<(String, Value)> {
    if let Some(saved) = saved {
        let id = session_id(&json!(saved.id))?.to_owned();
        let listed = acp
            .request("session/list", json!({"cwd":cwd}), cancel)
            .map_err(|error| error.context("grokResume", "unverified"))?;
        let exists = listed["sessions"].as_array().is_some_and(|items| {
            items.iter().any(|item| {
                item["sessionId"] == id
                    && item["cwd"]
                        .as_str()
                        .is_some_and(|path| Path::new(path) == cwd)
            })
        });
        if !exists {
            return Err(not_ready(
                "resumeUnavailable",
                "无法继续原 Grok Build 会话，请保留草稿或明确新建",
            ));
        }
        let response = acp
            .request(
                "session/resume",
                json!({
                    "sessionId":id,"cwd":cwd,"mcpServers":[]
                }),
                cancel,
            )
            .map_err(|error| error.context("grokResume", "unverified"))?;
        if response
            .get("sessionId")
            .is_some_and(|actual| actual != &id)
        {
            return Err(not_ready(
                "resumeUnavailable",
                "Grok Build 实际打开的会话与原会话不符",
            ));
        }
        return Ok((id, response));
    }
    let response = new_session(acp, cwd, cancel)?;
    let id = session_id(&response["sessionId"])?.to_owned();
    Ok((id, response))
}

fn check_session_model(
    acp: &mut Acp,
    session_id: &str,
    state: &Value,
    model: &PiModel,
    select_default: bool,
    selected_effort: Option<ThinkingLevel>,
    cancel: &Cancellation,
) -> Result<Option<ThinkingLevel>> {
    let catalog = Catalog::read(state)?;
    let same_model = catalog.current == model.id;
    if select_default && !same_model {
        return Err(model_changed());
    }
    let entry = catalog.select(Some(model))?;
    if selected_effort.is_some_and(|level| !entry.efforts.contains(&level)) {
        return Err(not_ready(
            "thinkingUnavailable",
            "所选 Grok Build 推理档位已不可用",
        ));
    }
    let config = |state: &Value, id: &str| {
        state["configOptions"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == id))
            .and_then(|item| item.get("currentValue"))
            .cloned()
    };
    let mut set = |id: &str, value: Value| {
        acp.request(
            "session/set_config_option",
            json!({"sessionId":session_id,"configId":id,"value":value}),
            cancel,
        )
    };
    let mut state = state.clone();
    if !same_model {
        state = set("model", json!(model.id))?;
    }
    let mut actual = config(&state, "reasoning_effort")
        .as_ref()
        .and_then(effort)
        .or_else(|| same_model.then_some(entry.effort).flatten());
    if let Some(level) = selected_effort
        && actual != Some(level)
    {
        state = set("reasoning_effort", json!(level))?;
        actual = config(&state, "reasoning_effort").as_ref().and_then(effort);
    }
    if config(&state, "model").map_or(!same_model, |value| value != model.id)
        || selected_effort.is_some_and(|level| actual != Some(level))
    {
        return Err(not_ready(
            "modelUnavailable",
            "无法确认 Grok Build 本轮实际模型和推理档位",
        ));
    }
    Ok(actual)
}

struct Output<'a> {
    context: &'a JobContext,
    scope: FileScope<'a>,
    flush_at: Option<Instant>,
    tools: HashMap<String, ToolCall>,
    file_errors: HashMap<String, ToolIssue>,
    local_tools: usize,
    permission_rejected: bool,
    message_ids: HashMap<String, usize>,
    message_count: usize,
    active_message: Option<usize>,
    plan_events: HashSet<String>,
    plan_count: usize,
    last_plan: String,
}

#[derive(PartialEq, Eq, Default, Clone)]
struct ToolCall {
    title: Option<String>,
    operation: Option<&'static str>,
    display_path: Option<String>,
    status: &'static str,
    issue: Option<ToolIssue>,
}

#[derive(PartialEq, Eq, Clone)]
struct ToolIssue {
    code: String,
    message: String,
    hint: &'static str,
}

impl From<YssError> for ToolIssue {
    fn from(error: YssError) -> Self {
        let code = error
            .context
            .get("grokToolCode")
            .or_else(|| error.context.get("piErrorCode"))
            .map(String::as_str)
            .unwrap_or(match error.code {
                ErrorCode::ConcurrentChange => "workspace_changed",
                ErrorCode::UnsafePath => "protected_path",
                ErrorCode::RecoveryRequired => "recovery_required",
                _ => "file_operation_failed",
            });
        let (message, hint) = match code {
            "permission_denied" => ("此操作未获得本轮授权。", "检查本轮工程权限后再继续。"),
            "project_read_only" => (
                error.message.as_str(),
                "如需修改文件，请在运行设置中核对工程编辑授权。",
            ),
            "path_not_reviewable" => (
                "此文件被 Git 忽略，无法纳入本轮改动审阅。",
                "请选择本轮可审阅的文件。",
            ),
            "missing_path" => (error.message.as_str(), "确认相对路径及文件是否存在。"),
            "workspace_changed" => (error.message.as_str(), "重新读取目标文件并核对工程状态。"),
            "recovery_required" => (error.message.as_str(), "请查看执行详情并核对恢复状态。"),
            _ => (error.message.as_str(), "检查本轮主工程及目标路径后再继续。"),
        };
        Self {
            code: code.to_owned(),
            message: message.to_owned(),
            hint,
        }
    }
}

fn activity_id(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|id| !id.trim().is_empty() && id.len() <= 256 && !id.chars().any(char::is_control))
}

fn tool_meta(update: &Value) -> &Value {
    &update["_meta"]["x.ai/tool"]
}

fn native_file_operation(update: &Value) -> Option<&'static str> {
    let meta = tool_meta(update);
    if meta["namespace"] != "grok_build" {
        return None;
    }
    match meta["name"].as_str()? {
        "read_file" => Some("read"),
        "write" => Some("write"),
        "search_replace" => Some("edit"),
        _ => None,
    }
}

fn activity_text(text: &str, limit: usize) -> String {
    text.trim()
        .chars()
        .take(limit)
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect()
}

impl ToolCall {
    fn merge(&mut self, update: &Value, scope: FileScope<'_>) {
        if let Some(title) = update["title"]
            .as_str()
            .map(str::trim)
            .filter(|title| !title.is_empty())
        {
            self.title = Some(activity_text(title, 180));
        }
        let native = native_file_operation(update);
        let operation = native.or_else(|| match update["kind"].as_str()? {
            "read" => Some("read"),
            "edit" => Some("edit"),
            "search" => Some("grep"),
            "execute" => Some("command"),
            "fetch" => Some("fetch"),
            "delete" => Some("delete"),
            "move" => Some("move"),
            _ => None,
        });
        if operation.is_some() {
            self.operation = operation;
        }
        if native.is_some() {
            self.display_path = scope
                .relative(&tool_meta(update)["input"]["path"])
                .ok()
                .map(|path| path.as_str().to_owned())
                .or_else(|| self.display_path.take());
        }
        if matches!(self.status, "completed" | "failed") {
            return;
        }
        self.status = match update["status"].as_str() {
            Some("completed") => "completed",
            Some("failed") => "failed",
            Some("in_progress") => "inProgress",
            _ if self.status.is_empty() => "pending",
            _ => self.status,
        };
    }

    fn event(&self, id: &str) -> Value {
        let display_path = self
            .display_path
            .as_deref()
            .map(|path| activity_text(path, 256));
        let message = if matches!(self.operation, Some("read" | "write" | "edit")) {
            display_path.as_deref().unwrap_or_default()
        } else {
            self.title.as_deref().unwrap_or("Grok Build 工具活动")
        };
        json!({
            "id": id, "toolCallId": id, "status": self.status, "operation": self.operation,
            "message": message, "displayPath": display_path,
            "error": self.issue.as_ref().map(|issue| &issue.message),
            "errorCode": self.issue.as_ref().map(|issue| &issue.code),
            "hint": self.issue.as_ref().map(|issue| issue.hint),
        })
    }
}

fn public_plan(update: &Value) -> Option<(String, Vec<Value>)> {
    const MAX_ENTRIES: usize = 24;
    let entries = update["entries"].as_array()?;
    let mut lines = Vec::new();
    let mut steps = Vec::new();
    for entry in entries.iter().take(MAX_ENTRIES) {
        let (status, label) = match entry["status"].as_str() {
            Some("pending") => ("pending", "待处理"),
            Some("in_progress") => ("inProgress", "进行中"),
            Some("completed") => ("completed", "已完成"),
            _ => continue,
        };
        let Some(text) = entry["content"].as_str() else {
            continue;
        };
        let title = activity_text(text, 240);
        if !title.is_empty() {
            lines.push(format!("{label} · {title}"));
            steps.push(json!({"title":title,"status":status}));
        }
    }
    if lines.is_empty() {
        return None;
    }
    if entries.len() > MAX_ENTRIES {
        lines.push(format!("另有 {} 项", entries.len() - MAX_ENTRIES));
    }
    Some((lines.join("\n"), steps))
}

impl Output<'_> {
    fn next_message(&mut self, raw_id: &Value) -> usize {
        let id = if let Some(id) = activity_id(raw_id) {
            *self.message_ids.entry(id.into()).or_insert_with(|| {
                self.message_count += 1;
                self.message_count
            })
        } else {
            self.active_message.unwrap_or_else(|| {
                self.message_count += 1;
                self.message_count
            })
        };
        self.active_message = Some(id);
        id
    }

    fn update_tool(&mut self, id: &str, change: impl FnOnce(&mut ToolCall)) -> Result<()> {
        let tool = self.tools.entry(id.into()).or_default();
        let previous = tool.clone();
        change(tool);
        if *tool != previous {
            let event = tool.event(id);
            self.flush()?;
            self.context.emit("piTool", event)?;
        }
        Ok(())
    }

    fn next_local_tool(&mut self) -> String {
        self.local_tools += 1;
        format!("yss-grok-file-{}", self.local_tools)
    }

    fn permission_denied(&mut self, update: &Value, error: YssError) -> Result<()> {
        self.permission_rejected = true;
        let id = activity_id(&update["toolCallId"])
            .map(str::to_owned)
            .unwrap_or_else(|| self.next_local_tool());
        let scope = self.scope;
        self.update_tool(&id, |tool| {
            tool.merge(update, scope);
            tool.status = "failed";
            tool.issue = Some(error.into());
        })
    }

    fn file_error(
        &mut self,
        operation: &'static str,
        path: Option<&str>,
        error: YssError,
    ) -> Result<()> {
        let issue = ToolIssue::from(error);
        let mut matches = self.tools.iter().filter(|(_, tool)| {
            path.is_some()
                && tool.display_path.as_deref() == path
                && matches!(tool.status, "pending" | "inProgress")
                && (tool.operation == Some(operation) || tool.operation == Some("edit"))
        });
        if let Some((id, _)) = matches.next()
            && matches.next().is_none()
        {
            // An edit can probe the file before creating it. Publish the error
            // when the correlated tool reports failure.
            self.file_errors.insert(id.clone(), issue);
            return Ok(());
        }
        let id = self.next_local_tool();
        self.update_tool(&id, |tool| {
            tool.operation = Some(operation);
            tool.display_path = path.map(str::to_owned);
            tool.status = "failed";
            tool.issue = Some(issue);
        })
    }

    fn apply(&mut self, update: &Value, meta: &Value) -> Result<()> {
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                if let Some(text) = update["content"]["text"].as_str()
                    && !text.is_empty()
                {
                    let item_id =
                        format!("grok-response-{}", self.next_message(&update["messageId"]));
                    self.flush_at =
                        self.context
                            .emit_pi_delta("item/agentMessage/delta", &item_id, text)?;
                }
            }
            Some("tool_call" | "tool_call_update") => {
                let Some(id) = activity_id(&update["toolCallId"]) else {
                    return Ok(());
                };
                let scope = self.scope;
                let rejected = update["_meta"]["toolNotRun"] == "rejected";
                self.permission_rejected |= rejected;
                let file_error = matches!(update["status"].as_str(), Some("failed" | "completed"))
                    .then(|| self.file_errors.remove(id))
                    .flatten();
                self.update_tool(id, |tool| {
                    tool.merge(update, scope);
                    if tool.status == "failed" && tool.issue.is_none() {
                        tool.issue = Some(file_error.unwrap_or_else(|| {
                            if rejected {
                                denied("permission_denied", "Grok Build 拒绝了此操作的授权").into()
                            } else {
                                ToolIssue {
                                    code: "grok_tool_failed".into(),
                                    message: "Grok Build 报告此工具执行失败。".into(),
                                    hint: "核对本轮日志和工程内容，再继续处理。",
                                }
                            }
                        }));
                    }
                })?;
            }
            Some("plan") => {
                if activity_id(&meta["eventId"])
                    .is_some_and(|id| !self.plan_events.insert(id.into()))
                {
                    return Ok(());
                }
                // ACP thought chunks can carry either a summary or raw reasoning.
                // Plan entries are separately identified as user-facing progress.
                let Some((plan, steps)) =
                    public_plan(update).filter(|(plan, _)| *plan != self.last_plan)
                else {
                    return Ok(());
                };
                self.active_message = None;
                self.plan_count += 1;
                self.flush()?;
                self.context.emit("item/completed", json!({"item":{
                    "id": format!("grok-plan-{}", self.plan_count), "type":"grokProgress", "text":plan
                }}))?;
                if self.context.bot {
                    self.context.emit("piPlan", json!({"steps":steps}))?;
                }
                self.last_plan = plan;
            }
            _ => {}
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<()> {
        if self.flush_at.take().is_some() {
            self.context.flush_pi_delta()?;
        }
        Ok(())
    }
}

fn prompt_update<'a>(frame: &'a Value, session_id: &str, prompt_id: &str) -> Option<&'a Value> {
    let params = &frame["params"];
    if frame["method"] != "session/update"
        || params["sessionId"] != session_id
        || params["_meta"]
            .get("promptId")
            .is_some_and(|value| value != prompt_id)
    {
        return None;
    }
    let update = &params["update"];
    matches!(
        update["sessionUpdate"].as_str(),
        Some("agent_message_chunk" | "tool_call" | "tool_call_update" | "plan")
    )
    .then_some(update)
}

fn terminal(reason: &str) -> Option<Result<()>> {
    match reason {
        "end_turn" => Some(Ok(())),
        "cancelled" => Some(Err(YssError::new(
            ErrorCode::Cancelled,
            "Grok Build 已确认停止",
        ))),
        "max_tokens" | "max_turn_requests" => Some(Err(not_ready(
            "responseLimit",
            "Grok Build 已达到轮次或上下文限制",
        ))),
        "refusal" => Some(Err(not_ready("responseRefused", "Grok Build 拒绝完成任务"))),
        _ => None,
    }
}

fn permission_interruption() -> YssError {
    not_ready("toolDenied", "Grok Build 因工具操作被拒绝结束本轮")
}

fn notification_terminal(frame: &Value, prompt_id: &str) -> Option<Result<()>> {
    let params = &frame["params"];
    let update = &params["update"];
    let reason = match frame["method"].as_str()? {
        "x.ai/session/prompt_complete" | "_x.ai/session/prompt_complete"
            if params["promptId"] == prompt_id =>
        {
            params["stopReason"].as_str()
        }
        "x.ai/session_notification" | "_x.ai/session_notification" | "_x.ai/session/update"
            if update["sessionUpdate"] == "turn_completed"
                && (update["prompt_id"] == prompt_id || update["promptId"] == prompt_id) =>
        {
            update["stop_reason"]
                .as_str()
                .or_else(|| update["stopReason"].as_str())
        }
        _ => None,
    }?;
    match reason {
        "cancelled" if params["_meta"]["cancellationCategory"] == "PermissionRejected" => {
            Some(Err(permission_interruption()))
        }
        "rate_limit" => Some(Err(acp::rate_limited())),
        "error" => Some(Err(not_ready(
            "responseError",
            "Grok Build 已结束本轮并报告模型请求失败",
        ))),
        _ => terminal(reason),
    }
}

#[allow(clippy::too_many_arguments)]
fn prompt(
    acp: &mut Acp,
    id: &str,
    request: &str,
    source: Option<Value>,
    handoff: Option<&str>,
    scope: FileScope<'_>,
    files: Option<&FileAccess<'_>>,
    context: &JobContext,
    before_prompt: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let request_id = acp.id();
    let prompt_id = format!("yss-{}", context.id);
    let mut content = vec![
        json!({"type":"text","text":request}),
        json!({"type":"text","text":REPLY_GUIDANCE}),
    ];
    content.extend(source);
    let request = acp.prepare_frame(&acp_request(
        request_id,
        "session/prompt",
        json!({"sessionId":id,"prompt":content,"_meta":{"promptId":prompt_id,"requestId":prompt_id}}),
    ))?;
    before_prompt()?;
    context.cancel.check()?;
    context.mark_agent_dispatching()?;
    let uncertain = |error: YssError| error.context("agentUncertain", "true");
    acp.send_prepared(&request, &context.cancel)
        .map_err(uncertain)?;
    context.trace("grokPromptSent");
    let mut submitted = false;
    let mut confirm_submission = || -> Result<()> {
        if !submitted {
            context.mark_agent_dispatched(handoff).map_err(uncertain)?;
            submitted = true;
        }
        Ok(())
    };
    let stop_signal = Cancellation::new();
    let mut stop_deadline = None;
    let mut response_completion = None;
    let mut notification_completion = None;
    let mut drain_until = None;
    let mut output = Output {
        context,
        scope,
        flush_at: None,
        tools: HashMap::new(),
        file_errors: HashMap::new(),
        local_tools: 0,
        permission_rejected: false,
        message_ids: HashMap::new(),
        message_count: 0,
        active_message: None,
        plan_events: HashSet::new(),
        plan_count: 0,
        last_plan: String::new(),
    };
    let deadline = Instant::now() + Duration::from_secs(30 * 60);
    loop {
        let now = Instant::now();
        if context.cancel.is_cancelled() && stop_deadline.is_none() && drain_until.is_none() {
            // A completion can already be waiting on stdout while the cancel
            // notification fails to write to a closing pipe.
            let _ = acp.send(
                json!({
                    "jsonrpc":"2.0","method":"session/cancel",
                    "params":{"sessionId":id,"_meta":{"cancelTrigger":"ctrl_c"}}
                }),
                &stop_signal,
            );
            stop_deadline = Some(now + Duration::from_secs(2));
        }
        let limit = drain_until.or(stop_deadline).unwrap_or(deadline);
        if now >= limit {
            break;
        }
        let poll = limit
            .min(now + Duration::from_millis(100))
            .min(output.flush_at.unwrap_or(limit));
        let frame = match acp.receive(&stop_signal, poll) {
            Ok(frame) => frame,
            Err(_) if drain_until.is_some() => break,
            Err(error) => {
                output.flush().map_err(uncertain)?;
                return Err(uncertain(error));
            }
        };
        if output.flush_at.is_some_and(|at| Instant::now() >= at) {
            output.flush().map_err(uncertain)?;
        }
        let Some(frame) = frame else {
            continue;
        };
        if matches_reply(&frame, request_id) && response_completion.is_none() {
            let result = if let Some(error) = frame.get("error") {
                Err(acp::remote_error(error))
            } else {
                confirm_submission()?;
                frame["result"]["stopReason"]
                    .as_str()
                    .and_then(terminal)
                    .unwrap_or_else(|| {
                        Err(uncertain(protocol("Grok Build 返回的停止原因无法核对")))
                    })
            };
            response_completion = Some(result);
            drain_until.get_or_insert_with(|| Instant::now() + Duration::from_millis(350));
            continue;
        }
        if frame.get("id").is_some() {
            if response_completion.is_none()
                && notification_completion.is_none()
                && FileScope::supports(&frame, id)
            {
                if !context.cancel.is_cancelled() {
                    confirm_submission()?;
                }
                scope
                    .handle(
                        files,
                        &mut output,
                        acp,
                        &frame,
                        &context.cancel,
                        &stop_signal,
                    )
                    .map_err(uncertain)?;
                continue;
            }
            acp.block_agent_request(&frame, &stop_signal)
                .map_err(uncertain)?;
            continue;
        }
        let params = &frame["params"];
        if params["sessionId"] != id {
            continue;
        }
        // This subprocess runs one prompt. Setup consumes notifications while
        // establishing the session, and ACP resume does not replay history.
        if let Some(update) = prompt_update(&frame, id, &prompt_id) {
            confirm_submission()?;
            output.apply(update, &params["_meta"]).map_err(uncertain)?;
        } else if notification_completion.is_none()
            && let Some(result) = notification_terminal(&frame, &prompt_id)
        {
            confirm_submission()?;
            notification_completion = Some(result);
            drain_until.get_or_insert_with(|| Instant::now() + Duration::from_millis(350));
        }
    }
    output.flush().map_err(uncertain)?;
    // The original ACP response is authoritative when valid. A correlated Grok
    // completion can settle the turn if that response was missing or unreadable.
    let result = match response_completion {
        Some(Err(error)) if error.context.contains_key("agentUncertain") => {
            notification_completion.unwrap_or(Err(error))
        }
        Some(Err(error)) if error.code == ErrorCode::Cancelled => match notification_completion {
            Some(Err(cause))
                if cause
                    .context
                    .get("grokIssue")
                    .is_some_and(|issue| issue == "toolDenied") =>
            {
                Err(cause)
            }
            _ => Err(error),
        },
        Some(result) => result,
        None => notification_completion.unwrap_or_else(|| {
            Err(uncertain(protocol(
                "无法确认 Grok Build 本轮结果，请核对原执行记录",
            )))
        }),
    };
    let result = result.map_err(|error| {
        if error.code == ErrorCode::Cancelled
            && stop_deadline.is_none()
            && output.permission_rejected
        {
            permission_interruption()
        } else {
            error
        }
    });
    if !result
        .as_ref()
        .is_err_and(|error| error.context.contains_key("agentUncertain"))
    {
        context.mark_agent_settled().map_err(uncertain)?;
    }
    result
}

#[derive(Clone, Copy)]
struct FileScope<'a> {
    project_root: &'a Path,
    session_cwd: &'a Path,
    backup: bool,
}

struct FileAccess<'a> {
    projects: Projects,
    project_id: &'a str,
    profile: &'a Path,
    excluded: &'a [PathBuf],
    progress_reply: std::cell::RefCell<Option<Value>>,
}

fn denied(code: &str, message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message).context("grokToolCode", code)
}

impl FileScope<'_> {
    fn progress_path(self, value: &Value) -> bool {
        self.backup
            && value.as_str().is_some_and(|value| {
                let path = Path::new(value);
                let relative = if path.is_absolute() {
                    path.strip_prefix(self.session_cwd).ok()
                } else {
                    Some(path)
                };
                relative.is_some_and(|path| {
                    path == Path::new(super::super::quality_loop::GROK_PROGRESS_PATH)
                })
            })
    }

    fn supports(frame: &Value, session: &str) -> bool {
        frame["params"]["sessionId"] == session
            && matches!(
                frame["method"].as_str(),
                Some("fs/read_text_file" | "fs/write_text_file" | "session/request_permission")
            )
    }

    fn relative(self, value: &Value) -> Result<RelPath> {
        let value = value
            .as_str()
            .filter(|path| !path.is_empty())
            .ok_or_else(|| denied("invalid_path", "找不到工具请求的文件路径。"))?;
        let path = Path::new(value);
        let relative = if path.is_absolute() {
            path.strip_prefix(self.session_cwd)
                .or_else(|_| path.strip_prefix(self.project_root))
                .ok()
                .and_then(Path::to_str)
                .ok_or_else(|| denied("path_outside_scope", "文件路径须位于本轮主工程。"))?
        } else {
            value
        };
        let relative = RelPath::new(relative.strip_prefix("./").unwrap_or(relative))
            .map_err(|_| denied("invalid_path", "文件路径须是本轮主工程中的有效相对路径。"))?;
        if relative.as_str().split('/').any(source::protected_name) {
            return Err(denied(
                "protected_path",
                "工作台已拒绝操作，目标路径受保护。",
            ));
        }
        Ok(relative)
    }

    fn permission(
        self,
        files: Option<&FileAccess<'_>>,
        output: &mut Output<'_>,
        params: &Value,
        cancel: &Cancellation,
    ) -> Result<Value> {
        let cancelled = || json!({"outcome":{"outcome":"cancelled"}});
        if cancel.is_cancelled() {
            return Ok(cancelled());
        }
        let tool = &params["toolCall"];
        let option = |selection: &str| {
            params["options"]
                .as_array()?
                .iter()
                .find(|option| option["kind"] == selection)?["optionId"]
                .as_str()
                .map(|id| json!({"outcome":{"outcome":"selected","optionId":id}}))
        };
        let authorization = (|| {
            let reading = match (tool["kind"].as_str(), native_file_operation(tool)) {
                (Some("read"), Some("read")) => true,
                (Some("edit"), Some("edit" | "write")) => false,
                _ => return Err(denied("permission_denied", "工具不在本轮授权范围内。")),
            };
            let files = files.ok_or_else(read_only)?;
            let path = &tool_meta(tool)["input"]["path"];
            if !self.progress_path(path) {
                let target = files.target(&self.relative(path)?)?;
                if !reading && target.mode() != ProjectMode::Edit {
                    return Err(read_only());
                }
            }
            option("allow_once").ok_or_else(|| {
                denied(
                    "permission_unavailable",
                    "Grok Build 未提供本次操作的单次授权选项。",
                )
            })
        })();
        match authorization {
            Ok(outcome) => Ok(outcome),
            Err(error) => {
                output.permission_denied(tool, error)?;
                Ok(option("reject_once").unwrap_or_else(cancelled))
            }
        }
    }

    fn handle(
        self,
        files: Option<&FileAccess<'_>>,
        output: &mut Output<'_>,
        acp: &mut Acp,
        frame: &Value,
        cancel: &Cancellation,
        reply: &Cancellation,
    ) -> Result<()> {
        let params = &frame["params"];
        let id = &frame["id"];
        if frame["method"] == "session/request_permission" {
            let outcome = self.permission(files, output, params, cancel)?;
            return acp.send(json!({"jsonrpc":"2.0","id":id,"result":outcome}), reply);
        }
        let operation = if frame["method"] == "fs/write_text_file" {
            "write"
        } else {
            "read"
        };
        let path = self.relative(&params["path"]);
        let mut committed_write = None;
        let result = (|| -> Result<Value> {
            cancel.check()?;
            let files = files.ok_or_else(read_only)?;
            if self.progress_path(&params["path"]) {
                return files.progress(output.context, operation, &params["content"]);
            }
            let target = files.target(path.as_ref().map_err(Clone::clone)?)?;
            target.check_baseline(cancel)?;
            if operation == "write" {
                if target.mode() != ProjectMode::Edit {
                    return Err(read_only());
                }
                let content = params["content"]
                    .as_str()
                    .ok_or_else(|| denied("invalid_content", "文件操作缺少写入内容。"))?;
                let (_, digest) = crate::workbench::quality_loop::write_with_host_guard(
                    output.context,
                    target.project_id,
                    &target.display(),
                    || target.write(content.to_owned(), cancel),
                )?;
                if let Some((project, review_path)) = files.projects.review_location(&target) {
                    committed_write = Some(json!({
                        "projectId":project,"path":review_path,"afterDigest":digest
                    }));
                }
                return Ok(json!({}));
            }
            let content = target.read_full()?;
            if output.context.bot
                && let Some((project, path)) = files.projects.review_location(&target)
            {
                output
                    .context
                    .emit("agentFileRead", json!({"projectId":project,"path":path}))?;
            }
            let start = params["line"].as_u64().unwrap_or(1).saturating_sub(1);
            let count = params["limit"].as_u64().unwrap_or(u32::MAX.into());
            let content: String = content
                .split_inclusive('\n')
                .skip(usize::try_from(start).unwrap_or(usize::MAX))
                .take(usize::try_from(count).unwrap_or(usize::MAX))
                .collect();
            Ok(json!({"content":content}))
        })();
        let response = match result {
            Ok(value) => json!({"jsonrpc":"2.0","id":id,"result":value}),
            Err(error) => {
                let frame = json!({"jsonrpc":"2.0","id":id,"error":{"code":-32000,"message":error.message}});
                if error.code != ErrorCode::Cancelled {
                    if operation == "write" {
                        output.context.emit(
                            "agentFileWriteFailed",
                            json!({
                                "path":path.as_ref().ok().map(RelPath::as_str),
                                "reason":error.message,"errorCode":ToolIssue::from(error.clone()).code
                            }),
                        )?;
                    }
                    output.file_error(operation, path.ok().as_ref().map(RelPath::as_str), error)?;
                }
                frame
            }
        };
        let replied = acp.send(response, reply);
        if let Some(evidence) = committed_write {
            // File I/O has already committed. A ledger failure must not send a
            // write rejection that could cause the CLI to retry the mutation.
            output.context.emit("agentFileWritten", evidence)?;
        }
        replied
    }
}

fn read_only() -> YssError {
    denied(
        "project_read_only",
        "本轮为只读模式，工作台未开放此文件工具。",
    )
}

impl FileAccess<'_> {
    fn progress(&self, context: &JobContext, operation: &str, content: &Value) -> Result<Value> {
        use super::super::quality_loop::{self, AgentReport};
        if operation == "write" {
            let request = content
                .as_str()
                .filter(|text| text.len() <= 512 * 1024)
                .ok_or_else(|| denied("invalid_content", "本地复验请求须为 JSON 文本"))?;
            let request = serde_json::from_str(request).map_err(|error| {
                denied("invalid_content", &format!("本地复验请求无效，{error}"))
            })?;
            let result = quality_loop::backup_exchange(
                context,
                &self.projects,
                self.profile,
                self.excluded,
                request,
            )?;
            self.progress_reply.replace(Some(result));
            return Ok(json!({}));
        }
        let cached = self.progress_reply.borrow();
        let result = match cached.as_ref() {
            Some(result) => result.clone(),
            None => quality_loop::report(context, AgentReport::Read)?,
        };
        Ok(json!({"content":result.to_string()}))
    }

    fn target(&self, path: &RelPath) -> Result<Location<'_>> {
        self.projects.locate(Some(self.project_id), path.as_str())
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    mut runtime: Runtime,
    turn: super::Turn<'_>,
    mut persist: impl FnMut(Session, Value) -> Result<()>,
    before_prompt: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let super::Turn {
        data_dir,
        run_id,
        project_root,
        files,
        excluded,
        scope_identity,
        prompt: request,
        source,
        handoff,
        resume,
        effort,
        context,
    } = turn;
    let cancel = &context.cancel;
    if scope_identity.len() != 64 || !scope_identity.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(not_ready("scope", "Grok Build 工程范围标识无法核对"));
    }
    if resume.is_some_and(|saved| {
        saved.scope_identity != scope_identity
            || !launch::session_available(data_dir, run_id, &saved.id)
    }) {
        return Err(not_ready(
            "resumeUnavailable",
            "原 Grok Build 会话的工程范围或原生记录已变化，请明确新建",
        ));
    }
    let source_root = Root::open(project_root)?;
    let git_scope_identity = Sha256::of(
        &serde_json::to_vec(&source_root.git_boundary().blocked)
            .map_err(|_| not_ready("scope", "无法记录 Grok Build 主工程的 Git 边界"))?,
    );
    if resume.is_some_and(|saved| {
        saved.git_scope_identity.as_deref() != Some(git_scope_identity.as_str())
    }) {
        return Err(not_ready(
            "resumeUnavailable",
            "无法确认原 Grok Build 会话的 Git 边界仍一致，请从原 Spec 新建会话",
        ));
    }
    runtime.installation.refresh_auth_stamp(cancel)?;
    let store = launch::storage(data_dir, "grok")?;
    let store = launch::storage(&store, run_id)?;
    let cwd = launch::storage(&store, "workspace")?;
    if std::fs::read_dir(&cwd)?.next().is_some() {
        return Err(not_ready(
            "configuration",
            "Grok Build 专用工作目录包含未受信文件",
        ));
    }
    let sessions = launch::storage(&store, "sessions")?;
    let scratch = Scratch::new()?;
    let file_scope = FileScope {
        project_root,
        session_cwd: &cwd,
        backup: super::super::quality_loop::job_scope(context)?
            .0
            .is_some_and(|work| work.is_backup()),
    };
    let mode = files.map(|(_, _, mode)| mode);
    let files = files
        .map(|(workspaces, project_id, mode)| {
            Projects::new(
                workspaces,
                project_id,
                data_dir,
                runtime.installation.profile(),
                mode,
                excluded,
            )
            .map(|projects| FileAccess {
                projects,
                project_id,
                profile: runtime.installation.profile(),
                excluded,
                progress_reply: std::cell::RefCell::new(None),
            })
        })
        .transpose()?;
    let mut acp = runtime.installation.start(
        &scratch,
        &cwd,
        &sessions,
        Some(RunOptions {
            model: &runtime.expected_model,
            select_default: runtime.select_default,
            mode,
            context,
        }),
        cancel,
    )?;
    let execution = (|| {
        let identity = initialize(&mut acp, &runtime.installation, files.is_some(), cancel)?;
        if resume.is_some_and(|saved| saved.identity != identity) {
            return Err(not_ready(
                "resumeIdentityChanged",
                "原 Grok Build 会话的登录或安装身份已变化，请恢复原配置并重新核对",
            ));
        }
        if runtime.installation.runtime_identity(&identity) != runtime.expected_identity {
            return Err(not_ready(
                "identityChanged",
                "Grok Build 的登录身份或模型配置已变化，请重新核对",
            ));
        }
        let (id, state) = activate_session(&mut acp, &cwd, resume, cancel)?;
        let effort = check_session_model(
            &mut acp,
            &id,
            &state,
            &runtime.expected_model,
            runtime.select_default
                && runtime.installation.configured_default()
                    != Some(runtime.expected_model.id.as_str()),
            effort,
            cancel,
        )?;
        context.trace("grokReady");
        let source = source
            .map(|(task, path)| source::content(&source_root, excluded, task, path, cancel))
            .transpose()?
            .flatten();
        persist(
            Session {
                id: id.clone(),
                identity,
                scope_identity: scope_identity.into(),
                git_scope_identity: Some(git_scope_identity.as_str().into()),
            },
            json!({
                "host":"grok", "provider":"xai", "model":runtime.expected_model.id,
                "version":runtime.installation.version, "thinkingLevel":effort, "readOnly":mode != Some(ProjectMode::Edit)
            }),
        )?;
        context.mark_running()?;
        let result = prompt(
            &mut acp,
            &id,
            request,
            source,
            handoff,
            file_scope,
            files.as_ref(),
            context,
            || {
                before_prompt()?;
                runtime.installation.revalidate(cancel)?;
                source_root.revalidate()
            },
        );
        if !cancel.is_cancelled()
            && !result
                .as_ref()
                .is_err_and(|error| error.context.contains_key("agentUncertain"))
        {
            close_session(&mut acp, &id, cancel);
        }
        result
    })();
    acp.stop()?;
    execution
}
