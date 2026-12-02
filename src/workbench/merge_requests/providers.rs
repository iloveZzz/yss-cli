use super::{DetailSection, ListStatus, Order, Platform, ReadIssue, Repository};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    workbench::{process, sources},
};
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    env,
    path::Path,
    process::Command,
    time::Duration,
};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

const PAGE_SIZE: usize = 25;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Summary>,
    pub next_page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    continuation_issue: Option<ReadIssue>,
    pub read_at: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub number: u64,
    pub title: Option<String>,
    pub author: Option<String>,
    pub created_at: Option<String>,
    pub updated_at: Option<String>,
    pub status: &'static str,
    pub draft: Option<bool>,
    pub url: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    #[serde(flatten)]
    fields: DetailFields,
    pub review: Signal,
    pub ci: Signal,
    pub historical_ci: Vec<Signal>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DetailFields {
    #[serde(flatten)]
    pub summary: Summary,
    pub description: Option<String>,
    pub description_available: bool,
    pub source_branch: Option<String>,
    pub target_branch: Option<String>,
    pub source_repository: Option<String>,
    pub target_repository: Option<String>,
    pub merged_at: Option<String>,
    pub closed_at: Option<String>,
}

#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub(super) enum DetailSectionData {
    Base {
        #[serde(flatten)]
        fields: Box<DetailFields>,
        version: String,
        history_available: bool,
    },
    Summary {
        number: u64,
        version: String,
        signal: Signal,
    },
    History {
        number: u64,
        version: String,
        historical_ci: Vec<Signal>,
        signal: Signal,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signal {
    pub status: &'static str,
    pub message: Option<String>,
    pub commit: Option<String>,
    pub at: Option<String>,
}

impl Signal {
    fn new(status: &'static str, message: Option<String>) -> Self {
        Self {
            status,
            message,
            commit: None,
            at: None,
        }
    }

    fn unavailable(error: YssError) -> Self {
        Self::new("unavailable", Some(classify(&error).message))
    }

    fn read_failure(error: YssError) -> Self {
        let issue = classify(&error);
        let status = match issue.code {
            "network" | "rateLimit" | "unavailable" => "readFailed",
            _ => "unavailable",
        };
        Self::new(status, Some(issue.message))
    }
}

pub(in crate::workbench) fn read_error(kind: &'static str, message: &'static str) -> YssError {
    let code = match kind {
        "authentication" | "permission" | "missingTool" => ErrorCode::NotReady,
        _ => ErrorCode::Network,
    };
    YssError::new(code, message).context("readIssue", kind)
}

pub(in crate::workbench) fn malformed() -> YssError {
    read_error("unavailable", "平台返回的读取结果无法识别，请在原站核对")
}

pub(in crate::workbench) fn classify(error: &YssError) -> ReadIssue {
    let code = match error.context.get("readIssue").map(String::as_str) {
        Some("authentication") => "authentication",
        Some("permission") => "permission",
        Some("rateLimit") => "rateLimit",
        Some("missingTool") => "missingTool",
        Some("limit") => "limit",
        Some("network") => "network",
        _ if error.code == ErrorCode::NotReady && error.message.starts_with("无法启动 ") => {
            "missingTool"
        }
        _ if error.code == ErrorCode::Network && error.message.ends_with("超时") => "network",
        _ if error.code == ErrorCode::Network && error.message.contains("输出超过限制") => {
            "limit"
        }
        _ => "unavailable",
    };
    ReadIssue {
        code,
        message: error.message.clone(),
    }
}

pub(in crate::workbench) struct Response {
    pub(in crate::workbench) headers: String,
    pub(in crate::workbench) body: Value,
    api_origin: String,
}

fn response_parts(output: &str) -> (&str, &str) {
    if output.starts_with("HTTP/")
        && let Some(parts) = output
            .split_once("\r\n\r\n")
            .or_else(|| output.split_once("\n\n"))
    {
        return parts;
    }
    ("", output)
}

pub(in crate::workbench) fn header_values<'a>(
    headers: &'a str,
    name: &'a str,
) -> impl Iterator<Item = &'a str> {
    headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .filter(move |(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.trim())
}

fn request_failure(status: Option<u16>, headers: &str, diagnostics: &str) -> YssError {
    let rate_limit = diagnostics.contains("rate limit") || diagnostics.contains("rate_limit");
    let pagination_limit = diagnostics.contains("maximum offset")
        || diagnostics.contains("maximum page")
        || diagnostics.contains("offset pagination") && diagnostics.contains("limit");
    match status {
        Some(401) => read_error("authentication", "本机平台连接未登录或已失效"),
        Some(429) => read_error("rateLimit", "平台限制了读取频率，请稍后重试"),
        Some(403)
            if rate_limit
                || header_values(headers, "x-ratelimit-remaining").any(|value| value == "0")
                || header_values(headers, "retry-after").any(|value| !value.is_empty()) =>
        {
            read_error("rateLimit", "平台限制了读取频率，请稍后重试")
        }
        Some(403) => read_error("permission", "当前账号无权读取该仓库或接口"),
        Some(404) => read_error("permission", "仓库或接口不可访问，请核对路径及当前账号权限")
            .context("httpStatus", "404"),
        Some(410 | 451) => read_error("permission", "仓库或接口不可访问，请核对路径及当前账号权限"),
        Some(408 | 500..=599) => read_error("network", "暂时无法连接平台，请稍后重试"),
        Some(400 | 416 | 422) | None if pagination_limit => {
            read_error("limit", "平台限制了可读取的分页范围，请在原站继续查找")
        }
        None if rate_limit => read_error("rateLimit", "平台限制了读取频率，请稍后重试"),
        _ if diagnostics.contains("auth login")
            || diagnostics.contains("not logged")
            || diagnostics.contains("no token")
            || diagnostics.contains("no credentials")
            || diagnostics.contains("authentication required")
            || diagnostics.contains("authentication failed") =>
        {
            read_error("authentication", "本机平台连接未登录或已失效")
        }
        _ if diagnostics.contains("forbidden") || diagnostics.contains("not accessible") => {
            read_error("permission", "仓库或接口不可访问，请核对路径及当前账号权限")
        }
        _ if diagnostics.contains("dial tcp")
            || diagnostics.contains("lookup ")
            || diagnostics.contains("timeout")
            || diagnostics.contains("connection ")
            || diagnostics.contains("network ")
            || diagnostics.contains("tls ")
            || diagnostics.contains("x509:") =>
        {
            read_error("network", "暂时无法连接平台，请检查网络和实例连接")
        }
        _ => read_error(
            "unavailable",
            "无法读取平台数据，请核对仓库、实例和本机连接",
        ),
    }
}

pub(super) fn configured_origin(value: &str, protocol: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    let url = if value.contains("://") {
        Url::parse(value).ok()?
    } else {
        Url::parse(&format!("{protocol}://{value}")).ok()?
    };
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    Some(url.origin().ascii_serialization())
}

pub(super) fn configured_api_origin(
    hostname: &str,
    authority: &str,
    protocol: &str,
) -> Option<String> {
    let protocol = if protocol.is_empty() {
        "https"
    } else {
        protocol
    };
    let authority = if authority.is_empty() {
        hostname
    } else {
        authority
    };
    let origin = configured_origin(authority, protocol)?;
    let url = Url::parse(&origin).ok()?;
    (url.scheme() == protocol).then_some(origin)
}

