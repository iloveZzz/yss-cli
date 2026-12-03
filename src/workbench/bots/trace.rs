use super::*;
use std::collections::BTreeMap;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const MAX_CALL_STEPS: usize = 8_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    id: String,
    kind: &'static str,
    title: &'static str,
    start: i64,
    end: Option<i64>,
    outcome: Option<&'static str>,
    error: Option<&'static str>,
    question_id: Option<String>,
}

struct Trace {
    duration: i64,
    partial: bool,
    steps: BTreeMap<String, Step>,
    call_steps: usize,
    plan: Value,
    questions: BTreeMap<String, Value>,
    usage: Option<Value>,
    model: Option<PiModel>,
}

fn epoch(value: &str) -> Option<i64> {
    let time = OffsetDateTime::parse(value, &Rfc3339).ok()?;
    i64::try_from(time.unix_timestamp_nanos() / 1_000_000).ok()
}

pub(super) fn failure_label(code: Option<&str>) -> &'static str {
    match code {
        Some("permission_denied" | "read_only" | "project_read_only") => {
            "本轮工程权限不允许此操作。"
        }
        Some("path_outside_scope") => "请求超出本轮工程范围。",
        Some("protected_path") => "受保护对象无法访问。",
        Some("path_not_reviewable") => "该文件不支持受控编辑。",
        Some("missing_path" | "not_found") => "目标路径不存在。",
        Some(
            "concurrent_change" | "workspace_changed" | "baseline_changed" | "changed_after_read",
        ) => "工程或文件在本轮运行中发生变化。",
        Some("file_not_observed" | "read_before_write") => "编辑前需读取当前文件。",
        Some("edit_match" | "edit_conflict") => "编辑目标无法唯一匹配。",
        Some("invalid_input" | "invalid_path") => "工具参数无效。",
        _ => "宿主报告该调用未成功。",
    }
}

fn tool_title(operation: &str) -> &'static str {
    match operation {
        "read" => "读取工程文件",
        "write" => "写入工程文件",
        "edit" => "编辑工程文件",
        "ls" => "列出工程文件",
        "grep" => "搜索工程文件",
        "update_plan" => "更新执行计划",
        "ask_bot_question" => "发布待答问题",
        _ => "工具调用",
    }
}

struct Activity<'a> {
    id: String,
    kind: &'static str,
    title: &'static str,
    event_status: &'a str,
    code: Option<&'a str>,
    question_id: Option<String>,
}

fn acp_request(status: &str) -> Activity<'_> {
    Activity {
        id: "acp-request".into(),
        kind: "request",
        title: "ACP 任务请求",
        event_status: status,
        code: None,
        question_id: None,
    }
}

impl Trace {
    fn update(&mut self, at: i64, activity: Activity<'_>) {
        let finished = match activity.event_status {
            "completed" => Some("completed"),
            "failed" => Some("failed"),
            "stopped" => Some("stopped"),
            _ => None,
        };
        let observed_start = self.steps.contains_key(&activity.id);
        if !observed_start && activity.kind != "wait" {
            if self.call_steps >= MAX_CALL_STEPS {
                self.partial = true;
                return;
            }
            self.call_steps += 1;
        }
        if !observed_start && finished.is_some() {
            self.partial = true;
        }
        let step = self.steps.entry(activity.id.clone()).or_insert(Step {
            id: activity.id,
            kind: activity.kind,
            title: activity.title,
            start: at,
            end: None,
            outcome: None,
            error: None,
            question_id: activity.question_id,
        });
        if step.end.is_some() {
            return;
        }
        if let Some(outcome) = finished {
            step.end = Some(at.max(step.start));
            step.outcome = Some(outcome);
            if outcome == "failed" {
                step.error = Some(failure_label(activity.code));
            }
        }
    }

