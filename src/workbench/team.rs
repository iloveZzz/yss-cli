use std::{path::Path, time::Duration};

use reqwest::{Client, Url};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{FileSnapshot, Root, lock_root},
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
    /// 读取当前或指定历史团队轮次
    Show {
        #[arg(long)]
        spec_id: String,
        #[arg(long)]
        round: Option<String>,
    },
    /// 保存报告并尝试提交，或仅保存本机待提交报告
    Report {
        #[arg(long)]
        spec_id: String,
        #[arg(long)]
        input: String,
        #[arg(long)]
        save_only: bool,
    },
    /// 读取本机保存的待提交报告
    Pending {
        #[arg(long)]
        spec_id: String,
        #[arg(long)]
        project: String,
    },
    /// 核对原操作回执、权限和目标版本，再提交已保存报告
    Submit {
        #[arg(long)]
        spec_id: String,
        #[arg(long)]
        project: String,
        #[arg(long)]
        operation_id: String,
    },
    /// 查回实际受理的操作回执
    Receipt {
        #[arg(long)]
        project: String,
        #[arg(long)]
        operation_id: String,
    },
    /// 绑定启动中的工作，迟到结果可按原轮归档
    Bind {
        #[arg(long)]
        input: String,
    },
    /// 在具备项目 origin 权限时只读下载已受理报告的受控原件（校验 SHA-256）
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
        return Err(invalid("团队项目、轮次和操作标识格式无效"));
    }
    Ok(value)
}
fn field<'a>(value: &'a Value, name: &str) -> Result<&'a str> {
    value[name]
        .as_str()
        .ok_or_else(|| invalid("团队请求缺少必要字段").context("field", name))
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

    let folder = RelPath::new(format!(
        "team-cli-{}",
        Sha256::of(format!("{service_origin}\n{}", settings.token).as_bytes())
    ))?;
    let account_dir = directory.join(folder.as_str());
    match root.inspect(&folder)? {
        FileSnapshot::Missing => {
            if let Err(error) = root.create_private_dir(&folder)
                && !matches!(root.inspect(&folder)?, FileSnapshot::Directory { .. })
            {
                return Err(error);
            }
        }
        FileSnapshot::Directory { .. } => {}
        _ => {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "团队账号缓存目录不安全",
            ));
        }
    }
    let _lock = lock_root(&account_dir)?;
    let account_root = Root::open(&account_dir)?;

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
        root: account_root,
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
            _ = cancel.cancelled() => Err(YssError::new(ErrorCode::Cancelled, "团队操作已取消，请核对原回执")),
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
    root: Root,
    origin: String,
    token: String,
    client: Client,
}

impl Team {
    fn file(&self, prefix: &str, key: &Value) -> Result<RelPath> {
        RelPath::new(format!(
            "{prefix}-{}.json",
            Sha256::of(&serde_json::to_vec(key).map_err(|_| invalid("团队键格式无效"))?)
        ))
    }