pub(super) fn credentials(
    platform: Platform,
) -> (
    &'static str,
    &'static [&'static str],
    &'static [&'static str],
) {
    match platform {
        Platform::Github => (
            "https://github.com",
            &["GH_HOST"],
            &[
                "GH_TOKEN",
                "GITHUB_TOKEN",
                "GH_ENTERPRISE_TOKEN",
                "GITHUB_ENTERPRISE_TOKEN",
            ],
        ),
        Platform::Gitlab => (
            "https://gitlab.com",
            &[
                "GITLAB_HOST",
                "GITLAB_URI",
                "GL_HOST",
                "GITLAB_URL",
                "GLAB_HOST",
                "CI_SERVER_URL",
            ],
            &[
                "GITLAB_TOKEN",
                "GITLAB_ACCESS_TOKEN",
                "OAUTH_TOKEN",
                "GLAB_TOKEN",
                "GLAB_IS_OAUTH2",
                "CI_JOB_TOKEN",
            ],
        ),
    }
}

pub(super) fn has_env_token(keys: &[&str]) -> bool {
    keys.iter().any(|key| {
        *key != "GLAB_IS_OAUTH2" && env::var_os(key).is_some_and(|value| !value.is_empty())
    })
}

pub(super) fn cli_setting(
    tool: &Path,
    directory: &Path,
    hostname: &str,
    name: &str,
    cancel: &Cancellation,
) -> Result<String> {
    let mut command = Command::new(tool);
    command
        .current_dir(directory)
        .args(["config", "get", name, "--host", hostname])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GLAB_CHECK_UPDATE", "false")
        .env("GLAB_NO_PROMPT", "1")
        .env("GLAB_SEND_TELEMETRY", "false")
        .env("NO_COLOR", "1")
        .env_remove("GH_DEBUG")
        .env_remove("GLAB_DEBUG")
        .env_remove("GLAB_DEBUG_HTTP")
        .env_remove("USER");
    let (exit, stdout, _) = process::capture_command(command, cancel, Duration::from_secs(5))?;
    Ok(if exit.success() {
        std::str::from_utf8(&stdout)
            .unwrap_or_default()
            .trim()
            .to_owned()
    } else {
        String::new()
    })
}

pub(super) struct GitlabOrigins {
    pub(super) web: String,
    api: String,
}

pub(super) fn gitlab_origins(
    tool: &Path,
    directory: &Path,
    hostname: &str,
    cancel: &Cancellation,
) -> Result<Option<GitlabOrigins>> {
    let protocol = cli_setting(tool, directory, hostname, "api_protocol", cancel)?;
    let authority = cli_setting(tool, directory, hostname, "api_host", cancel)?;
    let Some(api) = configured_api_origin(hostname, &authority, &protocol) else {
        return Ok(None);
    };
    // The CLI account is keyed by the Git host, even if API traffic goes to a
    // different host. Match the full scheme and port before applying that mapping.
    let mut web = Url::parse(&api).map_err(|_| malformed())?;
    if web.set_host(Some(hostname)).is_err() {
        return Ok(None);
    }
    let web = web.origin().ascii_serialization();
    // A global endpoint override does not establish a per-host alias.
    if api != web
        && ["GITLAB_API_HOST", "GLAB_API_PROTOCOL", "API_PROTOCOL"]
            .iter()
            .any(|key| env::var_os(key).is_some_and(|value| !value.is_empty()))
    {
        return Ok(None);
    }
    Ok(Some(GitlabOrigins { web, api }))
}

pub(in crate::workbench) fn get(
    repo: &Repository,
    path: &str,
    cancel: &Cancellation,
) -> Result<Response> {
    request(repo, path, "GET", None, cancel)
}

pub(in crate::workbench) fn write(
    repo: &Repository,
    path: &str,
    method: &str,
    body: &Value,
    cancel: &Cancellation,
) -> Result<Response> {
    if !matches!(method, "POST" | "PATCH" | "PUT" | "DELETE") {
        return Err(malformed());
    }
    let input = (!body.is_null())
        .then(|| serde_json::to_vec(body).map_err(|_| malformed()))
        .transpose()?;
    request(repo, path, method, input, cancel)
}

fn request(
    repo: &Repository,
    path: &str,
    method: &str,
    input: Option<Vec<u8>>,
    cancel: &Cancellation,
) -> Result<Response> {
    let url = Url::parse(&repo.origin).map_err(|_| malformed())?;
    if configured_origin(&repo.origin, "https").as_deref() != Some(&repo.origin) {
        return Err(malformed());
    }
    let hostname = url.host_str().ok_or_else(malformed)?;
    let (default_origin, host_keys, secret_keys) = credentials(repo.platform);
    let env_origin = host_keys
        .iter()
        .find_map(|key| env::var(key).ok().filter(|value| !value.trim().is_empty()));
    let explicitly_scoped = env_origin
        .as_deref()
        .and_then(|value| configured_origin(value, "https"))
        .as_deref()
        == Some(&repo.origin);
    let allow_env_token =
        explicitly_scoped || env_origin.is_none() && repo.origin == default_origin;
    let tool = match repo.platform {
        Platform::Github => "gh",
        Platform::Gitlab => "glab",
    };
    let executable = env::var_os("PATH")
        .and_then(|path| process::system_tool_path(tool, &path))
        .ok_or_else(|| {
            YssError::new(
                ErrorCode::NotReady,
                format!("本机缺少 {tool}，请检查平台连接"),
            )
            .context("readIssue", "missingTool")
        })?;
    let needs_origin_check = url.port().is_some() || url.scheme() != "https";
    let directory = env::temp_dir();
    let configured = match repo.platform {
        Platform::Gitlab
            if repo.origin != default_origin
                && !(explicitly_scoped && has_env_token(secret_keys)) =>
        {
            let origins = gitlab_origins(&executable, &directory, hostname, cancel)?;
            if let Some(origins) = origins
                && origins.web == repo.origin
                && (origins.api == repo.origin
                    || !cli_setting(&executable, &directory, hostname, "user", cancel)?.is_empty())
            {
                Some(origins.api)
            } else {
                None
            }
        }
        Platform::Github if needs_origin_check && !explicitly_scoped => {
            let authority = cli_setting(&executable, &directory, hostname, "api_host", cancel)?;
            configured_api_origin(hostname, &authority, "https")
                .filter(|origin| origin == &repo.origin)
        }
        _ => None,
    };
    let api_origin = configured
        .or_else(|| (!needs_origin_check || explicitly_scoped).then(|| repo.origin.clone()))
        .ok_or_else(|| {
            read_error(
                "authentication",
                "本机平台连接的 API 协议或端口与仓库实例不一致",
            )
        })?;
    let api = match repo.platform {
        Platform::Github if repo.origin == default_origin => "https://api.github.com".to_owned(),
        Platform::Github => format!("{api_origin}/api/v3"),
        Platform::Gitlab => format!("{api_origin}/api/v4"),
    };
    let mut command = Command::new(executable);
    if !allow_env_token || api_origin != repo.origin {
        for key in secret_keys {
            command.env_remove(key);
        }
    }
    command.current_dir(directory);
    command
        .args([
            "api",
            "--hostname",
            hostname,
            "--method",
            method,
            "--include",
        ])
        .arg(format!("{api}/{path}"))
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GLAB_CHECK_UPDATE", "false")
        .env("GLAB_NO_PROMPT", "1")
        .env("GLAB_SEND_TELEMETRY", "false")
        .env("NO_COLOR", "1")
        .env_remove("GH_DEBUG")
        .env_remove("GLAB_DEBUG")
        .env_remove("GLAB_DEBUG_HTTP")
        .env_remove("GIT_TRACE")
        .env_remove("GIT_TRACE_CURL");
    let (exit, stdout, stderr) = if let Some(input) = input {
        command.args(["--input", "-"]);
        process::capture_command_with_input(command, input, cancel, REQUEST_TIMEOUT)?
    } else {
        process::capture_command(command, cancel, REQUEST_TIMEOUT)?
    };
    let stdout = std::str::from_utf8(&stdout).map_err(|_| malformed())?;
    let (headers, body) = response_parts(stdout);
    let status = headers
        .lines()
        .next()
        .filter(|line| line.starts_with("HTTP/"))
        .and_then(|line| line.split_ascii_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok());
    if !exit.success() || status.is_some_and(|code| !(200..300).contains(&code)) {
        // Authenticated CLI diagnostics and response headers can contain secrets.
        let stderr = String::from_utf8_lossy(&stderr).to_ascii_lowercase();
        let classified_status = status.or_else(|| {
            stderr.rsplit("http ").find_map(|tail| {
                let code = tail.get(..3)?.parse::<u16>().ok()?;
                ((400..600).contains(&code)
                    && !tail.as_bytes().get(3).is_some_and(u8::is_ascii_digit))
                .then_some(code)
            })
        });
        let diagnostics = format!("{}\n{stderr}", body.to_ascii_lowercase());
        let error = request_failure(classified_status, headers, &diagnostics);
        return Err(match status {
            Some(code) => error.context("httpResponseStatus", code),
            None => error,
        });
    }
    Ok(Response {
        headers: headers.into(),
        body: if status == Some(204) && body.trim().is_empty() {
            Value::Null
        } else {
            serde_json::from_str(body).map_err(|_| malformed())?
        },
        api_origin,
    })
}

