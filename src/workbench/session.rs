use super::model::{Action, MAX_STATE, MutationResult};
use crate::{
    codec::{self, Limits},
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root},
    model::RelPath,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc, time::Duration};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Session {
    version: u32,
    origin: String,
    token: String,
}

pub struct SessionGuard {
    root: Root,
    snapshot: FileSnapshot,
}
impl Drop for SessionGuard {
    fn drop(&mut self) {
        if let Ok(path) = RelPath::new("session.json") {
            let _ = self.root.remove(&path, &self.snapshot);
        }
    }
}

fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}

/// Prove possession of the secret without disclosing it to an unknown listener.
/// Token and nonce are their ASCII hex encodings, not decoded bytes.
fn challenge(bearer: &str, query: &str) -> Result<Value> {
    let nonce = query
        .strip_prefix("nonce=")
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
        .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "桌面挑战参数无效"))?;
    let token = bearer
        .strip_prefix("Bearer ")
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
        .ok_or_else(|| YssError::new(ErrorCode::Io, "工作台会话无效"))?;
    let mut inner_pad = [0x36_u8; 64];
    let mut outer_pad = [0x5c_u8; 64];
    for (index, byte) in token.bytes().enumerate() {
        inner_pad[index] ^= byte;
        outer_pad[index] ^= byte;
    }
    let mut inner = Sha256::new();
    inner.update(inner_pad);
    inner.update(nonce.as_bytes());
    let mut outer = Sha256::new();
    outer.update(outer_pad);
    outer.update(inner.finalize());
    let proof: String = outer
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(json!({"proof": proof}))
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum DshViewRequest {
    Grant {
        spec_id: Option<String>,
        job_id: Option<String>,
        notification_id: Option<String>,
    },
    Notices {
        after: Option<u64>,
        notification_id: Option<String>,
    },
    Take {
        bridge: String,
    },
    Close {
        bridge: String,
    },
    DraftLinks {
        spec_id: String,
        spec_digest: String,
        checkout_digest: String,
        session_id: Option<String>,
    },
}

pub(crate) fn dsh_view(data_dir: &Path, input: Value) -> Result<Value> {
    let input: DshViewRequest =
        serde_json::from_value(input).map_err(|_| invalid("DSH 工作台连接参数无效"))?;
    let (route, body) = match input {
        DshViewRequest::Grant {
            spec_id,
            job_id,
            notification_id,
        } => {
            let body = if job_id.is_some() {
                json!({"specId":spec_id,"jobId":job_id,"notificationId":notification_id})
            } else {
                json!({"specId":spec_id})
            };
            ("/api/dsh-view/grant", body)
        }
        DshViewRequest::Notices {
            after,
            notification_id,
        } => (
            "/api/dsh-view/notices",
            json!({"after":after,"notificationId":notification_id}),
        ),
        DshViewRequest::Take { bridge } => ("/api/dsh-view/take", json!({"bridge":bridge})),
        DshViewRequest::Close { bridge } => ("/api/dsh-view/close", json!({"bridge":bridge})),
        DshViewRequest::DraftLinks {
            spec_id,
            spec_digest,
            checkout_digest,
            session_id,
        } => (
            "/api/dsh-view/draft-links",
            json!({"specId":spec_id,"specDigest":spec_digest,"checkoutDigest":checkout_digest,"sessionId":session_id}),
        ),
    };
    Ok(dsh_request(data_dir, route, body)?.unwrap_or_else(|| json!({"inactive":true})))
}

pub(crate) fn dsh_proposal(data_dir: &Path, input: Value) -> Result<Value> {
    dsh_request(data_dir, "/api/dsh-proposal", input)?
        .ok_or_else(|| YssError::new(ErrorCode::NotReady, "请先从 DSH 打开 YSS 工作台"))
}

pub(super) fn dsh_request(data_dir: &Path, route: &str, body: Value) -> Result<Option<Value>> {
    let Some(session) = read(data_dir)? else {
        return Ok(None);
    };
    let client = client(Duration::from_secs(30))?;
    let nonce = format!("{}{}", fs::unique_id()?, fs::unique_id()?);
    let query = format!("nonce={nonce}");
    let expected = challenge(&format!("Bearer {}", session.token), &query)?;
    let origin = session.origin.trim_end_matches('/');
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let response = match client
            .get(format!("{origin}/api/desktop-challenge?{query}"))
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) if error.is_connect() => return Ok(None),
            Err(_) => return Err(invalid("无法核对正在运行的 YSS 服务")),
        };
        if response_json(response).await.ok().as_ref() != Some(&expected) {
            return Err(invalid("当前端口的服务身份无法核对"));
        }
        let response = client
            .post(format!("{origin}{route}"))
            .header(reqwest::header::ORIGIN, origin)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .bearer_auth(&session.token)
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| {
                YssError::new(
                    ErrorCode::RecoveryRequired,
                    "YSS 服务响应中断，请核对当前状态",
                )
            })?;
        Ok(Some(response_json(response).await?))
    })
}

