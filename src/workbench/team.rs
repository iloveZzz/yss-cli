use std::{path::Path, time::Duration};

use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::Root,
    model::{RelPath, Sha256},
};

const RESPONSE_MAX: usize = 16 * 1024 * 1024;

#[derive(clap::Subcommand)]
pub enum TeamCommand {
    /// 查看当前账号获准的项目
    Projects,
    /// 搜索获准的团队规格并返回计数
    List {
        #[arg(long)]
        project: Option<String>,
        #[arg(long, default_value = "")]
        query: String,
    },
    /// 按项目 ID 与文件或工单来源定位团队规格
    Locate {
        #[arg(long)]
        input: String,
    },
    /// 在线查阅团队规格的正文、需求与验收及 Playbook 证据
    Show {
        #[arg(long)]
        spec_id: String,
    },
    #[command(name = "report", aliases = ["pending", "submit", "receipt", "bind", "begin", "advance", "open"],
        hide = true, about = "旧团队 Spec 流程已停用")]
    Retired {
        #[arg(allow_hyphen_values = true, trailing_var_arg = true, hide = true)]
        args: Vec<std::ffi::OsString>,
    },
    /// 在具备项目 origin 权限时只读下载获准的受控原件（校验 SHA-256）
    Artifact {
        #[arg(long)]
        project: String,
        #[arg(long)]
        digest: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    url: String,
    token: String,
}

fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}
fn conflict(message: &str) -> YssError {
    YssError::new(ErrorCode::Conflict, message)
}
fn unavailable() -> YssError {
    YssError::new(ErrorCode::Network, "无法连接团队共享服务")
}
fn denied() -> YssError {
    YssError::new(ErrorCode::NotReady, "当前账号无法查看该团队项目").context("httpStatus", 404)
}
fn id(value: &str) -> Result<&str> {
    if value.is_empty()
        || value.len() > 100
        || !value.as_bytes()[0].is_ascii_alphanumeric()
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
    {
        return Err(invalid("团队项目或规格标识格式无效"));
    }
    Ok(value)
}
fn field<'a>(value: &'a Value, name: &str) -> Result<&'a str> {
    value[name]
        .as_str()
        .ok_or_else(|| invalid("团队请求缺少必要字段").context("field", name))
}
// A legacy service can return unfiltered rounds and cached artifact grants.
fn require_reader(response: &reqwest::Response) -> Result<()> {
    if response
        .headers()
        .get("x-yss-team-reader")
        .is_some_and(|v| v == "1")
    {
        Ok(())
    } else {
        Err(YssError::new(
            ErrorCode::NotReady,
            "团队服务尚未提供新版只读规格，请升级服务",
        ))
    }
}

fn config(root: &Root) -> Result<Config> {
    let path = RelPath::new("team-client.json")?;
    let file = root.read_checked(&path, 8192)?;
    #[cfg(unix)]
    if file
        .snapshot
        .descriptor()
        .is_none_or(|d| d.mode & 0o077 != 0)
    {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "team-client.json 必须是当前账号私有文件",
        ));
    }
    serde_json::from_slice(&file.bytes).map_err(|_| invalid("team-client.json 格式无效"))
}
fn origin(raw: &str) -> Result<String> {
    let url = Url::parse(raw).map_err(|_| invalid("团队服务地址无效"))?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && loopback)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
    {
        return Err(invalid("团队服务地址须为 HTTPS 源或本机回环 HTTP"));
    }
    Ok(url.origin().ascii_serialization())
}

pub fn execute(
    directory: &Path,
    command: &TeamCommand,
    input: impl FnOnce(&str) -> Result<Value>,
    cancel: &Cancellation,
) -> Result<Value> {
    super::data_dir::reject_git(directory)?;
    if !directory.try_exists()? {
        return Err(YssError::new(
            ErrorCode::NotReady,
            "尚未配置团队账号，请核对数据目录及 team-client.json",
        ));
    }
    let directory = std::fs::canonicalize(directory)?;
    super::data_dir::reject_git(&directory)?;
    let root = Root::open(&directory)?;
    let settings = config(&root)?;
    let service_origin = origin(&settings.url)?;
    if settings.token.len() != 64
        || !settings
            .token
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(invalid("团队账号凭证格式无效"));
    }

    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = Client::builder()
        .tls_backend_rustls()
        .no_proxy()
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .timeout(Duration::from_secs(4))
        .connect_timeout(Duration::from_secs(2))
        .build()
        .map_err(|_| unavailable())?;
    let team = Team {
        origin: service_origin,
        token: settings.token,
        client,
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(YssError::new(ErrorCode::Cancelled, "团队查询已取消")),
            result = team.dispatch(command, input) => {
                let current = config(&root)?;
                if current.token != team.token || origin(&current.url)? != team.origin {
                    return Err(YssError::new(ErrorCode::ConcurrentChange, "团队账号已切换，请重新读取"));
                }
                result
            }
        }
    })
}