pub(in crate::workbench) fn next_page(
    headers: &str,
    page: u32,
    count: usize,
    size: usize,
) -> Result<Option<u32>> {
    let mut links = header_values(headers, "link").peekable();
    let has_links = links.peek().is_some();
    let linked_next = links.flat_map(|value| value.split(',')).any(|link| {
        link.split(';').skip(1).any(|parameter| {
            parameter.split_once('=').is_some_and(|(key, value)| {
                key.trim().eq_ignore_ascii_case("rel")
                    && value
                        .trim()
                        .trim_matches('"')
                        .split_ascii_whitespace()
                        .any(|relation| relation.eq_ignore_ascii_case("next"))
            })
        })
    });
    if let Some(value) = header_values(headers, "x-next-page").next() {
        if value.is_empty() && !linked_next {
            return Ok(None);
        }
        if !value.is_empty() {
            let reported = value.parse::<u32>().ok();
            if reported.is_none() || page.checked_add(1) != reported {
                return Err(read_error(
                    "limit",
                    "平台返回的后续页不可读取，请在原站继续查找",
                ));
            }
            return Ok(reported);
        }
    }
    if !linked_next && (has_links || count < size) {
        return Ok(None);
    }
    page.checked_add(1)
        .map(Some)
        .ok_or_else(|| read_error("limit", "平台分页超过可读取范围，请在原站继续查找"))
}

pub(in crate::workbench) fn identity(repo: &Repository, cancel: &Cancellation) -> Result<String> {
    let response = get(repo, "user", cancel)?;
    let id = number(&response.body, "id")
        .ok_or_else(|| read_error("authentication", "无法核对本机平台连接的登录身份"))?;
    let platform = match repo.platform {
        Platform::Github => "github",
        Platform::Gitlab => "gitlab",
    };
    let mut identity = format!("{platform}\0{}\0{id}", repo.origin);
    if response.api_origin != repo.origin {
        identity.push('\0');
        identity.push_str(&response.api_origin);
    }
    Ok(format!("{:x}", Sha256::digest(identity.as_bytes())))
}

pub(in crate::workbench) fn valid_slug(value: &str) -> bool {
    value.len() <= 512
        && value.split('/').count() >= 2
        && value.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
}

fn request_path(repo: &Repository) -> Result<(String, String)> {
    if !valid_slug(&repo.slug) {
        return Err(malformed());
    }
    match repo.platform {
        Platform::Github if repo.slug.split('/').count() == 2 => {
            let base = format!("repos/{}", repo.slug);
            Ok((format!("{base}/pulls"), base))
        }
        Platform::Github => Err(malformed()),
        Platform::Gitlab => {
            let base = format!("projects/{}", repo.slug.replace('/', "%2F"));
            Ok((format!("{base}/merge_requests"), base))
        }
    }
}

pub(in crate::workbench) fn number(value: &Value, key: &str) -> Option<u64> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .filter(|number| *number != 0)
}

fn text(value: &Value, key: &str) -> Option<String> {
    let clean: String = value
        .get(key)?
        .as_str()?
        .chars()
        .filter(|character| !character.is_control())
        .take(2048)
        .collect();
    (!clean.trim().is_empty()).then_some(clean)
}

pub(in crate::workbench) fn timestamp(value: &Value, key: &str) -> Option<String> {
    let stamp = value.get(key)?.as_str()?;
    let date = OffsetDateTime::parse(stamp, &Rfc3339).ok()?;
    date.to_offset(time::UtcOffset::UTC).format(&Rfc3339).ok()
}

