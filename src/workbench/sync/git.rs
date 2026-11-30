use crate::{
    cancel::Cancellation,
    error::Result,
    fs::{self, Root},
    model::{RelPath, Sha256},
};
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

use crate::workbench::{checkout, process, sources};

const FILE: &str = "workbench-lifecycle.json";
pub(super) const LIMIT: usize = 1536 * 1024;
const NETWORK_TIMEOUT: Duration = Duration::from_secs(25);

#[derive(Debug)]
pub(super) struct Target {
    pub repository: checkout::Repository,
    fetch: String,
    push: String,
    pub branch: String,
    object_format: String,
}

fn url(root: &Path, raw: &str) -> Option<(String, String)> {
    if raw.bytes().any(|byte| byte.is_ascii_control()) || raw.starts_with('-') {
        return None;
    }
    let parsed = if let Some((host, path)) = raw
        .strip_prefix("git@")
        .and_then(|value| value.split_once(':'))
    {
        reqwest::Url::parse(&format!("ssh://git@{host}/{path}")).ok()
    } else {
        reqwest::Url::parse(raw).ok()
    };
    if let Some(parsed) = &parsed
        && matches!(parsed.scheme(), "https" | "http" | "ssh")
        && checkout::network_identity(parsed).is_some()
    {
        return Some((raw.to_owned(), checkout::network_identity(parsed)?));
    }
    // Local remotes use their canonical path for transport. Only a digest is stored in the ledger.
    let path = match parsed {
        Some(parsed) if parsed.scheme() == "file" => parsed.to_file_path().ok()?,
        _ => root.join(raw),
    };
    let path = path.canonicalize().ok()?;
    if !path.is_dir() {
        return None;
    }
    Some((
        path.to_str()?.into(),
        format!("local:{}", Sha256::of(path.to_str()?.as_bytes()).as_str()),
    ))
}

pub(super) fn repository(
    root: &Path,
    remote: &str,
    cancel: &Cancellation,
) -> Result<checkout::Repository> {
    let fetch = checkout::git_text(root, &["remote", "get-url", remote], cancel)?;
    let top = checkout::git_text(root, &["rev-parse", "--show-toplevel"], cancel)?;
    let (_, identity) = url(Path::new(&top), &fetch).ok_or_else(|| {
        sources::invalid("Git 远端地址不可用，请使用已配置的 HTTPS、SSH 或本地仓库")
    })?;
    let prefix = checkout::git_text(root, &["rev-parse", "--show-prefix"], cancel)?;
    let subpath = prefix.trim_end_matches('/').to_owned();
    if !subpath.is_empty() {
        RelPath::new(&subpath)?;
    }
    Ok(checkout::Repository { identity, subpath })
}

impl Target {
    pub fn read(root: &Path, remote: &str, branch: &str, cancel: &Cancellation) -> Result<Self> {
        if remote.is_empty()
            || remote.len() > 64
            || remote.starts_with('-')
            || !remote
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(sources::invalid("请填写本工程已配置的 Git 远端名称").at("remote"));
        }
        if branch.starts_with('-')
            || branch.starts_with('@')
            || branch.len() > 160
            || checkout::git_text(root, &["check-ref-format", "--branch", branch], cancel)
                .ok()
                .as_deref()
                != Some(branch)
        {
            return Err(sources::invalid("请填写有效的独立 Git 分支名").at("branch"));
        }
        if checkout::git_text(
            root,
            &["show-ref", "--verify", &format!("refs/heads/{branch}")],
            cancel,
        )
        .is_ok()
        {
            return Err(sources::invalid("该分支已用于本机检出，请选择独立同步分支").at("branch"));
        }
        let fetch = checkout::git_text(root, &["remote", "get-url", remote], cancel)
            .map_err(|_| sources::invalid("本工程未配置该 Git 远端").at("remote"))?;
        let push = checkout::git_text(root, &["remote", "get-url", "--push", remote], cancel)?;
        let top = checkout::git_text(root, &["rev-parse", "--show-toplevel"], cancel)?;
        let top = Path::new(&top);
        let (fetch, identity) = url(top, &fetch)
            .ok_or_else(|| sources::invalid("Git 远端地址不可用于生命周期共享").at("remote"))?;
        let (push, push_identity) = url(top, &push)
            .ok_or_else(|| sources::invalid("Git 推送地址不可用于生命周期共享").at("remote"))?;
        if push_identity != identity {
            return Err(sources::invalid("Git 的读取和推送地址指向不同仓库").at("remote"));
        }
        let prefix = checkout::git_text(root, &["rev-parse", "--show-prefix"], cancel)?;
        let subpath = prefix.trim_end_matches('/').to_owned();
        if !subpath.is_empty() {
            RelPath::new(&subpath)?;
        }
        let object_format =
            checkout::git_text(root, &["rev-parse", "--show-object-format"], cancel)?;
        if !matches!(object_format.as_str(), "sha1" | "sha256") {
            return Err(sources::invalid("该 Git 对象格式不受支持"));
        }
        Ok(Self {
            repository: checkout::Repository { identity, subpath },
            fetch,
            push,
            branch: branch.into(),
            object_format,
        })
    }

    fn reference(&self) -> String {
        format!("refs/heads/{}", self.branch)
    }
}

