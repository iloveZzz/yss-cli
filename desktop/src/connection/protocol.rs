use crate::random_id;
use hmac::{Hmac, Mac};
use reqwest::blocking::{Client, Response};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use url::Url;
use yss::workbench::desktop_protocol::{DesktopInfo, PROTOCOL_VERSION, REQUIRED_CAPABILITIES};

const MAX_RESPONSE: u64 = 1024 * 1024;
pub(super) const NO_LOCAL_LISTENER: &str = "无法连接工作台服务";

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Session {
    version: u32,
    pub(crate) origin: String,
    pub(crate) token: String,
    #[serde(skip)]
    snapshot: Option<yss::fs::FileSnapshot>,
    #[serde(skip)]
    pub(super) root: Option<yss::fs::RootIdentity>,
    #[serde(skip)]
    data_dir: PathBuf,
}
fn client() -> Result<Client, String> {
    let tls = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| "连接配置失败")?
    .with_root_certificates(rustls::RootCertStore::empty())
    .with_no_client_auth();
    Client::builder()
        .no_proxy()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(5))
        .use_preconfigured_tls(tls)
        .build()
        .map_err(|_| "无法建立本机连接".into())
}
fn read_json(response: Response) -> Result<Value, String> {
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取工作台响应失败")?;
    if bytes.len() as u64 > MAX_RESPONSE {
        return Err("工作台响应过大".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "工作台响应格式无效".into())
}

fn rejection(value: &Value) -> String {
    value
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("工作台拒绝操作")
        .to_owned()
}

pub(crate) fn json_response(response: Response) -> Result<Value, String> {
    let status = response.status();
    let value = read_json(response)?;
    if !status.is_success() {
        return Err(rejection(&value));
    }
    Ok(value)
}
fn challenge(client: &Client, session: &Session) -> Result<(), String> {
    let nonce = format!("{}{}", random_id()?, random_id()?);
    let url = format!(
        "{}/api/desktop-challenge?nonce={nonce}",
        session.origin.trim_end_matches('/')
    );
    let response = client.get(url).send().map_err(request_error)?;
    if matches!(
        response.status(),
        reqwest::StatusCode::UNAUTHORIZED
            | reqwest::StatusCode::FORBIDDEN
            | reqwest::StatusCode::NOT_FOUND
    ) {
        return Err("现有服务未提供桌面协议，请在原工作台处理作业，结束旧服务后重试".into());
    }
    let value = json_response(response)?;
    let proof = value
        .get("proof")
        .and_then(Value::as_str)
        .ok_or("工作台身份验证无效")?;
    if proof.len() != 64
        || !proof
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("工作台身份验证无效".into());
    }
    let mut decoded = [0u8; 32];
    for (i, out) in decoded.iter_mut().enumerate() {
        *out =
            u8::from_str_radix(&proof[i * 2..i * 2 + 2], 16).map_err(|_| "工作台身份验证无效")?;
    }
    let mut mac = Hmac::<sha2::Sha256>::new_from_slice(session.token.as_bytes())
        .map_err(|_| "工作台身份验证失败")?;
    mac.update(nonce.as_bytes());
    mac.verify_slice(&decoded)
        .map_err(|_| "工作台身份验证失败，请检查端口和会话".into())
}
pub(crate) fn get_response(session: &Session, path: &str) -> Result<Response, String> {
    validate_live_session(session)?;
    let client = client()?;
    challenge(&client, session)?;
    let mut request = client
        .get(format!("{}{}", session.origin.trim_end_matches('/'), path))
        .bearer_auth(&session.token);
    // Diagnostics runs several version checks and starts Pi's model probe.
    if path == "/api/system" {
        request = request.timeout(Duration::from_secs(60));
    }
    request.send().map_err(request_error)
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "等待工作台响应超时，请核对原服务后重试".into()
    } else if error.is_connect() {
        NO_LOCAL_LISTENER.into()
    } else {
        "工作台连接中断，请核对原服务后重试".into()
    }
}
pub(crate) fn get(session: &Session, path: &str) -> Result<Value, String> {
    let response = get_response(session, path)?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("当前工作台版本尚不支持桌面连接，请先通过原入口处理运行中的作业并升级".into());
    }
    json_response(response)
}
#[derive(Debug)]
pub(super) struct WriteError {
    pub message: String,
    pub unknown: bool,
    pub attachment_expired: bool,
}

impl From<String> for WriteError {
    fn from(message: String) -> Self {
        Self {
            message,
            unknown: false,
            attachment_expired: false,
        }
    }
}