fn commit(value: &Value) -> Option<&str> {
    value.as_str().filter(|sha| {
        matches!(sha.len(), 40 | 64) && sha.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn state(platform: Platform, value: &Value) -> &'static str {
    match (platform, value["state"].as_str()) {
        (Platform::Github, Some("open")) | (Platform::Gitlab, Some("opened")) => "open",
        (Platform::Gitlab, Some("merged")) => "merged",
        (Platform::Gitlab, Some("closed")) => "closed",
        (Platform::Github, Some("closed")) => {
            let merged = value["merged"].as_bool();
            let merged_at = timestamp(value, "merged_at").is_some();
            match (merged, merged_at, value.get("merged_at")) {
                (Some(false), true, _) => "unknown",
                (Some(true), _, _) | (_, true, _) => "merged",
                (Some(false), _, _) | (_, _, Some(Value::Null)) => "closed",
                _ => "unknown",
            }
        }
        _ => "unknown",
    }
}

fn summary(repo: &Repository, value: &Value) -> Result<Summary> {
    let (key, link, segment, author, handle) = match repo.platform {
        Platform::Github => ("number", "html_url", "pull", "user", "login"),
        Platform::Gitlab => ("iid", "web_url", "-/merge_requests", "author", "username"),
    };
    let number = number(value, key).ok_or_else(malformed)?;
    let expected_url = format!("{}/{segment}/{number}", repo.url.trim_end_matches('/'));
    if let Some(Value::String(actual)) = value.get(link) {
        let actual = Url::parse(actual).map_err(|_| malformed())?;
        let expected = Url::parse(&expected_url).map_err(|_| malformed())?;
        if actual.origin() != expected.origin()
            || !actual.path().eq_ignore_ascii_case(expected.path())
            || actual.query().is_some()
            || actual.fragment().is_some()
            || !actual.username().is_empty()
            || actual.password().is_some()
        {
            return Err(read_error(
                "permission",
                "平台返回了其他仓库或请求，请核对仓库来源",
            ));
        }
    }
    Ok(Summary {
        number,
        title: text(value, "title"),
        author: text(&value[author], handle),
        created_at: timestamp(value, "created_at"),
        updated_at: timestamp(value, "updated_at"),
        status: state(repo.platform, value),
        draft: value["draft"].as_bool().or_else(|| match repo.platform {
            Platform::Github => None,
            Platform::Gitlab => value["work_in_progress"].as_bool(),
        }),
        url: expected_url,
    })
}

pub(super) fn page(
    repo: &Repository,
    page: u32,
    order: Order,
    status: ListStatus,
    number: Option<u64>,
    cancel: &Cancellation,
) -> Result<Page> {
    let (path, _) = request_path(repo)?;
    if let Some(number) = number {
        return numbered_page(repo, &path, number, cancel);
    }
    let query = match (repo.platform, order) {
        (Platform::Github, Order::Updated) => "sort=updated&direction=desc",
        (Platform::Github, Order::Created) => "sort=created&direction=desc",
        (Platform::Gitlab, Order::Updated) => "scope=all&order_by=updated_at&sort=desc",
        (Platform::Gitlab, Order::Created) => "scope=all&order_by=created_at&sort=desc",
    };
    let state = match (repo.platform, status) {
        (_, ListStatus::All) => "all",
        (Platform::Github, ListStatus::Open) => "open",
        (Platform::Github, ListStatus::Merged | ListStatus::Closed) => "closed",
        (Platform::Gitlab, ListStatus::Open) => "opened",
        (Platform::Gitlab, ListStatus::Merged) => "merged",
        (Platform::Gitlab, ListStatus::Closed) => "closed",
    };
    let response = get(
        repo,
        &format!("{path}?state={state}&{query}&per_page={PAGE_SIZE}&page={page}"),
        cancel,
    )?;
    let items = response.body.as_array().ok_or_else(malformed)?;
    let (next_page, continuation_issue) =
        match next_page(&response.headers, page, items.len(), PAGE_SIZE) {
            Ok(next) => (next, None),
            Err(error) => (None, Some(classify(&error))),
        };
    Ok(Page {
        items: items
            .iter()
            .map(|item| summary(repo, item))
            .collect::<Result<_>>()?,
        next_page,
        continuation_issue,
        read_at: sources::now(),
    })
}

fn numbered_page(
    repo: &Repository,
    path: &str,
    number: u64,
    cancel: &Cancellation,
) -> Result<Page> {
    let item = match detail_base(repo, &format!("{path}/{number}"), number, cancel) {
        Ok((_, summary)) => Some(summary),
        Err(error)
            if error
                .context
                .get("httpStatus")
                .is_some_and(|status| status == "404") =>
        {
            // Both platforms can conceal an inaccessible repository as a 404.
            let scope = match repo.platform {
                Platform::Github => "",
                Platform::Gitlab => "&scope=all",
            };
            let probe = get(repo, &format!("{path}?state=all&per_page=1{scope}"), cancel)?;
            let items = probe.body.as_array().ok_or_else(malformed)?;
            for item in items {
                if summary(repo, item)?.number == number {
                    return Err(error);
                }
            }
            None
        }
        Err(error) => return Err(error),
    };
    Ok(Page {
        items: item.into_iter().collect(),
        next_page: None,
        continuation_issue: None,
        read_at: sources::now(),
    })
}

fn detail_base(
    repo: &Repository,
    path: &str,
    number: u64,
    cancel: &Cancellation,
) -> Result<(Value, Summary)> {
    let value = get(repo, path, cancel)?.body;
    let summary = summary(repo, &value)?;
    if summary.number != number {
        return Err(read_error(
            "permission",
            "平台返回了其他请求，请核对仓库来源",
        ));
    }
    Ok((value, summary))
}

fn head_commit(platform: Platform, value: &Value) -> Option<&str> {
    match platform {
        Platform::Github => commit(&value["head"]["sha"]),
        Platform::Gitlab => {
            commit(&value["sha"]).or_else(|| commit(&value["diff_refs"]["head_sha"]))
        }
    }
}

fn request_version(platform: Platform, value: &Value, summary: &Summary) -> String {
    let pipeline = &value["head_pipeline"];
    let platform_fields = match platform {
        Platform::Github => serde_json::json!({
            "description": value.get("body"),
            "descriptionAvailable": value.get("body").is_some(),
            "headRef": value["head"]["ref"],
            "headRepo": value["head"]["repo"]["full_name"],
            "baseRef": value["base"]["ref"],
            "baseRepo": value["base"]["repo"]["full_name"],
            "reviewers": reviewer_ids(&value["requested_reviewers"]),
            "teams": reviewer_ids(&value["requested_teams"]),
            "commits": value["commits"],
        }),
        Platform::Gitlab => serde_json::json!({
            "description": value.get("description"),
            "descriptionAvailable": value.get("description").is_some(),
            "sourceBranch": value["source_branch"],
            "sourceProject": value["source_project_id"],
            "targetBranch": value["target_branch"],
            "targetProject": value["target_project_id"],
            "reviewers": reviewer_ids(&value["reviewers"]),
            "reviewStatus": value["detailed_merge_status"].as_str().filter(|status|
                matches!(*status, "requested_changes" | "not_approved")),
            "pipelineField": value.get("head_pipeline").is_some(),
            "pipelineId": pipeline["id"],
            "pipelineSha": pipeline["sha"],
            "pipelineRef": pipeline["ref"],
            "pipelineProject": pipeline["project_id"],
            "pipelineStatus": pipeline["status"],
            "pipelineAt": timestamp(pipeline, "finished_at")
                .or_else(|| timestamp(pipeline, "updated_at"))
                .or_else(|| timestamp(pipeline, "created_at")),
        }),
    };
    let relevant = serde_json::json!({
        "summary": summary,
        "id": value["id"],
        "head": head_commit(platform, value),
        "mergedAt": timestamp(value, "merged_at"),
        "closedAt": timestamp(value, "closed_at"),
        "platformFields": platform_fields,
    });
    format!("{:x}", Sha256::digest(relevant.to_string().as_bytes()))
}

fn reviewer_ids(value: &Value) -> Option<Vec<u64>> {
    let mut ids: Vec<_> = value
        .as_array()?
        .iter()
        .filter_map(|reviewer| number(reviewer, "id"))
        .collect();
    ids.sort_unstable();
    Some(ids)
}

pub(super) fn detail_section(
    repo: &Repository,
    number: u64,
    section: DetailSection,
    cancel: &Cancellation,
) -> Result<DetailSectionData> {
    let (collection, base) = request_path(repo)?;
    let path = format!("{collection}/{number}");
    let (initial, summary) = detail_base(repo, &path, number, cancel)?;
    if matches!(section, DetailSection::Base) {
        let source_id = initial["source_project_id"].as_u64();
        let (value, summary, source_project) =
            if repo.platform == Platform::Gitlab && source_id.is_some_and(|id| id != 0) {
                let source_project = gitlab_source(repo, &initial, cancel);
                if initial["target_project_id"].as_u64() == source_id {
                    (initial, summary, source_project)
                } else {
                    let (value, summary) = detail_base(repo, &path, number, cancel)?;
                    let source_project = unchanged_gitlab_source(&initial, &value, source_project);
                    (value, summary, source_project)
                }
            } else {
                (initial, summary, None)
            };
        let history_available = head_commit(repo.platform, &value).is_some()
            && (repo.platform == Platform::Gitlab || value["commits"].as_u64() != Some(1));
        cancel.check()?;
        let version = request_version(repo.platform, &value, &summary);
        return Ok(DetailSectionData::Base {
            fields: Box::new(detail_fields(repo, &value, summary, source_project)),
            version,
            history_available,
        });
    }

    let version = request_version(repo.platform, &initial, &summary);
    let (mut signal, mut historical_ci) = match (section, repo.platform) {
        (DetailSection::Review, Platform::Github) => (
            github_review(repo, &path, &initial, cancel).unwrap_or_else(Signal::read_failure),
            Vec::new(),
        ),
        (DetailSection::Review, Platform::Gitlab) => (
            gitlab_review(repo, &path, &initial, cancel).unwrap_or_else(Signal::read_failure),
            Vec::new(),
        ),
        (DetailSection::Ci, Platform::Github) => {
            (github_current_ci(repo, &base, &initial, cancel), Vec::new())
        }
        (DetailSection::Ci, Platform::Gitlab) => (
            gitlab_current_ci(repo, &base, &initial, number, cancel),
            Vec::new(),
        ),
        (DetailSection::History, Platform::Github) => {
            github_history(repo, &base, &path, &initial, cancel)
        }
        (DetailSection::History, Platform::Gitlab) => {
            gitlab_history(repo, &base, &path, &initial, number, cancel)
        }
        (DetailSection::Base, _) => unreachable!(),
    };

    // Recheck access and version before releasing an optional result, even when its read failed.
    let (value, summary) = detail_base(repo, &path, number, cancel)?;
    let current_version = request_version(repo.platform, &value, &summary);
    cancel.check()?;
    if version != current_version {
        historical_ci.clear();
        signal = Signal::new("unavailable", Some("请求在读取期间更新，请重新读取".into()));
    }
    Ok(if matches!(section, DetailSection::History) {
        DetailSectionData::History {
            number,
            version: current_version,
            historical_ci,
            signal,
        }
    } else {
        DetailSectionData::Summary {
            number,
            version: current_version,
            signal,
        }
    })
}

pub(super) fn detail(repo: &Repository, number: u64, cancel: &Cancellation) -> Result<Detail> {
    let (collection, base) = request_path(repo)?;
    let path = format!("{collection}/{number}");
    let (initial, _) = detail_base(repo, &path, number, cancel)?;
    let (mut review, (mut ci, mut historical_ci), source_project) = match repo.platform {
        Platform::Github => (
            github_review(repo, &path, &initial, cancel).unwrap_or_else(Signal::unavailable),
            github_ci(repo, &base, &path, &initial, cancel),
            None,
        ),
        Platform::Gitlab => (
            gitlab_review(repo, &path, &initial, cancel).unwrap_or_else(Signal::unavailable),
            gitlab_ci(repo, &base, &path, &initial, number, cancel),
            gitlab_source(repo, &initial, cancel),
        ),
    };

    // Optional calls can outlive the user's access to the base request.
    let (value, summary) = detail_base(repo, &path, number, cancel)?;
    let head_changed = head_commit(repo.platform, &initial) != head_commit(repo.platform, &value);
    let review_fields: &[&str] = match repo.platform {
        Platform::Github => &["requested_reviewers", "requested_teams"],
        Platform::Gitlab => &["reviewers", "detailed_merge_status"],
    };
    if head_changed
        || initial["updated_at"] != value["updated_at"]
        || review_fields
            .iter()
            .any(|field| initial[*field] != value[*field])
    {
        review = Signal::new(
            "unavailable",
            Some("请求在读取期间更新，请重新读取评审与审批".into()),
        );
    }
    let pipeline_changed = repo.platform == Platform::Gitlab
        && ["id", "sha", "ref", "status"]
            .iter()
            .any(|field| initial["head_pipeline"][*field] != value["head_pipeline"][*field]);
    if head_changed || pipeline_changed {
        ci = Signal::new(
            "unavailable",
            Some("请求在读取期间更新，请重新读取 CI".into()),
        );
        historical_ci.clear();
    }

    cancel.check()?;
    Ok(Detail {
        fields: detail_fields(
            repo,
            &value,
            summary,
            unchanged_gitlab_source(&initial, &value, source_project),
        ),
        review,
        ci,
        historical_ci,
    })
}

fn detail_fields(
    repo: &Repository,
    value: &Value,
    summary: Summary,
    source_project: Option<String>,
) -> DetailFields {
    let description = value.get(match repo.platform {
        Platform::Github => "body",
        Platform::Gitlab => "description",
    });
    let description_available = matches!(description, Some(Value::String(_) | Value::Null));
    let description = description
        .and_then(Value::as_str)
        .map(|text| {
            text.chars()
                .filter(|character| !character.is_control() || matches!(character, '\n' | '\t'))
                .collect::<String>()
        })
        .filter(|text| !text.trim().is_empty());

    let (source_branch, target_branch, source_repository, target_repository) = match repo.platform {
        Platform::Github => {
            let head = &value["head"];
            let target = &value["base"];
            (
                text(head, "ref"),
                text(target, "ref"),
                text(&head["repo"], "full_name"),
                text(&target["repo"], "full_name"),
            )
        }
        Platform::Gitlab => (
            text(value, "source_branch"),
            text(value, "target_branch"),
            source_project,
            Some(repo.slug.clone()),
        ),
    };
    DetailFields {
        summary,
        description,
        description_available,
        source_branch,
        target_branch,
        source_repository,
        target_repository,
        merged_at: timestamp(value, "merged_at"),
        closed_at: timestamp(value, "closed_at"),
    }
}

fn unchanged_gitlab_source(
    initial: &Value,
    latest: &Value,
    source: Option<String>,
) -> Option<String> {
    source.filter(|_| {
        ["source_project_id", "target_project_id"]
            .iter()
            .all(|field| initial[*field] == latest[*field])
    })
}

fn github_review(
    repo: &Repository,
    path: &str,
    value: &Value,
    cancel: &Cancellation,
) -> Result<Signal> {
    let mut decisive = HashMap::new();
    let mut review_seen = false;
    for page in 1..=5 {
        let response = get(
            repo,
            &format!("{path}/reviews?per_page=50&page={page}"),
            cancel,
        )?;
        let reviews = response.body.as_array().ok_or_else(malformed)?;
        // GitHub returns reviews in chronological order. Comments do not supersede decisions.
        for review in reviews {
            let review_state = review["state"].as_str().ok_or_else(malformed)?;
            if review_state == "PENDING" {
                continue;
            }
            if !matches!(
                review_state,
                "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED" | "COMMENTED"
            ) {
                return Err(malformed());
            }
            review_seen = true;
            if matches!(review_state, "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED") {
                let reviewer = number(&review["user"], "id").ok_or_else(malformed)?;
                if review_state == "DISMISSED" {
                    decisive.remove(&reviewer);
                    continue;
                }
                let signal = if review_state == "CHANGES_REQUESTED" {
                    Signal::new("changesRequested", Some("GitHub 记录了变更请求".into()))
                } else {
                    Signal::new("approved", Some("GitHub 记录了评审批准".into()))
                };
                decisive.insert(
                    reviewer,
                    Signal {
                        commit: commit(&review["commit_id"]).map(str::to_owned),
                        at: timestamp(review, "submitted_at"),
                        ..signal
                    },
                );
            }
        }
        if next_page(&response.headers, page, reviews.len(), 50)?.is_none() {
            if let Some(signal) = decisive.into_values().max_by_key(|signal| {
                (
                    signal.status == "changesRequested",
                    signal
                        .at
                        .as_deref()
                        .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok()),
                    signal.commit.clone(),
                )
            }) {
                return Ok(signal);
            }
            let requests = [&value["requested_reviewers"], &value["requested_teams"]];
            if requests
                .iter()
                .any(|list| list.as_array().is_some_and(|values| !values.is_empty()))
            {
                return Ok(Signal::new(
                    "reviewRequired",
                    Some("GitHub 记录了待处理的评审邀请".into()),
                ));
            }
            if review_seen {
                return Ok(Signal::new("neutral", Some("GitHub 记录了评审活动".into())));
            }
            return if requests.iter().all(|list| list.is_array()) {
                Ok(Signal::new("noRecords", None))
            } else {
                Err(malformed())
            };
        }
    }
    Err(read_error("limit", "评审记录读取范围受限，请在原站核对"))
}

fn gitlab_source(repo: &Repository, value: &Value, cancel: &Cancellation) -> Option<String> {
    let source_id = number(value, "source_project_id")?;
    if number(value, "target_project_id") == Some(source_id) {
        return Some(repo.slug.clone());
    }
    let project = get(repo, &format!("projects/{source_id}"), cancel)
        .ok()?
        .body;
    if number(&project, "id") != Some(source_id) {
        return None;
    }
    text(&project, "path_with_namespace").filter(|name| valid_slug(name))
}

fn gitlab_review(
    repo: &Repository,
    path: &str,
    value: &Value,
    cancel: &Cancellation,
) -> Result<Signal> {
    // GitLab explicitly describes this status as reviewers requesting changes.
    if value["detailed_merge_status"].as_str() == Some("requested_changes") {
        return Ok(Signal::new(
            "changesRequested",
            Some("GitLab 记录了变更请求".into()),
        ));
    }
    let approvals = get(repo, &format!("{path}/approvals"), cancel)?.body;
    let users = approvals["approved_by"].as_array().ok_or_else(malformed)?;
    let reviewers = if value["reviewers"].as_array().is_some_and(Vec::is_empty) {
        Ok(Vec::new())
    } else {
        get(repo, &format!("{path}/reviewers"), cancel).and_then(|response| match response.body {
            Value::Array(reviewers) => Ok(reviewers),
            _ => Err(malformed()),
        })
    };
    if reviewers.as_ref().is_ok_and(|reviewers| {
        reviewers
            .iter()
            .any(|reviewer| reviewer["state"].as_str() == Some("requested_changes"))
    }) {
        return Ok(Signal::new(
            "changesRequested",
            Some("GitLab 记录了变更请求".into()),
        ));
    }
    if approvals["approvals_left"]
        .as_u64()
        .is_some_and(|left| left > 0)
        || value["detailed_merge_status"].as_str() == Some("not_approved")
    {
        return Ok(Signal::new(
            "reviewRequired",
            Some("GitLab 报告仍需审批".into()),
        ));
    }
    if !users.is_empty() {
        let mut signal = match approvals["approved"].as_bool() {
            Some(true) => Signal::new("approved", Some("GitLab 记录了审批".into())),
            Some(false) => Signal::new(
                "neutral",
                Some("GitLab 记录了审批，审批规则尚未满足".into()),
            ),
            None => Signal::new(
                "unavailable",
                Some("GitLab 记录了审批，无法核实审批结果".into()),
            ),
        };
        signal.at = users
            .iter()
            .filter_map(|user| user["approved_at"].as_str())
            .filter_map(|date| OffsetDateTime::parse(date, &Rfc3339).ok())
            .max()
            .and_then(|date| date.to_offset(time::UtcOffset::UTC).format(&Rfc3339).ok());
        return Ok(signal);
    }
    let reviewers = reviewers?;
    let mut pending = false;
    for reviewer in &reviewers {
        match reviewer["state"].as_str() {
            Some("unreviewed" | "review_started") => pending = true,
            Some("reviewed" | "unapproved") => {}
            _ => return Err(malformed()),
        }
    }
    match (pending, reviewers.is_empty()) {
        (true, _) => Ok(Signal::new(
            "reviewRequired",
            Some("GitLab 记录了待完成的评审".into()),
        )),
        (false, false) => Ok(Signal::new("neutral", Some("GitLab 记录了评审活动".into()))),
        (false, true) => Ok(Signal::new("noRecords", None)),
    }
}

fn ci_status(value: &str) -> &'static str {
    match value {
        "success" => "passing",
        "failure" | "error" | "failed" | "timed_out" | "startup_failure" => "failing",
        "expected"
        | "pending"
        | "queued"
        | "requested"
        | "in_progress"
        | "waiting"
        | "action_required"
        | "created"
        | "preparing"
        | "running"
        | "scheduled"
        | "waiting_for_resource"
        | "manual" => "pending",
        "skipped" => "skipped",
        "cancelled" | "canceled" => "cancelled",
        "neutral" | "stale" => "neutral",
        _ => "unavailable",
    }
}