    fn read(&self, file: &RelPath) -> Result<Option<Value>> {
        if self.root.inspect(file)? == FileSnapshot::Missing {
            return Ok(None);
        }
        let bytes = self.root.read_checked(file, RESPONSE_MAX as u64)?.bytes;
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| invalid("本机团队记录无法解析"))
    }

    fn write(&self, file: &RelPath, value: &Value) -> Result<()> {
        let bytes = serde_json::to_vec(value).map_err(|_| invalid("不能保存本机团队记录"))?;
        if bytes.len() > RESPONSE_MAX {
            return Err(invalid("本机团队记录超出可保存大小"));
        }
        let prior = self.root.inspect(file)?;
        let name = RelPath::new(format!(".save-{}", crate::fs::unique_id()?))?;
        let created = self.root.create_private_file(&name, &bytes)?;
        let result = self
            .root
            .rename(&name, file, &prior, prior != FileSnapshot::Missing);
        if result.is_err() && self.root.inspect(&name)? == created {
            self.root.remove(&name, &created)?;
        }
        result
    }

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

    async fn projects(&self) -> Result<Value> {
        let file = self.file("cache", &json!("projects"))?;
        match self.online("/projects", None).await {
            Ok(value) => {
                let result =
                    json!({ "freshness": "online", "readAt": super::now(), "value": value });
                self.write(&file, &result)?;
                Ok(result)
            }
            Err(error) if error.code == ErrorCode::Network => {
                let mut cached = self.read(&file)?.ok_or(error)?;
                cached["freshness"] = json!("cached");
                Ok(cached)
            }
            Err(error) => {
                let present = self.root.inspect(&file)?;
                if present != FileSnapshot::Missing {
                    self.root.remove(&file, &present)?;
                }
                Err(error)
            }
        }
    }

    fn project<'a>(&self, access: &'a Value, project: &str) -> Result<&'a Value> {
        access["value"]["items"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["id"] == project))
            .ok_or_else(denied)
    }

    async fn view(&self, path: &str, body: Option<&Value>, project: Option<&str>) -> Result<Value> {
        let access = self.projects().await?;
        if let Some(project) = project {
            self.project(&access, project)?;
        }
        let key = json!([path, body, access["value"]["items"]]);
        let file = self.file("cache", &key)?;
        if access["freshness"] == "online" {
            match self.online(path, body).await {
                Ok(value) => {
                    let result =
                        json!({ "freshness": "online", "readAt": super::now(), "value": value });
                    self.write(&file, &result)?;
                    return Ok(result);
                }
                Err(error) if error.code == ErrorCode::Network => {}
                Err(error) => {
                    let present = self.root.inspect(&file)?;
                    if present != FileSnapshot::Missing {
                        self.root.remove(&file, &present)?;
                    }
                    return Err(error);
                }
            }
        }
        let mut cached = self.read(&file)?.ok_or_else(unavailable)?;
        cached["freshness"] = json!("cached");
        Ok(cached)
    }

    fn round_path(spec: &str, round: Option<&str>) -> Result<String> {
        let mut path = format!("/specs/{}", id(spec)?);
        if let Some(round) = round {
            path.push_str(&format!("?round={}", id(round)?));
        }
        Ok(path)
    }

    async fn receipt(&self, project: &str, operation: &str) -> Result<Value> {
        self.online(
            &format!("/projects/{}/receipts/{}", id(project)?, id(operation)?),
            None,
        )
        .await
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

    fn pending_file(&self, spec: &str, project: &str) -> Result<RelPath> {
        self.file("pending", &json!([id(project)?, id(spec)?]))
    }

    async fn pending(&self, spec: &str, project: &str) -> Result<Vec<Value>> {
        self.project(&self.projects().await?, project)?;
        let rows = self
            .read(&self.pending_file(spec, project)?)?
            .unwrap_or_else(|| json!([]));
        rows.as_array()
            .cloned()
            .ok_or_else(|| invalid("本机待提交报告格式无效"))
    }

    fn record(&self, spec: &str, project: &str, rows: &[Value]) -> Result<()> {
        self.write(&self.pending_file(spec, project)?, &json!(rows))
    }

    fn operation(rows: &[Value], operation: &str) -> Option<usize> {
        rows.iter()
            .position(|row| row["action"]["operationId"] == operation)
    }

    async fn save_report(&self, spec: &str, action: Value) -> Result<Value> {
        if action["kind"] != "report" || field(&action, "summary")?.trim().is_empty() {
            return Err(invalid("仅可离线保存包含实际结果的报告"));
        }
        let project = id(field(&action, "projectId")?)?;
        let operation = id(field(&action, "operationId")?)?;
        let round = id(field(&action, "roundId")?)?;
        let mut rows = self.pending(spec, project).await?;
        if let Some(index) = Self::operation(&rows, operation) {
            if rows[index]["action"] != action {
                return Err(conflict("该报告编号已有不同内容"));
            }
            return Ok(rows[index].clone());
        }
        let exact = self
            .view(&Self::round_path(spec, Some(round))?, None, Some(project))
            .await;
        let detail = match exact {
            Ok(value) if value["freshness"] == "online" => value,
            Err(ref error) if error.code != ErrorCode::Network => return Err(error.clone()),
            old => {
                let latest = self
                    .view(&Self::round_path(spec, None)?, None, Some(project))
                    .await;
                match latest {
                    Ok(value)
                        if value["value"]["round"]["id"] == round
                            && old.as_ref().ok().is_none_or(|old| {
                                value["readAt"].as_str() >= old["readAt"].as_str()
                            }) =>
                    {
                        value
                    }
                    Err(error) if error.code != ErrorCode::Network => return Err(error),
                    _ => old?,
                }
            }
        };
        let value = &detail["value"];
        let view = &value["round"];
        let version = if view["active"] == true {
            Some(&view["goal"])
        } else {
            view["versions"].as_array().and_then(|versions| {
                versions
                    .iter()
                    .find(|row| row["version"] == action["goalVersion"])
            })
        };
        if value["spec"]["projectId"] != project
            || view["id"] != round
            || version.is_none_or(|basis| {
                basis["version"] != action["goalVersion"]
                    || basis["value"]["candidate"] != action["candidate"]
            })
            || !has_report(&value["permissions"])
        {
            return Err(conflict("报告未对应当前可核对的轮次、版本或上报权限"));
        }
        let result =
            json!({ "specId": spec, "action": action, "state": "saved", "savedAt": super::now() });
        rows.push(result.clone());
        self.record(spec, project, &rows)?;
        Ok(result)
    }

    async fn submit(&self, spec: &str, project: &str, operation: &str) -> Result<Value> {
        let mut rows = self.pending(spec, project).await?;
        let index = Self::operation(&rows, id(operation)?)
            .ok_or_else(|| invalid("找不到此账号保存的报告"))?;
        let action = rows[index]["action"].clone();
        let receipt = match self.online("/report-receipt", Some(&action)).await {
            Ok(value) => value,
            Err(error) if error.code == ErrorCode::Network => {
                rows[index]["message"] = json!("团队服务未连通，本机保留报告及原操作标识。");
                self.record(spec, project, &rows)?;
                return Ok(rows[index].clone());
            }
            Err(error) if error.code == ErrorCode::Conflict => {
                rows[index]["state"] = json!("review");
                rows[index]["message"] = json!(error.message);
                self.record(spec, project, &rows)?;
                return Ok(rows[index].clone());
            }
            Err(error) => return Err(error),
        };
        if !receipt.is_null() {
            rows[index]["state"] = json!("accepted");
            rows[index]["receipt"] = receipt;
            rows[index]["message"] = Value::Null;
        } else {
            let round = field(&action, "roundId")?;
            let detail = self
                .view(&Self::round_path(spec, Some(round))?, None, Some(project))
                .await?;
            let view = &detail["value"]["round"];
            if detail["freshness"] != "online" {
                return Ok(rows[index].clone());
            }
            if !has_report(&detail["value"]["permissions"])
                || view["active"] == true && view["goal"]["version"] != action["goalVersion"]
                || (view["active"] != true
                    && action["bindingId"].is_null()
                    && action["historicalObservation"] != true)
            {
                rows[index]["state"] = json!("review");
                rows[index]["message"] = json!("原轮次、版本或上报权限已变化，报告待核对。");
            } else {
                rows[index]["state"] = json!("unknown");
                rows[index]["message"] = json!("已准备发送，待核对原回执。");
                self.record(spec, project, &rows)?;
                match self.online("/actions", Some(&action)).await {
                    Ok(value) => {
                        rows[index]["state"] = json!("accepted");
                        rows[index]["receipt"] = value;
                        rows[index]["message"] = Value::Null;
                    }
                    Err(error) if error.code == ErrorCode::Network => {}
                    Err(error)
                        if error
                            .context
                            .get("httpStatus")
                            .is_some_and(|s| s == "401" || s == "404") =>
                    {
                        return Err(error);
                    }
                    Err(error) => {
                        rows[index]["state"] = json!("review");
                        rows[index]["message"] = json!(error.message);
                    }
                }
            }
        }
        self.record(spec, project, &rows)?;
        Ok(rows[index].clone())
    }

    async fn dispatch(
        &self,
        command: &TeamCommand,
        input: impl FnOnce(&str) -> Result<Value>,
    ) -> Result<Value> {
        match command {
            TeamCommand::Projects => self.projects().await,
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
            TeamCommand::Show { spec_id, round } => {
                self.view(&Self::round_path(spec_id, round.as_deref())?, None, None)
                    .await
            }
            TeamCommand::Report {
                spec_id,
                input: file,
                save_only,
            } => {
                let action = input(file)?;
                let result = self.save_report(spec_id, action.clone()).await?;
                if *save_only {
                    return Ok(result);
                }
                self.submit(
                    spec_id,
                    field(&action, "projectId")?,
                    field(&action, "operationId")?,
                )
                .await
            }
            TeamCommand::Pending { spec_id, project } => {
                Ok(json!(self.pending(spec_id, project).await?))
            }
            TeamCommand::Submit {
                spec_id,
                project,
                operation_id,
            } => self.submit(spec_id, project, operation_id).await,
            TeamCommand::Receipt {
                project,
                operation_id,
            } => self.receipt(project, operation_id).await,
            TeamCommand::Bind { input: file } => {
                let request = input(file)?;
                if request["kind"] != "bindWork" {
                    return Err(invalid("此入口只用于绑定原在途工作"));
                }
                self.online("/actions", Some(&request)).await
            }
            TeamCommand::Artifact { project, digest } => self.artifact(project, digest).await,
        }
    }
}

fn has_report(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item == "report"))
}