pub(super) fn write(
    session: &Session,
    path: &str,
    body: &impl Serialize,
) -> Result<Value, WriteError> {
    validate_live_session(session)?;
    let client = client()?;
    challenge(&client, session)?;
    let origin = session.origin.trim_end_matches('/');
    let response = client
        .post(format!("{origin}{path}"))
        .bearer_auth(&session.token)
        .header(reqwest::header::ORIGIN, origin)
        .json(body)
        .send()
        .map_err(|error| WriteError {
            message: "无法连接工作台服务".into(),
            unknown: !error.is_connect() && !error.is_builder(),
            attachment_expired: false,
        })?;
    let status = response.status();
    let value = read_json(response).map_err(|message| WriteError {
        message,
        unknown: !status.is_client_error(),
        attachment_expired: false,
    })?;
    if status.is_success() {
        Ok(value)
    } else {
        Err(WriteError {
            message: rejection(&value),
            unknown: !status.is_client_error(),
            attachment_expired: status.is_client_error()
                && value
                    .pointer("/error/context/attachmentExpired")
                    .and_then(Value::as_str)
                    == Some("true"),
        })
    }
}

pub(crate) fn post(session: &Session, path: &str, body: Value) -> Result<Value, String> {
    write(session, path, &body).map_err(|error| error.message)
}

pub(super) fn read_session(data_dir: &Path) -> Result<Option<Session>, String> {
    if !data_dir.exists() {
        return Ok(None);
    }
    let root = yss::fs::Root::open(data_dir).map_err(|_| "工作台数据目录不安全或不可访问")?;
    let path = yss::model::RelPath::new("session.json").map_err(|_| "工作台会话路径无效")?;
    let checked = match root.read_private_checked(&path, 4096) {
        Ok(value) => value,
        Err(error)
            if error
                .context
                .get("kind")
                .is_some_and(|kind| kind == "NotFound") =>
        {
            return Ok(None);
        }
        Err(_) => return Err("工作台会话文件权限不安全或不可读取".into()),
    };
    let mut session: Session =
        serde_json::from_slice(&checked.bytes).map_err(|_| "工作台会话无效")?;
    let origin = Url::parse(&session.origin).map_err(|_| "工作台地址无效")?;
    if session.version != 1
        || origin.scheme() != "http"
        || origin.host_str() != Some("127.0.0.1")
        || origin.port().is_none()
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
        || !origin.username().is_empty()
        || origin.password().is_some()
        || session.token.len() != 64
        || !session.token.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("工作台会话无效".into());
    }
    root.revalidate().map_err(|_| "工作台目录发生变化")?;
    session.snapshot = Some(checked.snapshot);
    session.root = Some(root.identity.clone());
    session.data_dir = data_dir.to_path_buf();
    Ok(Some(session))
}
fn validate_live_session(session: &Session) -> Result<(), String> {
    if read_session(&session.data_dir)?.as_ref() != Some(session) {
        return Err("工作台会话发生变化，请重新连接".into());
    }
    Ok(())
}
pub(super) fn read_data_id(data_dir: &Path) -> Result<String, String> {
    let root = yss::fs::Root::open(data_dir).map_err(|_| "工作台数据目录不安全或不可访问")?;
    let path = yss::model::RelPath::new("state.json").map_err(|_| "工作台存储标识无效")?;
    let checked = root
        .read_checked(&path, 16 * 1024)
        .map_err(|_| "无法读取工作台存储标识")?;
    let marker: Value = serde_json::from_slice(&checked.bytes).map_err(|_| "工作台存储标识无效")?;
    let expected = marker
        .get("databaseId")
        .and_then(Value::as_str)
        .ok_or("工作台存储标识缺失")?
        .to_owned();
    root.revalidate().map_err(|_| "工作台目录发生变化")?;
    Ok(expected)
}
const INCOMPATIBLE_DESKTOP_PROTOCOL: &str =
    "现有工作台未提供兼容的桌面协议；请先处理活动作业并升级";

pub(super) fn check_info(session: &Session) -> Result<DesktopInfo, String> {
    let info: DesktopInfo = serde_json::from_value(get(session, "/api/desktop-info")?)
        .map_err(|_| INCOMPATIBLE_DESKTOP_PROTOCOL)?;
    if info.protocol != PROTOCOL_VERSION
        || info.instance_id.is_empty()
        || info.data_id.is_empty()
        || !REQUIRED_CAPABILITIES
            .iter()
            .all(|capability| info.supports(capability))
    {
        return Err(INCOMPATIBLE_DESKTOP_PROTOCOL.into());
    }
    Ok(info)
}