fn rank_ci(status: &str) -> u8 {
    match status {
        "failing" => 9,
        "readFailed" => 8,
        "unavailable" => 7,
        "pending" => 6,
        "cancelled" => 5,
        "passing" => 4,
        "neutral" => 3,
        "skipped" => 2,
        _ => 0,
    }
}

fn github_checks(
    repo: &Repository,
    base: &str,
    sha: &str,
    cancel: &Cancellation,
) -> Result<Signal> {
    const PER_PAGE: usize = 100;
    let mut strongest = Signal::new("noRecords", None);
    let mut received = 0;
    for page in 1..=5 {
        let response = get(
            repo,
            &format!(
                "{base}/commits/{sha}/check-runs?filter=latest&per_page={PER_PAGE}&page={page}"
            ),
            cancel,
        )?;
        let checks = response.body["check_runs"]
            .as_array()
            .ok_or_else(malformed)?;
        received += checks.len() as u64;
        for check in checks {
            if check.get("head_sha").is_some() && commit(&check["head_sha"]) != Some(sha) {
                return Err(malformed());
            }
            let status = match check["status"].as_str() {
                Some("completed") => check["conclusion"]
                    .as_str()
                    .map_or("unavailable", ci_status),
                Some(status) => ci_status(status),
                None => "unavailable",
            };
            let mut signal = Signal::new(status, text(check, "name"));
            signal.at = timestamp(check, "completed_at").or_else(|| timestamp(check, "started_at"));
            let timestamp = |signal: &Signal| {
                signal
                    .at
                    .as_deref()
                    .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok())
            };
            if (rank_ci(signal.status), timestamp(&signal))
                > (rank_ci(strongest.status), timestamp(&strongest))
            {
                strongest = signal;
            }
        }
        // A confirmed failure is useful even when the result has more pages.
        if strongest.status == "failing" || response.body["total_count"].as_u64() == Some(received)
        {
            return Ok(strongest);
        }
        if next_page(&response.headers, page, checks.len(), PER_PAGE)?.is_none() {
            break;
        }
    }
    Err(read_error(
        "limit",
        "GitHub 检查结果未完整读取，请在原站核对",
    ))
}