pub(super) struct Remote<'a> {
    parent: Root,
    directory: PathBuf,
    target: &'a Target,
    cancel: &'a Cancellation,
}

impl Drop for Remote<'_> {
    fn drop(&mut self) {
        if self.parent.revalidate().is_ok() {
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) enum PushResult {
    Shared,
    Changed,
    Denied,
    Unknown,
}

impl<'a> Remote<'a> {
    pub fn new(path: &Path, target: &'a Target, cancel: &'a Cancellation) -> Result<Self> {
        let parent = Root::open(path)?;
        let name = RelPath::new(format!(".yss-lifecycle-{}", fs::unique_id()?))?;
        parent.create_dir(&name)?;
        let scratch = Self {
            directory: parent.path.join(name.as_str()),
            parent,
            target,
            cancel,
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&scratch.directory, std::fs::Permissions::from_mode(0o700))?;
        }
        scratch.run(
            &[
                "init",
                "--bare",
                "--quiet",
                "--template=",
                &format!("--object-format={}", target.object_format),
            ],
            "无法创建 Git 同步临时目录",
        )?;
        Ok(scratch)
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = fs::git::command(&self.directory);
        command
            .args([
                "-c",
                "protocol.allow=never",
                "-c",
                "protocol.file.allow=always",
                "-c",
                "protocol.ssh.allow=always",
                "-c",
                "protocol.https.allow=always",
                "-c",
                "protocol.http.allow=always",
                "-c",
                "fetch.fsckObjects=true",
                "-c",
                "gc.auto=0",
                "-c",
                "maintenance.auto=false",
                "-c",
                "commit.gpgSign=false",
                "-c",
                "user.name=YSS Workbench",
                "-c",
                "user.email=workbench@localhost",
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("LC_ALL", "C")
            .args(args);
        command
    }

    fn run(&self, args: &[&str], message: &str) -> Result<Vec<u8>> {
        process::run_command(self.command(args), self.cancel, NETWORK_TIMEOUT).map_err(|error| {
            if error.code == crate::error::ErrorCode::Cancelled {
                error
            } else {
                sources::invalid(message)
            }
        })
    }

    fn text(&self, args: &[&str], message: &str) -> Result<String> {
        String::from_utf8(self.run(args, message)?)
            .map(|value| value.trim_end_matches(['\r', '\n']).to_owned())
            .map_err(|_| sources::invalid(message))
    }

    pub fn head(&self) -> Result<Option<String>> {
        let reference = self.target.reference();
        let (status, stdout, stderr) = process::capture_command(
            self.command(&[
                "ls-remote",
                "--exit-code",
                "--refs",
                "--",
                &self.target.fetch,
                &reference,
            ]),
            self.cancel,
            NETWORK_TIMEOUT,
        )
        .map_err(|_| sources::invalid("读取共享分支超时或网络不可用，请重试"))?;
        if status.code() == Some(2) && stdout.is_empty() {
            return Ok(None);
        }
        if !status.success() {
            let stderr = String::from_utf8_lossy(&stderr).to_ascii_lowercase();
            let message = if stderr.contains("permission")
                || stderr.contains("authentication")
                || stderr.contains("403")
                || stderr.contains("401")
            {
                "无法读取共享分支，请核对 Git 身份与仓库读权限"
            } else {
                "读取共享分支失败，请检查网络、远端地址和仓库读权限"
            };
            return Err(sources::invalid(message));
        }
        let (expected, _) = std::str::from_utf8(&stdout)
            .ok()
            .and_then(|text| text.trim_end().split_once('\t'))
            .filter(|(oid, name)| {
                matches!(oid.len(), 40 | 64)
                    && oid.bytes().all(|byte| byte.is_ascii_hexdigit())
                    && *name == reference
            })
            .ok_or_else(|| sources::invalid("共享分支返回了无法识别的版本"))?;
        Ok(Some(expected.into()))
    }

    pub fn read(&self) -> Result<Option<(String, Vec<u8>)>> {
        let Some(expected) = self.head()? else {
            return Ok(None);
        };
        let reference = self.target.reference();
        self.run(
            &[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                "--depth=1",
                "--no-recurse-submodules",
                "--",
                &self.target.fetch,
                &format!("+{reference}:refs/heads/incoming"),
            ],
            "无法读取共享版本，请核对网络、仓库读权限和分支状态",
        )?;
        let head = self.text(&["rev-parse", "refs/heads/incoming"], "无法核对共享版本")?;
        if head != expected {
            return Err(super::changed("共享分支在读取期间变化，请重新拉取"));
        }
        let tree = self.text(&["ls-tree", head.as_str()], "无法检查共享分支内容")?;
        let correct = tree
            .split_once('\t')
            .is_some_and(|(entry, name)| entry.starts_with("100644 blob ") && name == FILE);
        if !correct {
            return Err(sources::invalid(
                "该分支含其他内容，请选择独立的工作台同步分支",
            ));
        }
        let blob = format!("{head}:{FILE}");
        let size = self.text(&["cat-file", "-s", &blob], "无法核对共享记录大小")?;
        if !size.parse::<usize>().is_ok_and(|size| size <= LIMIT) {
            return Err(sources::invalid("共享分支记录超出工作台大小限制"));
        }
        Ok(Some((
            head,
            self.run(&["cat-file", "blob", &blob], "无法读取共享记录")?,
        )))
    }

    pub fn prepare(&self, bytes: &[u8], parent: Option<&str>) -> Result<String> {
        if bytes.len() > LIMIT {
            return Err(sources::invalid("共享分支记录超出工作台大小限制"));
        }
        std::fs::write(self.directory.join(FILE), bytes)?;
        let blob = self.text(&["hash-object", "-w", "--", FILE], "无法生成共享记录")?;
        self.run(
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("100644,{blob},{FILE}"),
            ],
            "无法暂存共享记录",
        )?;
        let tree = self.text(&["write-tree"], "无法生成共享版本")?;
        let mut args = vec!["commit-tree", &tree, "-m", "Share YSS Workbench lifecycle"];
        if let Some(parent) = parent {
            args.extend(["-p", parent]);
        }
        self.text(&args, "无法生成共享版本")
    }

    pub fn push(&self, commit: &str, expected: Option<&str>) -> PushResult {
        let reference = self.target.reference();
        let lease = format!(
            "--force-with-lease={reference}:{}",
            expected.unwrap_or_default()
        );
        let refspec = format!("{commit}:{reference}");
        let response = process::capture_command(
            self.command(&[
                "push",
                "--porcelain",
                "--no-verify",
                &lease,
                "--",
                &self.target.push,
                &refspec,
            ]),
            self.cancel,
            NETWORK_TIMEOUT,
        );
        let Ok((status, out, err)) = response else {
            return PushResult::Unknown;
        };
        if status.success() {
            return PushResult::Shared;
        }
        let out = String::from_utf8_lossy(&out).to_ascii_lowercase();
        let err = String::from_utf8_lossy(&err).to_ascii_lowercase();
        if out.contains("stale info")
            || out.contains("non-fast-forward")
            || err.contains("failed to update ref")
        {
            PushResult::Changed
        } else if out.contains("[remote rejected]")
            || err.contains("denied")
            || err.contains("protected branch")
            || err.contains("403")
            || err.contains("401")
            || err.contains("authentication")
        {
            PushResult::Denied
        } else {
            PushResult::Unknown
        }
    }
}