fn validate(session: &Session) -> Result<()> {
    let url = reqwest::Url::parse(&session.origin).map_err(|_| invalid("工作台会话地址无效"))?;
    if session.version != 1
        || url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port().is_none()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || session.token.len() != 64
        || !session.token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(invalid("工作台会话信息无效；未发送任何请求"));
    }
    Ok(())
}

pub fn publish(data_dir: &Path, origin: &str, token: &str) -> Result<SessionGuard> {
    let session = Session {
        version: 1,
        origin: origin.into(),
        token: token.into(),
    };
    validate(&session)?;
    let root = Root::open(data_dir)?;
    let path = RelPath::new("session.json")?;
    let previous = root.inspect(&path)?;
    if !matches!(previous, FileSnapshot::Missing | FileSnapshot::File { .. }) {
        return Err(invalid("工作台会话路径不是普通文件"));
    }
    let temp = RelPath::new(format!("session-{}.tmp", fs::unique_id()?))?;
    let written = root.create_private_file(&temp, &codec::encode_json(&session)?)?;
    if let Err(error) = root.rename(&temp, &path, &previous, true) {
        let _ = root.remove(&temp, &written);
        return Err(error);
    }
    let snapshot = root.read_private_checked(&path, 4096)?.snapshot;
    Ok(SessionGuard { root, snapshot })
}