fn github_commit_status(
    repo: &Repository,
    base: &str,
    sha: &str,
    cancel: &Cancellation,
) -> Result<Signal> {
    let response = get(
        repo,
        &format!("{base}/commits/{sha}/status?per_page=1"),
        cancel,
    )?;
    let body = response.body;
    if body.get("sha").is_some()
        && !commit(&body["sha"]).is_some_and(|reported| reported.eq_ignore_ascii_case(sha))
    {
        return Err(malformed());
    }
    let statuses = body["statuses"].as_array().ok_or_else(malformed)?;
    let status = match (body["total_count"].as_u64(), statuses.is_empty()) {
        (Some(0), true) => "noRecords",
        (Some(1..), false) => body["state"].as_str().map_or("unavailable", ci_status),
        _ => "unavailable",
    };
    let mut signal = Signal::new(status, None);
    signal.at = statuses
        .first()
        .filter(|entry| {
            entry["state"]
                .as_str()
                .is_some_and(|value| ci_status(value) == status)
        })
        .and_then(|entry| timestamp(entry, "updated_at"));
    Ok(signal)
}

fn github_commit_ci(repo: &Repository, base: &str, sha: &str, cancel: &Cancellation) -> Signal {
    let checks = github_checks(repo, base, sha, cancel).unwrap_or_else(Signal::read_failure);
    let status = github_commit_status(repo, base, sha, cancel).unwrap_or_else(Signal::read_failure);
    let checks_rank = rank_ci(checks.status);
    let status_rank = rank_ci(status.status);
    let partly_unavailable = [checks.status, status.status]
        .iter()
        .any(|status| matches!(*status, "unavailable" | "readFailed"));
    let mut signal = if checks_rank >= status_rank {
        checks
    } else {
        status
    };
    if signal.status == "failing" && partly_unavailable {
        signal.message = Some("GitHub 记录了失败，部分检查不可读取".into());
    }
    signal.commit = Some(sha.into());
    signal
}

