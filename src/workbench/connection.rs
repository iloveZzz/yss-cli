//! Verified protocol-v2 loopback session. This module never starts or owns a service.
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256 as Sha256Hasher};
use std::{collections::BTreeMap, fs, path::Path, time::Duration};
#[derive(Deserialize)]
struct Fault {
    code: String,
    message: String,
    #[serde(default)]
    context: BTreeMap<String, String>,
}

impl Fault {
    fn into_error(self) -> YssError {
        let code = match self.code.as_str() {
            "NOT_FOUND" => ErrorCode::NotFound,
            "INVALID_INPUT" | "UNSUPPORTED_SECURITY_CONSTRAINT" => ErrorCode::InvalidInput,
            "AMBIGUOUS_WORKBENCH" => ErrorCode::AmbiguousWorkbench,
            "RECOVERY_REQUIRED" | "LEGACY_DATA" => ErrorCode::RecoveryRequired,
            "LOCKED" => ErrorCode::Locked,
            "CONCURRENT_CHANGE" => ErrorCode::ConcurrentChange,
            "CONFLICT" => ErrorCode::Conflict,
            "UNSAFE_PATH" | "FORBIDDEN" => ErrorCode::UnsafePath,
            "UNSUPPORTED_FORMAT" => ErrorCode::UnsupportedFormat,
            "UNSUPPORTED_PLATFORM" => ErrorCode::UnsupportedPlatform,
            "NOT_READY"
            | "UNAVAILABLE"
            | "SESSION_EXPIRED"
            | "NOT_IMPLEMENTED"
            | "CLIENT_UPGRADE_REQUIRED"
            | "CAPABILITY_UNSUPPORTED"
            | "SERVICE_STALLED"
            | "GONE" => ErrorCode::NotReady,
            _ => ErrorCode::Io,
        };
        let mut error = YssError::new(code, self.message);
        error.context = self.context;
        error
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NodeSessionInfo {
    protocol_version: u64,
    runtime: String,
    version: String,
    pid: u64,
    data_dir: String,
    database_id: String,
    instance_id: String,
    origin: String,
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChallengeProof {
    proof: String,
    instance_id: String,
}

#[derive(Deserialize)]
struct ApiErrorEnvelope {
    error: Fault,
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub(super) fn random_hex_id() -> Result<String> {
    let mut buf = [0u8; 16];
    getrandom::fill(&mut buf).map_err(|_| YssError::new(ErrorCode::Io, "无法生成随机请求标识"))?;
    Ok(hex_encode(&buf))
}

fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let digest = Sha256Hasher::digest(key);
        k_block[..32].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Sha256Hasher::new();
    inner.update(ipad);
    inner.update(msg);
    let inner_digest = inner.finalize();

    let mut outer = Sha256Hasher::new();
    outer.update(opad);
    outer.update(inner_digest);
    hex_encode(&outer.finalize())
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

pub(super) fn is_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn parse_loopback_origin(origin: &str) -> bool {
    let Some(port_str) = origin.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    port_str.len() <= 5
        && port_str.bytes().all(|c| c.is_ascii_digit())
        && port_str.parse::<u16>().is_ok_and(|p| p > 0)
}

pub(crate) struct DirectNodeSession {
    session: NodeSessionInfo,
    cancel: Cancellation,
    client: reqwest::Client,
    rt: tokio::runtime::Runtime,
}

pub(crate) enum ProbeOutcome {
    Live(Box<DirectNodeSession>),
    ConfirmedDead,
    Unverified,
}

impl DirectNodeSession {
    pub(crate) fn data_dir(&self) -> &str {
        &self.session.data_dir
    }

    pub(crate) fn database_id(&self) -> &str {
        &self.session.database_id
    }

    pub(super) fn pid(&self) -> u64 {
        self.session.pid
    }

    pub(crate) fn instance_id(&self) -> &str {
        &self.session.instance_id
    }

    pub(crate) fn origin(&self) -> &str {
        &self.session.origin
    }

    pub(crate) fn try_connect_probe(directory: &Path, cancel: &Cancellation) -> ProbeOutcome {
        match Self::try_connect(directory, cancel) {
            Ok(Some(client)) => ProbeOutcome::Live(Box::new(client)),
            Ok(None) => ProbeOutcome::ConfirmedDead,
            // A timeout or an unverifiable session is not proof that the owner is gone.
            Err(_) => ProbeOutcome::Unverified,
        }
    }

    pub(super) fn try_connect(directory: &Path, cancel: &Cancellation) -> Result<Option<Self>> {
        cancel.check()?;
        let session_path = directory.join("workbench-node.session.json");
        let meta = match fs::symlink_metadata(&session_path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "工作台连接文件不是安全的普通文件",
            ));
        }
        if meta.len() > 16 * 1024 {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "工作台连接记录大小异常，请检查原入口",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
                return Err(YssError::new(
                    ErrorCode::UnsafePath,
                    "工作台连接记录须为当前账号私有文件",
                ));
            }
        }
        let bytes = fs::read(&session_path)?;
        let session: NodeSessionInfo = serde_json::from_slice(&bytes).map_err(|_| {
            YssError::new(
                ErrorCode::RecoveryRequired,
                "工作台连接记录无法核对，请检查原入口",
            )
        })?;
        if session.protocol_version != 2
            || session.runtime != "node"
            || !parse_loopback_origin(&session.origin)
            || session.pid == 0
            || session.version.is_empty()
            || !is_hex(&session.token, 64)
            || !is_hex(&session.instance_id, 32)
            || !is_hex(&session.database_id, 32)
        {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "工作台连接记录格式无效，请检查原入口",
            ));
        }
        let canonical_dir = fs::canonicalize(directory).unwrap_or_else(|_| directory.to_path_buf());
        let expected_dir = canonical_dir.to_string_lossy();
        #[cfg(windows)]
        let expected_dir = expected_dir.strip_prefix(r"\\?\").unwrap_or(&expected_dir);
        if session.data_dir != expected_dir {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "工作台连接记录属于其他数据目录",
            ));
        }

        let mut challenge_bytes = [0u8; 32];
        getrandom::fill(&mut challenge_bytes)
            .map_err(|_| YssError::new(ErrorCode::Io, "无法生成会话核验挑战"))?;
        let challenge = hex_encode(&challenge_bytes);

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| YssError::new(ErrorCode::Io, "无法初始化本地通信运行时"))?;
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = {
            let _guard = rt.enter();
            reqwest::Client::builder()
                .tls_backend_rustls()
                .no_proxy()
                .retry(reqwest::retry::never())
                .redirect(reqwest::redirect::Policy::none())
                .referer(false)
                .connect_timeout(Duration::from_millis(800))
                .timeout(Duration::from_secs(15))
                .build()
                .map_err(|_| YssError::new(ErrorCode::Io, "无法创建本地工作台客户端"))?
        };

        let challenge_url = format!(
            "{}/api/desktop-challenge?challenge={challenge}",
            session.origin
        );
        let verify = async {
            let resp = client
                .get(&challenge_url)
                .timeout(Duration::from_millis(1200))
                .send()
                .await?;
            let ok = resp.status().is_success();
            let bytes = resp.bytes().await?;
            Ok::<_, reqwest::Error>((ok, bytes))
        };
        let response = rt.block_on(async {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => None,
                result = verify => Some(result),
            }
        });
        let (challenge_ok, body) = match response
            .ok_or_else(|| YssError::new(ErrorCode::Cancelled, "已取消连接工作台"))?
        {
            Ok(pair) => pair,
            Err(e) if e.is_connect() && !e.is_timeout() => return Ok(None),
            Err(_) => {
                return Err(YssError::new(
                    ErrorCode::RecoveryRequired,
                    "未能核对工作台服务，请检查原实例",
                ));
            }
        };
        if !challenge_ok {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "工作台服务协议无法核对",
            ));
        }
        let proof: ChallengeProof = serde_json::from_slice(&body)
            .map_err(|_| YssError::new(ErrorCode::RecoveryRequired, "原工作台服务身份无法验证"))?;
        let payload = serde_json::to_string(&json!([
            session.protocol_version,
            session.version,
            session.pid,
            session.origin,
            session.instance_id,
            session.data_dir,
            session.database_id,
            challenge,
        ]))
        .map_err(|_| YssError::new(ErrorCode::Io, "无法编码会话核验摘要"))?;
        let expected_proof = hmac_sha256_hex(session.token.as_bytes(), payload.as_bytes());
        if proof.instance_id != session.instance_id
            || !constant_time_eq(&proof.proof, &expected_proof)
        {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "原工作台服务身份无法验证",
            ));
        }

        if fs::read(&session_path).ok().as_deref() != Some(bytes.as_slice()) {
            return Err(YssError::new(
                ErrorCode::NotReady,
                "核验期间工作台已切换，请重新连接",
            ));
        }
        Ok(Some(Self {
            session,
            cancel: cancel.clone(),
            client,
            rt,
        }))
    }

    pub(super) fn require_capability(&self, name: &str) -> Result<()> {
        let info = self.call("/api/node-session", None)?;
        if info["capabilities"]
            .as_array()
            .is_some_and(|list| list.iter().any(|v| v == name))
        {
            return Ok(());
        }
        Err(YssError::new(
            ErrorCode::NotReady,
            format!("工作台未声明能力 {name}，请升级 YSS Desktop"),
        )
        .context("requiredCapability", name))
    }

    pub(crate) fn call(&self, path: &str, body: Option<&Value>) -> Result<Value> {
        self.call_with_timeout(path, body, None)
    }

    pub(super) fn call_with_timeout(
        &self,
        path: &str,
        body: Option<&Value>,
        timeout: Option<Duration>,
    ) -> Result<Value> {
        if !path.starts_with("/api/") {
            return Err(YssError::new(ErrorCode::InvalidInput, "工作台接口路径无效"));
        }
        let url = format!("{}{path}", self.session.origin);
        let mut req = match body {
            Some(payload) => self
                .client
                .post(&url)
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(serde_json::to_vec(payload).map_err(|_| {
                    YssError::new(ErrorCode::InvalidInput, "工作台请求载荷编码失败")
                })?),
            None => self.client.get(&url),
        };
        if let Some(limit) = timeout {
            req = req.timeout(limit.min(Duration::from_secs(18)));
        }
        req = req.header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {}", self.session.token),
        );
        let response = async {
            let resp = req.send().await?;
            let status = resp.status();
            let bytes = resp.bytes().await?;
            Ok::<_, reqwest::Error>((status, bytes))
        };
        let with_request = |error: YssError| match body.and_then(|value| {
            value["requestId"]
                .as_str()
                .or_else(|| value["basis"]["requestId"].as_str())
        }) {
            Some(id) => error.context("requestId", id),
            None => error,
        };
        let (status, bytes) = self.rt.block_on(async {
            tokio::select! {
                biased;
                _ = self.cancel.cancelled() => Err(YssError::new(ErrorCode::Cancelled, "操作已取消，请核对原请求回执")),
                result = response => result.map_err(|_| YssError::new(ErrorCode::NotReady, "工作台连接中断，请先核对原请求回执再重试")),
            }
        }).map_err(with_request)?;
        let parsed: Value = serde_json::from_slice(&bytes)
            .map_err(|_| with_request(YssError::new(ErrorCode::Io, "工作台响应无法核对")))?;
        if status.is_success() {
            return Ok(parsed);
        }
        if let Ok(env) = serde_json::from_value::<ApiErrorEnvelope>(parsed) {
            return Err(env.error.into_error());
        }
        Err(YssError::new(
            ErrorCode::Io,
            format!("工作台请求失败（HTTP {}）", status.as_u16()),
        ))
    }
}