    fn observe(&mut self, event: &jobs::JobEvent, at: i64) {
        let p = &event.payload;
        if event.kind == "finished"
            && p["status"] == "interrupted"
            && p["error"]["code"] == "INTERRUPTED"
        {
            // A restart records when the interruption was found. The last observed event bounds the known time.
            self.partial = true;
            return;
        }
        self.duration = self.duration.max(at);
        match event.kind.as_str() {
            "agentDispatching" => {
                self.update(at, acp_request("running"));
            }
            "finished" if self.steps.contains_key("acp-request") => {
                let status = match p["status"].as_str() {
                    Some("completed") => "completed",
                    Some("canceled") => "stopped",
                    Some("failed") => "failed",
                    _ => "running",
                };
                self.update(at, acp_request(status));
            }
            "botModelCall" => {
                if let Some(index) = p["index"].as_u64() {
                    self.update(
                        at,
                        Activity {
                            id: format!("model-{index}"),
                            kind: "model",
                            title: "模型调用",
                            event_status: p["status"].as_str().unwrap_or_default(),
                            code: None,
                            question_id: None,
                        },
                    );
                }
            }
            "botToolStarted" | "botToolCompleted" | "botToolFinished" | "piTool" => {
                if let Some(id) = p["id"].as_str() {
                    let status = match event.kind.as_str() {
                        "botToolStarted" => "running",
                        "botToolCompleted" => "completed",
                        _ => p["status"].as_str().unwrap_or_default(),
                    };
                    self.update(
                        at,
                        Activity {
                            id: format!("tool-{id}"),
                            kind: "tool",
                            title: tool_title(p["operation"].as_str().unwrap_or_default()),
                            event_status: status,
                            code: p["errorCode"].as_str(),
                            question_id: None,
                        },
                    );
                }
            }
            "piPlan" if p["steps"].is_array() => self.plan = p["steps"].clone(),
            "inputRequested" if p["request"]["protocolMethod"] == "bot/askQuestion" => {
                if let Some(id) = p["requestId"].as_str() {
                    let params = &p["request"]["params"];
                    let question = &params["questions"][0];
                    let prompt = question["question"].as_str();
                    if let Some(prompt) = prompt {
                        let options = question["options"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|option| option["label"].as_str())
                            .map(|label| json!({"label":label}))
                            .collect::<Vec<_>>();
                        self.questions.insert(
                            id.to_owned(),
                            json!({
                                "id":id, "eventId":event.id, "prompt":prompt, "options":options,
                                "reason":params["reason"].as_str().unwrap_or_default(),
                                "answer":null, "state":"open", "start":at
                            }),
                        );
                    } else {
                        self.partial = true;
                    }
                    self.update(
                        at,
                        Activity {
                            id: format!("wait-{id}"),
                            kind: "wait",
                            title: "等待用户答复",
                            event_status: "running",
                            code: None,
                            question_id: prompt.map(|_| id.into()),
                        },
                    );
                }
            }
            "botQuestionResult" => {
                if let Some(id) = p["requestId"].as_str()
                    && let Some(question) = self.questions.get_mut(id)
                {
                    question["answer"] = p["answer"].clone();
                    question["state"] = json!("answered");
                    self.update(
                        at,
                        Activity {
                            id: format!("wait-{id}"),
                            kind: "wait",
                            title: "等待用户答复",
                            event_status: "completed",
                            code: None,
                            question_id: Some(id.into()),
                        },
                    );
                }
            }
            "piUsage" if p["turn"].is_object() => {
                self.usage = Some(json!({"reportedAt":at,"tokens":p["turn"]["total"],
                    "cacheRead":p["turn"]["cacheRead"],"costUsd":p["turn"]["cost"]}));
            }
            "acpConfiguration" => {
                self.model = PiModel::new(
                    p["provider"].as_str().unwrap_or_default(),
                    p["model"].as_str().unwrap_or_default(),
                );
            }
            "piStatus" if p["model"].is_object() => {
                self.model = PiModel::new(
                    p["model"]["provider"].as_str().unwrap_or_default(),
                    p["model"]["id"].as_str().unwrap_or_default(),
                );
            }
            _ => {}
        }
    }
}

pub(super) fn view(manager: &JobManager, conversation_id: &str, job_id: &str) -> Result<Value> {
    let (job, cutoff) = {
        let mut store = jobs::lock_store(&manager.store)?;
        (
            round_job(&mut store, conversation_id, job_id)?,
            store.last_event_id(job_id)?,
        )
    };
    let origin = epoch(&job.created_at).unwrap_or_default();
    let mut trace = Trace {
        duration: 0,
        partial: false,
        steps: BTreeMap::new(),
        call_steps: 0,
        plan: json!([]),
        questions: BTreeMap::new(),
        usage: None,
        model: None,
    };
    let mut cursor = 0;
    while cursor < cutoff {
        let page =
            jobs::lock_store(&manager.store)?.bot_trace_events_through(job_id, cursor, cutoff)?;
        if page.is_empty() {
            break;
        }
        for event in &page {
            let at =
                epoch(&event.created_at).map_or(trace.duration, |value| (value - origin).max(0));
            trace.observe(event, at);
        }
        cursor = page.last().map_or(cursor, |event| event.id);
    }
    let terminal = job.terminal();
    if terminal {
        if job.status != "interrupted" {
            trace.duration =
                epoch(&job.updated_at).map_or(trace.duration, |at| trace.duration.max(at - origin));
        }
        for step in trace.steps.values_mut().filter(|step| step.end.is_none()) {
            if job.status == "canceled" && step.kind == "wait" {
                step.end = Some(trace.duration);
                step.outcome = Some("stopped");
            } else {
                step.outcome = Some("unknown");
                trace.partial = true;
            }
        }
        for question in trace
            .questions
            .values_mut()
            .filter(|question| question["state"] == "open")
        {
            question["state"] = json!("closed");
        }
    } else {
        let now = (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
        trace.duration = trace.duration.max(now - origin);
    }
    if !trace.steps.values().any(|step| step.kind == "model") {
        trace.partial = true;
    }
    let mut steps = trace.steps.into_values().collect::<Vec<_>>();
    steps.sort_by_key(|step| step.start);
    let mut questions = trace.questions.into_values().collect::<Vec<_>>();
    questions.sort_by_key(|question| question["eventId"].as_u64());
    Ok(json!({
        "job":job,"terminal":terminal,"duration":trace.duration.max(0),"partial":trace.partial,
        "steps":steps,"plan":trace.plan,"questions":questions,"usage":trace.usage,"model":trace.model,
    }))
}