fn github_current_ci(
    repo: &Repository,
    base: &str,
    value: &Value,
    cancel: &Cancellation,
) -> Signal {
    match head_commit(Platform::Github, value) {
        Some(head) => github_commit_ci(repo, base, head, cancel),
        None => Signal::new("unavailable", Some("GitHub 未提供当前提交".into())),
    }
}

fn github_ci(
    repo: &Repository,
    base: &str,
    path: &str,
    value: &Value,
    cancel: &Cancellation,
) -> (Signal, Vec<Signal>) {
    let mut current = github_current_ci(repo, base, value, cancel);
    if current.status == "readFailed" {
        current.status = "unavailable";
    }
    if !matches!(current.status, "noRecords" | "unavailable") {
        return (current, Vec::new());
    }
    if current.commit.is_none() {
        return (current, Vec::new());
    }
    let (progress, history) = github_history(repo, base, path, value, cancel);
    if matches!(progress.status, "unavailable" | "readFailed") {
        append_history_notice(&mut current, "GitHub 历史 CI 未读完，请在原站核对");
    }
    (current, history)
}

fn github_history(
    repo: &Repository,
    base: &str,
    path: &str,
    value: &Value,
    cancel: &Cancellation,
) -> (Signal, Vec<Signal>) {
    let Some(head) = head_commit(Platform::Github, value) else {
        return (
            Signal::new("unavailable", Some("GitHub 未提供当前提交".into())),
            Vec::new(),
        );
    };

    const COMMIT_LIMIT: u64 = 250;
    const COMMITS_PER_PAGE: u64 = 50;
    const HISTORICAL_LOOKUPS: usize = 8;
    let total = number(value, "commits");
    let mut incomplete = total.is_none_or(|total| total > COMMIT_LIMIT);
    let last_page = total
        .unwrap_or(COMMITS_PER_PAGE)
        .min(COMMIT_LIMIT)
        .div_ceil(COMMITS_PER_PAGE);
    let mut visited = HashSet::new();
    let mut issue = None;
    let mut history = Vec::with_capacity(1);
    'pages: for page in (1..=last_page).rev() {
        if total == Some(1) {
            break;
        }
        let response = match get(
            repo,
            &format!("{path}/commits?per_page={COMMITS_PER_PAGE}&page={page}"),
            cancel,
        ) {
            Ok(response) => response,
            Err(error) => {
                issue = Some(history_issue(Signal::read_failure(error)));
                break;
            }
        };
        let Some(commits) = response.body.as_array() else {
            issue = Some(history_issue(Signal::read_failure(malformed())));
            break;
        };
        if page == last_page && total.is_some_and(|total| total <= COMMIT_LIMIT) {
            incomplete |= !commits
                .iter()
                .any(|item| commit(&item["sha"]).is_some_and(|sha| sha.eq_ignore_ascii_case(head)));
        }
        for item in commits.iter().rev() {
            let Some(sha) = commit(&item["sha"]) else {
                incomplete = true;
                continue;
            };
            if sha.eq_ignore_ascii_case(head) || visited.contains(sha) {
                continue;
            }
            if visited.len() >= HISTORICAL_LOOKUPS {
                incomplete = true;
                break 'pages;
            }
            visited.insert(sha.to_owned());
            let signal = github_commit_ci(repo, base, sha, cancel);
            match signal.status {
                "readFailed" => issue = Some(history_issue(signal)),
                "unavailable" => incomplete = true,
                "noRecords" => {}
                _ => {
                    history.push(signal);
                    break 'pages;
                }
            }
        }
    }
    let signal = history_signal(
        issue,
        incomplete,
        &history,
        "GitHub 历史 CI 读取范围受限，请在原站核对",
        "已显示最近一条可核实的旧提交 CI",
    );
    (signal, history)
}

fn history_issue(mut signal: Signal) -> Signal {
    signal.commit = None;
    append_history_notice(&mut signal, "历史 CI 未读完，请在原站核对");
    signal
}

fn history_signal(
    issue: Option<Signal>,
    incomplete: bool,
    history: &[Signal],
    incomplete_message: &str,
    success_message: &str,
) -> Signal {
    issue.unwrap_or_else(|| {
        if incomplete {
            Signal::new("unavailable", Some(incomplete_message.into()))
        } else if history.is_empty() {
            Signal::new("noRecords", None)
        } else {
            Signal::new("neutral", Some(success_message.into()))
        }
    })
}

fn pipeline(value: &Value) -> Signal {
    let mut signal = Signal::new(
        value["status"].as_str().map_or("unavailable", ci_status),
        number(value, "id").map(|id| format!("GitLab 流水线 #{id}")),
    );
    signal.commit = commit(&value["sha"]).map(str::to_owned);
    signal.at = timestamp(value, "finished_at")
        .or_else(|| timestamp(value, "updated_at"))
        .or_else(|| timestamp(value, "created_at"));
    signal
}

fn gitlab_merged_result(item: &Value, iid: u64) -> bool {
    let ref_prefix = format!("refs/merge-requests/{iid}/");
    matches!(
        item["ref"]
            .as_str()
            .and_then(|reference| reference.strip_prefix(&ref_prefix)),
        Some("merge" | "train")
    )
}

fn gitlab_pipeline_matches(
    repo: &Repository,
    base: &str,
    item: &Value,
    head: &str,
    iid: u64,
    cancel: &Cancellation,
) -> Result<bool> {
    let sha = commit(&item["sha"]).ok_or_else(malformed)?;
    if sha.eq_ignore_ascii_case(head) {
        return Ok(true);
    }
    if !gitlab_merged_result(item, iid) {
        return Ok(false);
    }
    // Successive merged results can share a ref. Inspect the immutable commit's source parent.
    let commit_project = number(item, "project_id");
    let commit_base = commit_project.map_or_else(|| base.to_owned(), |id| format!("projects/{id}"));
    let merged = get(
        repo,
        &format!("{commit_base}/repository/commits/{sha}"),
        cancel,
    )?
    .body;
    let parents = merged["parent_ids"].as_array().ok_or_else(malformed)?;
    if commit(&merged["id"]) != Some(sha) || parents.len() != 2 || commit(&parents[0]).is_none() {
        return Err(malformed());
    }
    Ok(commit(&parents[1])
        .ok_or_else(malformed)?
        .eq_ignore_ascii_case(head))
}

