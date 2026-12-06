use super::tools::mcp_failure;
use crate::{
    error::{ErrorCode, Result, YssError},
    fs::unique_id,
    model::RelPath,
    workbench::{
        agent::ProjectMode, agent_protocol::pi::workspace::Projects,
        agent_workspace::protected_file_name as protected_name, jobs::JobContext, quality_loop,
    },
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Value, json};
use std::{
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread::JoinHandle,
};
use tokio::sync::oneshot;

pub(super) struct EditServer {
    pub port: u16,
    access: Arc<Access>,
    stop: Option<oneshot::Sender<()>>,
    worker: Option<JoinHandle<()>>,
}

struct Access {
    authorization: String,
    armed: AtomicBool,
    mode: ProjectMode,
    projects: Mutex<Projects>,
    context: JobContext,
    profile: PathBuf,
    excluded: Vec<PathBuf>,
    backup: bool,
    delivery: Option<super::DeliveryAccess>,
}

impl EditServer {
    pub(super) fn listener() -> Result<TcpListener> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        Ok(listener)
    }

    pub(super) fn start(
        listener: &TcpListener,
        projects: Projects,
        mode: ProjectMode,
        profile: &Path,
        excluded: &[PathBuf],
        context: &JobContext,
        delivery: Option<&super::DeliveryAccess>,
    ) -> Result<Self> {
        let listener = listener.try_clone()?;
        let port = listener.local_addr()?.port();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let listener = {
            let _entered = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        let access = Arc::new(Access {
            authorization: format!("Bearer {}", unique_id()?),
            armed: AtomicBool::new(false),
            mode,
            projects: Mutex::new(projects),
            context: context.clone(),
            profile: profile.into(),
            excluded: excluded.to_vec(),
            backup: quality_loop::job_scope(context)?
                .0
                .is_some_and(|work| work.is_backup()),
            delivery: delivery.cloned(),
        });
        let router = Router::new()
            .route("/mcp", post(handle))
            .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
            .with_state(access.clone());
        let (stop, shutdown) = oneshot::channel();
        let worker = std::thread::Builder::new()
            .name("yss-dsh-edit".into())
            .spawn(move || {
                runtime.block_on(async {
                    tokio::select! {
                        _ = axum::serve(listener, router) => {}
                        _ = shutdown => {}
                    }
                });
            })?;
        Ok(Self {
            port,
            access,
            stop: Some(stop),
            worker: Some(worker),
        })
    }

    pub(super) fn descriptor(&self) -> Value {
        json!({
            "name":"yss","type":"http","url":format!("http://127.0.0.1:{}/mcp", self.port),
            "headers":[{"name":"Authorization","value":self.access.authorization}]
        })
    }

    pub(super) fn arm(&self) {
        self.access.armed.store(true, Ordering::Release);
    }
}

