use crate::{cancel::Cancellation, error::Result, fs::git, model::RelPath};
use serde::{Deserialize, Serialize};
use std::{path::Path, time::Duration};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Repository {
    pub identity: String,
    pub subpath: String,
}

pub(super) fn git_text(root: &Path, args: &[&str], cancel: &Cancellation) -> Result<String> {
    let mut command = git::command(root);
    command.args(args);
    let bytes = super::process::run_command(command, cancel, Duration::from_secs(6))?;
    String::from_utf8(bytes)
        .map(|value| value.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|_| super::sources::invalid("Git 返回了无法读取的文本"))
}

pub(super) fn repository(root: &Path, remote: &str, cancel: &Cancellation) -> Option<Repository> {
    let url = git_text(root, &["remote", "get-url", remote], cancel).ok()?;
    let identity = identity(&url)?;
    let prefix = git_text(root, &["rev-parse", "--show-prefix"], cancel).ok()?;
    let subpath = prefix.trim_end_matches('/');
    if !subpath.is_empty() {
        RelPath::new(subpath).ok()?;
    }
    Some(Repository {
        identity,
        subpath: subpath.to_owned(),
    })
}

pub(super) fn head(root: &Path, cancel: &Cancellation) -> Option<String> {
    git_text(root, &["rev-parse", "--verify", "HEAD"], cancel)
        .ok()
        .filter(|value| {
            matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
}

pub(super) fn identity(raw: &str) -> Option<String> {
    let parsed = if let Some((host, path)) = raw
        .strip_prefix("git@")
        .and_then(|value| value.split_once(':'))
    {
        reqwest::Url::parse(&format!("ssh://git@{host}/{path}")).ok()?
    } else {
        reqwest::Url::parse(raw).ok()?
    };
    network_identity(&parsed)
}

pub(super) fn network_identity(url: &reqwest::Url) -> Option<String> {
    if !matches!(url.scheme(), "http" | "https" | "ssh")
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || (!url.username().is_empty() && !(url.scheme() == "ssh" && url.username() == "git"))
    {
        return None;
    }
    let path = url.path().trim_end_matches('/').trim_end_matches(".git");
    if path.is_empty() {
        return None;
    }
    let port = url
        .port()
        .filter(|port| !(url.scheme() == "ssh" && *port == 22));
    Some(format!(
        "{}{}{path}",
        url.host_str()?,
        port.map(|p| format!(":{p}")).unwrap_or_default()
    ))
}