fn read(data_dir: &Path) -> Result<Option<Session>> {
    if !data_dir.try_exists()? {
        return Ok(None);
    }
    if !matches!(
        super::storage_migration::probe(data_dir)?,
        super::storage_migration::StorageState::Active(_)
    ) {
        return Ok(None);
    }
    let root = Root::open(&std::fs::canonicalize(data_dir)?)?;
    let file = match root.read_private_checked(&RelPath::new("session.json")?, 4096) {
        Ok(file) => file,
        Err(error)
            if error
                .context
                .get("kind")
                .is_some_and(|kind| kind == "NotFound") =>
        {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    #[cfg(unix)]
    if file
        .snapshot
        .descriptor()
        .is_none_or(|descriptor| descriptor.mode & 0o077 != 0)
    {
        return Err(invalid("工作台会话文件权限过宽；请重启工作台生成私有会话"));
    }
    let session = codec::decode_json(
        &file.bytes,
        Limits {
            bytes: 4096,
            ..Limits::manifest()
        },
    )?;
    validate(&session)?;
    root.revalidate()?;
    Ok(Some(session))
}

async fn response_json(mut response: reqwest::Response) -> Result<Value> {
    let status = response.status();
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| YssError::new(ErrorCode::Network, "工作台响应中断，请核对结果后再操作"))?
    {
        if (bytes.len() + chunk.len()) as u64 > MAX_STATE {
            return Err(invalid("工作台响应超过读取上限"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = codec::decode_json(
        &bytes,
        Limits {
            bytes: MAX_STATE,
            ..Limits::manifest()
        },
    )?;
    if !status.is_success() {
        let remote = value.get("error");
        let code = match remote.and_then(|v| v["code"].as_str()).unwrap_or("") {
            "CONCURRENT_CHANGE" => ErrorCode::ConcurrentChange,
            "UNSAFE_PATH" => ErrorCode::UnsafePath,
            "RECOVERY_REQUIRED" => ErrorCode::RecoveryRequired,
            "CONFLICT" => ErrorCode::Conflict,
            "CANCELLED" => ErrorCode::Cancelled,
            "LOCKED" => ErrorCode::Locked,
            "IO" => ErrorCode::Io,
            _ => ErrorCode::InvalidInput,
        };
        let mut error = YssError::new(
            code,
            remote
                .and_then(|v| v["message"].as_str())
                .unwrap_or("工作台拒绝操作"),
        )
        .context("httpStatus", status.as_u16());
        if let Some(transaction) = remote.and_then(|value| value["context"]["transaction"].as_str())
        {
            error = error.context("transaction", transaction);
        }
        return Err(error);
    }
    Ok(value)
}

fn send(
    data_dir: &Path,
    action: Option<Action>,
    registration: Option<(&str, &str)>,
    request_id: Option<&str>,
) -> Result<Option<MutationResult>> {
    let Some(session) = read(data_dir)? else {
        return Ok(None);
    };
    let request_digest = action
        .as_ref()
        .map(|action| {
            let mut action = action.clone();
            super::service::set_workbench_origin(&mut action);
            super::service::mutation_digest(&action, &None)
        })
        .or_else(|| {
            registration.map(|(root, source)| super::registration::request_digest(root, source))
        })
        .transpose()?;
    let client = client(Duration::from_secs(30))?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(send_local(
        client,
        session,
        action,
        registration,
        request_id,
        request_digest,
    ))
}

fn client(timeout: Duration) -> Result<reqwest::Client> {
    let tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| invalid("本地请求配置失败"))?
    .with_root_certificates(rustls::RootCertStore::empty())
    .with_no_client_auth();
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(timeout)
        .use_preconfigured_tls(tls)
        .build()
        .map_err(|_| invalid("无法创建本地工作台连接"))
}

async fn send_local(
    client: reqwest::Client,
    session: Session,
    action: Option<Action>,
    registration: Option<(&str, &str)>,
    request_id: Option<&str>,
    request_digest: Option<String>,
) -> Result<Option<MutationResult>> {
    let base = session.origin.trim_end_matches('/');
    let mut path = "/api/revision";
    let revision = loop {
        let response = client
            .get(format!("{base}{path}"))
            .bearer_auth(&session.token)
            .send()
            .await;
        let response = match response {
            Ok(response) => response,
            Err(error) if error.is_connect() => return Ok(None),
            Err(_) => {
                return Err(YssError::new(
                    ErrorCode::Network,
                    "无法读取当前工作台版本；未写入",
                ));
            }
        };
        let status = response.status();
        match response_json(response).await {
            Ok(value) => {
                break value["revision"]
                    .as_u64()
                    .ok_or_else(|| invalid("工作台响应缺少 revision"))?;
            }
            Err(error)
                if path == "/api/revision"
                    && status == reqwest::StatusCode::NOT_FOUND
                    && error.message == "接口不存在" =>
            {
                path = "/api/snapshot";
            }
            Err(error) => return Err(error),
        }
    };
    let request_id = if registration.is_some() && path == "/api/snapshot" {
        None
    } else {
        request_id
    };
    let (path, body) = if let Some((root, source)) = registration {
        let mut body = json!({"expectedRevision":revision,"rootPath":root,"sourcePath":source});
        if let Some(id) = request_id {
            body["requestId"] = json!(id);
        }
        ("/api/register", body)
    } else {
        (
            "/api/commands",
            json!({"expectedRevision":revision,"requestId":request_id,"action":action.ok_or_else(|| invalid("缺少操作"))?}),
        )
    };
    let response = client
        .post(format!("{base}{path}"))
        .bearer_auth(&session.token)
        .header(reqwest::header::ORIGIN, base)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(serde_json::to_vec(&body).map_err(|_| invalid("操作编码失败"))?)
        .send()
        .await;
    let result = match response {
        Ok(response) => response_json(response).await.and_then(|value| {
            serde_json::from_value(value).map_err(|_| invalid("工作台操作响应无效；请核对当前记录"))
        }),
        Err(_) => Err(YssError::new(ErrorCode::Network, "工作台写入响应中断")),
    };
    match result {
        Ok(result) => return Ok(Some(result)),
        Err(error)
            if error.context.contains_key("httpStatus")
                && error.code != ErrorCode::RecoveryRequired
                && !error.context["httpStatus"].starts_with('5') =>
        {
            return Err(error.context("writeAttempted", true));
        }
        Err(_) => {}
    }
    if let Some(id) = request_id {
        let mut receipt_url = reqwest::Url::parse(&format!("{base}/api/receipts"))
            .map_err(|_| invalid("回执地址无效"))?;
        receipt_url.query_pairs_mut().append_pair("requestId", id);
        if let Ok(response) = client
            .get(receipt_url)
            .bearer_auth(&session.token)
            .send()
            .await
            && let Ok(receipt) = response_json(response).await
            && receipt["found"] == true
        {
            if receipt["requestDigest"].as_str() != request_digest.as_deref() {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "回执对应不同请求内容，请核对原请求 ID",
                )
                .context("requestId", id));
            }
            let result = serde_json::from_value(receipt["result"].clone())
                .map_err(|_| invalid("回执格式无效，请核对当前记录"))?;
            return Ok(Some(result));
        }
    }
    let mut error = YssError::new(
        ErrorCode::RecoveryRequired,
        "工作台写入响应中断；请按请求 ID 核对回执后继续",
    );
    if let Some(id) = request_id {
        error = error.context("requestId", id);
    } else if let Some((root, source)) = registration {
        error = YssError::new(
            ErrorCode::RecoveryRequired,
            "旧工作台的登记响应中断；请核对原工程与主规格路径",
        )
        .context("rootPath", root)
        .context("sourcePath", source);
    }
    Err(error.context("writeAttempted", true))
}

pub(crate) fn issue_if_running(
    data_dir: &Path,
    spec: &str,
    round: Option<&str>,
    request: Option<&super::issue_lifecycle::Request>,
) -> Result<Option<Value>> {
    let Some(session) = read(data_dir)? else {
        return Ok(None);
    };
    if spec.is_empty()
        || spec.len() > 128
        || !spec
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(invalid("实际 Spec ID 无效"));
    }
    let client = client(Duration::from_secs(120))?;
    let origin = session.origin.trim_end_matches('/');
    let mut url = reqwest::Url::parse(&format!("{origin}/api/specs/{spec}/lifecycle-issue"))
        .map_err(|_| invalid("工单操作地址无效"))?;
    if let Some(round) = round {
        url.query_pairs_mut().append_pair("round", round);
    }
    let request = match (request, round) {
        (Some(request), _) => client
            .post(url)
            .header(reqwest::header::ORIGIN, origin)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(serde_json::to_vec(request).map_err(|_| invalid("工单操作编码失败"))?),
        (None, _) => client.get(url),
    }
    .bearer_auth(session.token);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) if error.is_connect() => return Ok(None),
            Err(_) => {
                return Err(YssError::new(
                    ErrorCode::RecoveryRequired,
                    "工作台工单响应中断，请核对本次操作后再试",
                ));
            }
        };
        Ok(Some(response_json(response).await?))
    })
}