struct Team {
    origin: String,
    token: String,
    client: Client,
}

impl Team {
    async fn online(&self, path: &str, body: Option<&Value>) -> Result<Value> {
        let uri = format!("{}/v1/team{path}", self.origin);
        let mut request = if let Some(body) = body {
            self.client
                .post(&uri)
                .header("content-type", "application/json")
                .body(body.to_string())
        } else {
            self.client.get(&uri)
        }
        .bearer_auth(&self.token);
        request = request.header("accept", "application/json");
        let mut response = request.send().await.map_err(|_| unavailable())?;
        require_reader(&response)?;
        let status = response.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if bytes.len() + chunk.len() > RESPONSE_MAX {
                return Err(invalid("团队响应超过大小限制"));
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
        if status.is_success() {
            return Ok(value);
        }
        let code = match status.as_u16() {
            400 => ErrorCode::InvalidInput,
            401 | 403 | 404 => ErrorCode::NotReady,
            409 => ErrorCode::Conflict,
            _ => ErrorCode::Network,
        };
        let mut error = YssError::new(
            code,
            value["error"]["message"]
                .as_str()
                .unwrap_or("团队请求无法受理"),
        )
        .context("httpStatus", status.as_u16());
        if let Some(context) = value["error"]["context"].as_object() {
            for (key, detail) in context {
                if let Some(text) = detail.as_str() {
                    error = error.context(key, text);
                }
            }
        }
        Err(error)
    }

    // Never use the old offline account cache. Recheck the grant for this read.
    async fn view(&self, path: &str, body: Option<&Value>, project: Option<&str>) -> Result<Value> {
        if let Some(project) = project {
            let access = self.online("/projects", None).await?;
            if !access["items"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["id"] == project))
            {
                return Err(denied());
            }
        }
        let value = self.online(path, body).await?;
        Ok(json!({ "freshness": "online", "readAt": super::now(), "value": value }))
    }

    async fn artifact(&self, project: &str, artifact_digest: &str) -> Result<Value> {
        let project = id(project)?;
        if artifact_digest.len() != 64
            || !artifact_digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(invalid("受控原件摘要必须为 64 位小写十六进制 SHA-256"));
        }
        let uri = format!(
            "{}/v1/team/projects/{}/artifacts/{}",
            self.origin, project, artifact_digest
        );
        let mut response = self
            .client
            .get(&uri)
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(|_| unavailable())?;
        require_reader(&response)?;
        let status = response.status();
        let kind = response
            .headers()
            .get("x-team-artifact-kind")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("patch")
            .to_string();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
            if bytes.len() + chunk.len() > RESPONSE_MAX {
                return Err(invalid("受控原件体积超过限制"));
            }
            bytes.extend_from_slice(&chunk);
        }
        if !status.is_success() {
            let value: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
            let code = match status.as_u16() {
                400 => ErrorCode::InvalidInput,
                401 | 403 | 404 => ErrorCode::NotReady,
                409 => ErrorCode::Conflict,
                _ => ErrorCode::Network,
            };
            return Err(YssError::new(
                code,
                value["error"]["message"]
                    .as_str()
                    .unwrap_or("无法读取受控原件"),
            )
            .context("httpStatus", status.as_u16()));
        }
        let actual = Sha256::of(&bytes).to_string();
        if actual != artifact_digest {
            return Err(conflict("下载的受控原件 SHA-256 校验失败"));
        }
        let text = String::from_utf8(bytes.clone())
            .map_err(|_| invalid("受控原件不是合法的 UTF-8 文本"))?;
        Ok(json!({
            "projectId": project,
            "digest": actual,
            "kind": kind,
            "byteLength": bytes.len(),
            "text": text,
        }))
    }

    async fn dispatch(
        &self,
        command: &TeamCommand,
        input: impl FnOnce(&str) -> Result<Value>,
    ) -> Result<Value> {
        match command {
            TeamCommand::Projects => self.view("/projects", None, None).await,
            TeamCommand::List { project, query } => {
                let mut url = Url::parse(&self.origin).map_err(|_| invalid("团队服务地址无效"))?;
                url.query_pairs_mut().append_pair("q", query);
                if let Some(project) = project {
                    url.query_pairs_mut().append_pair("project", id(project)?);
                }
                self.view(
                    &format!("/specs?{}", url.query().unwrap_or_default()),
                    None,
                    project.as_deref(),
                )
                .await
            }
            TeamCommand::Locate { input: file } => {
                let request = input(file)?;
                self.view(
                    "/locate",
                    Some(&request),
                    Some(field(&request, "projectId")?),
                )
                .await
            }
            TeamCommand::Show { spec_id } => {
                self.view(&format!("/specs/{}/reader", id(spec_id)?), None, None)
                    .await
            }
            TeamCommand::Retired { .. } => Err(super::retired()),
            TeamCommand::Artifact { project, digest } => self.artifact(project, digest).await,
        }
    }
}