fn gitlab_current_ci(
    repo: &Repository,
    base: &str,
    value: &Value,
    iid: u64,
    cancel: &Cancellation,
) -> Signal {
    let Some(head) = head_commit(Platform::Gitlab, value) else {
        return Signal::new("unavailable", Some("GitLab 未提供当前提交".into()));
    };
    let mut signal = match value.get("head_pipeline") {
        Some(Value::Null) => Signal::new("noRecords", None),
        Some(item) => match gitlab_pipeline_matches(repo, base, item, head, iid, cancel) {
            Ok(true) => pipeline(item),
            Ok(false) => Signal::new(
                "unavailable",
                Some("GitLab 提供的流水线属于旧提交，无法核实当前提交的流水线".into()),
            ),
            Err(error) => Signal::read_failure(error),
        },
        None => Signal::new(
            "unavailable",
            Some("当前流水线不可读取，请在原站核对".into()),
        ),
    };
    if signal.commit.is_none() {
        signal.commit = Some(head.into());
    }
    signal
}

fn gitlab_history(
    repo: &Repository,
    base: &str,
    path: &str,
    value: &Value,
    iid: u64,
    cancel: &Cancellation,
) -> (Signal, Vec<Signal>) {
    let Some(head) = head_commit(Platform::Gitlab, value) else {
        return (
            Signal::new("unavailable", Some("GitLab 未提供当前提交".into())),
            Vec::new(),
        );
    };
    let (_, signal, history) = gitlab_pipeline_scan(repo, base, path, head, iid, false, cancel);
    (signal, history)
}

fn gitlab_pipeline_scan(
    repo: &Repository,
    base: &str,
    path: &str,
    head: &str,
    iid: u64,
    find_current: bool,
    cancel: &Cancellation,
) -> (Option<Signal>, Signal, Vec<Signal>) {
    const PER_PAGE: usize = 50;
    const PAGE_LIMIT: u32 = 5;
    const MERGE_COMMIT_LIMIT: usize = 5;
    const HISTORY_LIMIT: usize = 3;
    let mut history = Vec::with_capacity(HISTORY_LIMIT);
    let mut checked_merges = HashMap::new();
    let mut incomplete = false;
    let mut issue = None;
    'pages: for page in 1..=PAGE_LIMIT {
        let response = match get(
            repo,
            &format!("{path}/pipelines?per_page={PER_PAGE}&page={page}"),
            cancel,
        ) {
            Ok(response) => response,
            Err(error) => {
                issue = Some(history_issue(Signal::read_failure(error)));
                break;
            }
        };
        let Some(pipelines) = response.body.as_array() else {
            issue = Some(history_issue(Signal::read_failure(malformed())));
            break;
        };
        if find_current
            && let Some(current) = pipelines
                .iter()
                .filter(|item| commit(&item["sha"]) == Some(head))
                .max_by_key(|item| number(item, "id"))
        {
            return (
                Some(pipeline(current)),
                Signal::new("noRecords", None),
                Vec::new(),
            );
        }
        // Recent GitLab can group MR pipelines before branch pipelines. Sort each returned page
        // for presentation and advertise the verified range when bounded by the platform.
        let mut ordered: Vec<_> = pipelines.iter().collect();
        ordered.sort_by_key(|item| std::cmp::Reverse(number(item, "id")));
        for item in ordered {
            let Some(sha) = commit(&item["sha"]) else {
                incomplete = true;
                continue;
            };
            if sha.eq_ignore_ascii_case(head)
                || history
                    .iter()
                    .any(|signal: &Signal| signal.commit.as_deref() == Some(sha))
            {
                continue;
            }
            if gitlab_merged_result(item, iid) {
                let key = (number(item, "project_id"), sha.to_owned());
                if !checked_merges.contains_key(&key) && checked_merges.len() == MERGE_COMMIT_LIMIT
                {
                    incomplete = true;
                    continue;
                }
                let older = checked_merges.entry(key).or_insert_with(|| {
                    match gitlab_pipeline_matches(repo, base, item, head, iid, cancel) {
                        Ok(current) => !current,
                        Err(error) => {
                            incomplete = true;
                            let signal = history_issue(Signal::read_failure(error));
                            if issue.is_none() || signal.status == "readFailed" {
                                issue = Some(signal);
                            }
                            false
                        }
                    }
                });
                if !*older {
                    continue;
                }
            }
            let signal = pipeline(item);
            if signal.status == "unavailable" {
                incomplete = true;
                continue;
            }
            if history.len() < HISTORY_LIMIT {
                history.push(signal);
                if history.len() == HISTORY_LIMIT && !find_current {
                    break 'pages;
                }
            }
        }
        match next_page(&response.headers, page, pipelines.len(), PER_PAGE) {
            Ok(None) => break,
            Ok(Some(_)) if page == PAGE_LIMIT => incomplete = true,
            Ok(Some(_)) => {}
            Err(error) => {
                issue = Some(history_issue(Signal::read_failure(error)));
                break;
            }
        }
    }
    let signal = history_signal(
        issue,
        incomplete,
        &history,
        "GitLab 历史 CI 读取范围受限，请在原站核对",
        "已显示可核实的旧提交流水线",
    );
    (None, signal, history)
}

fn gitlab_ci(
    repo: &Repository,
    base: &str,
    path: &str,
    value: &Value,
    iid: u64,
    cancel: &Cancellation,
) -> (Signal, Vec<Signal>) {
    let Some(head) = head_commit(Platform::Gitlab, value) else {
        return (
            Signal::new("unavailable", Some("GitLab 未提供当前提交".into())),
            Vec::new(),
        );
    };
    let platform_head = &value["head_pipeline"];
    let head_matches = gitlab_pipeline_matches(repo, base, platform_head, head, iid, cancel).ok();
    if head_matches == Some(true) {
        return (pipeline(platform_head), Vec::new());
    }
    let (current, progress, mut history) =
        gitlab_pipeline_scan(repo, base, path, head, iid, true, cancel);
    if let Some(current) = current {
        return (current, Vec::new());
    }
    if head_matches == Some(false) {
        let previous = pipeline(platform_head);
        if previous.status != "unavailable" {
            history.retain(|item| item.commit != previous.commit);
            history.insert(0, previous);
            history.truncate(3);
        }
    }
    let mut current = match progress.status {
        "readFailed" | "unavailable" => Signal::new("unavailable", progress.message),
        _ if value.get("head_pipeline").is_some()
            && (platform_head.is_null() || head_matches.is_some()) =>
        {
            Signal::new("noRecords", None)
        }
        _ => Signal::new(
            "unavailable",
            Some("无法核实 GitLab 当前提交的流水线，请在原站核对".into()),
        ),
    };
    current.commit = Some(head.into());
    (current, history)
}

fn append_history_notice(signal: &mut Signal, notice: &str) {
    signal.message = Some(match &signal.message {
        Some(message) => format!("{message}。{notice}"),
        None => notice.into(),
    });
}