pub(crate) fn quality_if_running(
    data_dir: &Path,
    spec: &str,
    change: Option<(&str, &super::quality_loop::Control)>,
) -> Result<Option<Value>> {
    let body = change.map(|(version, change)| json!({"goalVersion":version,"operation":change}));
    local_resource_if_running(data_dir, "specs", spec, "quality-loop", body)
}

pub(crate) fn research_if_running(
    data_dir: &Path,
    project: &str,
    operation: Option<&super::research_sources::Operation>,
) -> Result<Option<Value>> {
    local_resource_if_running(
        data_dir,
        "projects",
        project,
        "research-sources",
        operation.map(|value| json!(value)),
    )
}

fn local_resource_if_running(
    data_dir: &Path,
    collection: &str,
    id: &str,
    resource: &str,
    body: Option<Value>,
) -> Result<Option<Value>> {
    let Some(session) = read(data_dir)? else {
        return Ok(None);
    };
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
    {
        return Err(invalid("工程或 Spec ID 无效"));
    }
    let origin = session.origin.trim_end_matches('/');
    let url = format!("{origin}/api/{collection}/{id}/{resource}");
    let client = client(Duration::from_secs(30))?;
    let request = if let Some(body) = body {
        client
            .post(url)
            .header(reqwest::header::ORIGIN, origin)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
    } else {
        client.get(url)
    }
    .bearer_auth(session.token);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        match request.send().await {
            Ok(response) => Ok(Some(response_json(response).await?)),
            Err(error) if error.is_connect() => Ok(None),
            Err(_) => Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "工作台响应中断，请回读当前记录",
            )),
        }
    })
}

pub fn mutate_if_running(data_dir: &Path, action: Action) -> Result<Option<MutationResult>> {
    let request_id = fs::unique_id()?;
    send(data_dir, Some(action), None, Some(&request_id))
}

pub fn mutate_with_request_if_running(
    data_dir: &Path,
    action: Action,
    request_id: &str,
) -> Result<Option<MutationResult>> {
    if request_id.is_empty() || request_id.len() > 128 {
        return Err(invalid("提交请求 ID 无效"));
    }
    let mut rejected_write = None;
    for attempt in 0..3 {
        match send(data_dir, Some(action.clone()), None, Some(request_id)) {
            Err(error) if error.code == ErrorCode::ConcurrentChange && attempt < 2 => {
                if error.context.contains_key("writeAttempted") {
                    rejected_write = Some(error);
                }
            }
            Ok(None) => return rejected_write.map_or(Ok(None), Err),
            result => return result,
        }
    }
    unreachable!("bounded retries return from the loop")
}

pub fn register_if_running(
    data_dir: &Path,
    root: &str,
    source: &str,
) -> Result<Option<MutationResult>> {
    let request_id = fs::unique_id()?;
    send(data_dir, None, Some((root, source)), Some(&request_id))
}