impl Drop for EditServer {
    fn drop(&mut self) {
        self.access.armed.store(false, Ordering::Release);
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

async fn handle(
    State(access): State<Arc<Access>>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Response {
    if headers.contains_key(header::ORIGIN)
        || headers
            .get(header::AUTHORIZATION)
            .map(|value| value.as_bytes())
            != Some(access.authorization.as_bytes())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if request["jsonrpc"] != "2.0" || !request["method"].is_string() {
        return rpc_error(Value::Null, -32600, "Invalid Request");
    }
    let Some(id) = request.get("id") else {
        return StatusCode::ACCEPTED.into_response();
    };
    let params = &request["params"];
    let result = match request["method"].as_str() {
        Some("initialize") => {
            let protocol = params["protocolVersion"]
                .as_str()
                .filter(|version| matches!(*version, "2025-03-26" | "2025-06-18" | "2025-11-25"))
                .unwrap_or("2025-11-25");
            json!({"protocolVersion":protocol,"capabilities":{"tools":{}},"serverInfo":{
                "name":"yss","version":env!("CARGO_PKG_VERSION")
            }})
        }
        Some("ping") => json!({}),
        Some("tools/list") => {
            let mut tools = vec![tool("read", "读取主工程文本。", &["path"])];
            if access.mode == ProjectMode::Edit {
                tools.push(tool(
                    "edit",
                    "在主工程已读取的文件中替换唯一匹配的文本。",
                    &["path", "oldText", "newText"],
                ));
                tools.push(tool(
                    "write",
                    "在主工程新建文本文件或写入已读取的文件。",
                    &["path", "content"],
                ));
            }
            if access.backup {
                tools.push(json!({"name":"local_spec_progress","description":"读取本轮候选、执行原委托允许的离线复验，或保存逐项实测结果。",
                    "inputSchema":{"type":"object","properties":{"payload":{"type":"object"}},"required":["payload"],"additionalProperties":false}}));
            }
            json!({"tools":tools})
        }
        Some("tools/call") => {
            let result = access.call(params);
            let (text, failed) = match result {
                Ok(text) => (text, false),
                Err(error) => {
                    let failure = mcp_failure(&error);
                    (format!("[YSS:{}] {}", failure.code, error.message), true)
                }
            };
            json!({"content":[{"type":"text","text":text}],"isError":failed})
        }
        _ => return rpc_error(id.clone(), -32601, "Method not found"),
    };
    Json(json!({"jsonrpc":"2.0","id":id,"result":result})).into_response()
}

fn rpc_error(id: Value, code: i32, message: &str) -> Response {
    Json(json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})).into_response()
}

fn tool(name: &str, description: &str, fields: &[&str]) -> Value {
    let properties: serde_json::Map<String, Value> = fields
        .iter()
        .map(|field| {
            (
                (*field).to_owned(),
                if *field == "path" {
                    json!({"type":"string","description":"主工程内相对路径"})
                } else {
                    json!({"type":"string"})
                },
            )
        })
        .collect();
    json!({"name":name,"description":description,"inputSchema":{
        "type":"object","properties":properties,"required":fields,"additionalProperties":false
    }})
}

impl Access {
    fn call(&self, params: &Value) -> Result<String> {
        if !self.armed.load(Ordering::Acquire) {
            return Err(denied("当前没有有效的 DeepSeek Harness 文件授权"));
        }
        self.context.cancel.check()?;
        if self.backup {
            // The authenticated MCP call can arrive before its ACP tool notification.
            quality_loop::acknowledge_backup_callback(&self.context)?;
        }
        let args = &params["arguments"];
        if params["name"] == "local_spec_progress" && self.backup {
            let request = serde_json::from_value(args["payload"].clone())
                .map_err(|error| denied(&format!("本地复验请求无效，{error}")))?;
            let projects = self
                .projects
                .lock()
                .map_err(|_| denied("主工程文件授权不可用"))?;
            let result = quality_loop::backup_exchange(
                &self.context,
                &projects,
                &self.profile,
                &self.excluded,
                request,
            )?;
            return Ok(result.to_string());
        }
        let field = |name: &str| {
            args[name].as_str().ok_or_else(|| {
                denied("文件操作缺少必要的文本参数。").context("piErrorCode", "invalid_arguments")
            })
        };
        let path = field("path").and_then(|path| {
            RelPath::new(path).map_err(|error| error.context("piErrorCode", "invalid_path"))
        });
        let operation = params["name"].as_str();
        let result = (|| {
            if self.mode != ProjectMode::Edit && matches!(operation, Some("edit" | "write")) {
                return Err(denied("本轮工程权限为只读。").context("piErrorCode", "read_only"));
            }
            let path = path.as_ref().map_err(Clone::clone)?;
            if path.as_str().split('/').any(|part| {
                protected_name(part)
                    || part.eq_ignore_ascii_case(".dsh")
                    || part.eq_ignore_ascii_case(".pi")
            }) {
                return Err(denied("工作台文件工具无法访问此受保护路径")
                    .context("piErrorCode", "protected_path"));
            }
            if let Some(delivery) = &self.delivery {
                if !delivery.paths.iter().any(|prefix| {
                    crate::workbench::agent_workspace::path_in_folder(path.as_str(), prefix)
                }) {
                    return Err(denied("路径不在本轮批准的候选范围")
                        .context("piErrorCode", "path_outside_scope"));
                }
                (delivery.verify)()?;
            }
            let projects = self
                .projects
                .lock()
                .map_err(|_| denied("主工程文件授权不可用"))?;
            let target = projects.locate(None, path.as_str())?;
            let cancel = &self.context.cancel;
            target.check_baseline(cancel)?;
            let (_, written) = match operation {
                Some("read") => {
                    let content = target.read_full()?;
                    if self.context.bot
                        && let Some((project, path)) = projects.review_location(&target)
                    {
                        self.context
                            .emit("agentFileRead", json!({"projectId":project,"path":path}))?;
                    }
                    return Ok(content);
                }
                Some("edit") => crate::workbench::quality_loop::write_with_host_guard(
                    &self.context,
                    target.project_id,
                    &target.display(),
                    || target.edit(field("oldText")?, field("newText")?, cancel),
                )?,
                Some("write") => crate::workbench::quality_loop::write_with_host_guard(
                    &self.context,
                    target.project_id,
                    &target.display(),
                    || target.write(field("content")?.to_owned(), cancel),
                )?,
                _ => return Err(denied("工作台文件工具未知")),
            };
            if let Some((project, review_path)) = projects.review_location(&target) {
                // The write has committed, so a receipt error cannot be retried as a write error.
                let _ = self.context.emit(
                    "agentFileWritten",
                    json!({
                        "projectId":project,"path":review_path,"afterDigest":written.sha256,
                        "afterMode":written.mode
                    }),
                );
            }
            Ok(format!("工作台已写入 {}", path.as_str()))
        })();
        if let Err(error) = &result
            && error.code != ErrorCode::Cancelled
            && matches!(operation, Some("edit" | "write"))
        {
            let failure = mcp_failure(error);
            let _ = self.context.emit(
                "agentFileWriteFailed",
                json!({
                    "path":path.as_ref().ok().map(RelPath::as_str),"reason":failure.message,
                    "errorCode":failure.code
                }),
            );
        }
        result
    }
}

fn denied(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}
