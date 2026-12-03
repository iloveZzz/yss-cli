use super::{acp::ADAPTER, model_config::ModelConfig, not_ready};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result},
    fs::{Root, unique_id},
    model::{RelPath, Sha256},
    workbench::{agent::acp::stdio::Acp, agent_protocol::PiModel, jobs::JobContext, process},
};
use std::{
    ffi::{CStr, OsStr, OsString},
    fs::{self, Metadata, OpenOptions},
    io::Write,
    mem::MaybeUninit,
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    process::Command,
    ptr,
    time::Duration,
};

const SIGNATURE: &str = "-R=anchor apple generic and certificate leaf[subject.OU] = \"5Y6N3AJ54S\" and identifier \"xai-grok-pager\"";
const LAUNCHER: &str = "/usr/bin/sandbox-exec";
const LOGIN_COMMAND: &str = r#"GROK_HOME="$HOME/.yss-grok-build" "$HOME/.grok/bin/grok" login"#;

const POLICY: &str = r#"
(version 1)
(deny default)
(import "system.sb")
(deny process-fork process-exec)
(allow process-exec (literal (param "BIN")))
(deny signal process-info*)
(allow signal process-info* (target same-sandbox))
(deny mach-register mach-lookup)
(allow mach-lookup (global-name "com.apple.secinitd" "com.apple.system.opendirectoryd.libinfo" "com.apple.mDNSResponder"))
(deny sysctl-read (sysctl-name-prefix "kern.procargs"))
(deny network*)
(allow network-outbound (remote tcp "*:443"))
(deny network-outbound (remote tcp "localhost:443"))
(allow network-outbound (remote unix-socket (literal "/private/var/run/mDNSResponder")))
(deny file-write*)
(allow file-write-data (literal "/dev/null"))
(allow file-read* file-map-executable
  (subpath "/usr/lib") (subpath "/System/Library") (subpath "/private/var/db/timezone")
  (literal "/private/etc/hosts") (literal "/private/etc/resolv.conf")
  (literal "/private/etc/ssl/openssl.cnf") (literal "/private/etc/ssl/cert.pem")
  (literal (param "BIN")))
(allow file-read* file-write* (subpath (param "SCRATCH")))
(allow file-read* (literal (param "CWD")))
(allow file-read* (literal (param "AUTH")))
(allow file-read* file-write* (subpath (param "SESSIONS")))
(deny file-link)
"#;

pub(super) fn credentials() -> crate::error::YssError {
    not_ready("credentials", "请先在本机终端完成 Grok Build 专用配置登录")
        .context("loginCommand", LOGIN_COMMAND)
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    device: u64,
    inode: u64,
    length: u64,
    modified: i64,
    modified_ns: i64,
    changed: i64,
    changed_ns: i64,
}

impl From<Metadata> for Stamp {
    fn from(value: Metadata) -> Self {
        Self {
            device: value.dev(),
            inode: value.ino(),
            length: value.len(),
            modified: value.mtime(),
            modified_ns: value.mtime_nsec(),
            changed: value.ctime(),
            changed_ns: value.ctime_nsec(),
        }
    }
}

pub(super) struct Installation {
    pub binary: PathBuf,
    pub version: semver::Version,
    profile: PathBuf,
    auth: PathBuf,
    binary_stamp: Stamp,
    auth_stamp: Stamp,
    model_config: ModelConfig,
}

pub(super) struct RunOptions<'a> {
    pub model: &'a PiModel,
    pub select_default: bool,
    pub mode: Option<crate::workbench::agent::ProjectMode>,
    pub context: &'a JobContext,
}

pub(super) struct Scratch(PathBuf);
impl Scratch {
    pub(super) fn new() -> Result<Self> {
        let path = Path::new("/private/tmp").join(format!("yss-grok-{}", unique_id()?));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }

    pub(super) fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn owned(metadata: &Metadata) -> bool {
    metadata.uid() == unsafe { libc::geteuid() } && metadata.mode() & 0o022 == 0
}

fn real_directory(path: &Path) -> Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || !owned(&metadata) || Root::open(path)?.path != path {
        return Err(not_ready(
            "configuration",
            "Grok Build 专用目录无法安全核对",
        ));
    }
    Ok(())
}

fn directory(path: &Path) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    real_directory(path)
}

fn auth_stamp(path: &Path) -> Result<Stamp> {
    let metadata = fs::symlink_metadata(path).map_err(|_| credentials())?;
    if !metadata.is_file()
        || !owned(&metadata)
        || metadata.mode() & 0o077 != 0
        || metadata.nlink() != 1
        || metadata.len() == 0
    {
        return Err(not_ready(
            "configuration",
            "Grok Build 专用登录文件的权限或身份无法核对",
        ));
    }
    Ok(metadata.into())
}

fn verify_signature(path: &Path, cancel: &Cancellation) -> Result<()> {
    let mut command = Command::new("/usr/bin/codesign");
    command
        .env_clear()
        .current_dir("/private/tmp")
        .args(["--verify", "--strict", SIGNATURE])
        .arg(path);
    process::run_command(command, cancel, Duration::from_secs(5)).map_err(|error| {
        if error.code == ErrorCode::Cancelled {
            error
        } else {
            not_ready("executable", "无法验证 Grok Build 可执行文件的 xAI 签名")
        }
    })?;
    Ok(())
}

fn binary_stamp(path: &Path) -> Result<Stamp> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|_| not_ready("missing", "未找到本机官方 Grok Build CLI"))?;
    if !metadata.is_file()
        || !owned(&metadata)
        || metadata.mode() & 0o111 == 0
        || metadata.nlink() != 1
    {
        return Err(not_ready(
            "executable",
            "Grok Build 可执行文件的权限或身份无法核对",
        ));
    }
    Ok(metadata.into())
}

fn overlapping(left: &Path, right: &Path) -> bool {
    left.starts_with(right) || right.starts_with(left)
}

fn host_home() -> Result<PathBuf> {
    let mut account = MaybeUninit::<libc::passwd>::uninit();
    let mut result = ptr::null_mut();
    let mut buffer = vec![0; 64 * 1024];
    let code = unsafe {
        libc::getpwuid_r(
            libc::geteuid(),
            account.as_mut_ptr(),
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        )
    };
    if code == 0 && !result.is_null() {
        let home = unsafe { (*result).pw_dir };
        if !home.is_null() {
            let home = Path::new(OsStr::from_bytes(
                unsafe { CStr::from_ptr(home) }.to_bytes(),
            ));
            if home.is_absolute() {
                return Ok(Root::open(home)?.path);
            }
        }
    }
    Err(not_ready(
        "configuration",
        "无法定位当前 macOS 用户的主目录",
    ))
}

impl Installation {
    pub(super) fn discover(protected: &[PathBuf], cancel: &Cancellation) -> Result<Self> {
        let home = host_home()?;
        let launcher = home.join(".grok/bin/grok");
        let binary = fs::canonicalize(launcher)
            .map_err(|_| not_ready("missing", "未找到本机官方 Grok Build CLI"))?;
        let downloads = home.join(".grok/downloads");
        let version = binary
            .strip_prefix(downloads)
            .ok()
            .and_then(Path::to_str)
            .and_then(|name| name.strip_prefix("grok-"))
            .and_then(|name| name.strip_suffix("-macos-aarch64"))
            .and_then(|version| semver::Version::parse(version).ok())
            .ok_or_else(|| not_ready("executable", "Grok Build 的官方安装位置或架构无法核对"))?;
        let dedicated = home.join(".yss-grok-build");
        let profile = match fs::symlink_metadata(&dedicated) {
            Ok(_) => dedicated,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => home.join(".grok"),
            Err(_) => {
                return Err(not_ready(
                    "configuration",
                    "无法核对 Grok Build 登录配置目录",
                ));
            }
        };
        if protected
            .iter()
            .any(|path| overlapping(path, &binary) || overlapping(path, &profile))
        {
            return Err(not_ready(
                "configuration",
                "Grok Build 安装或认证目录与工程保护范围重叠",
            ));
        }
        let initial = binary_stamp(&binary)?;
        verify_signature(&binary, cancel)?;
        if initial != binary_stamp(&binary)? {
            return Err(not_ready(
                "identityChanged",
                "核对期间 Grok Build 可执行文件已变化",
            ));
        }
        let auth = profile.join("auth.json");
        let auth_stamp = auth_stamp(&auth).map_err(|error| {
            error
                .context("executable", binary.display())
                .context("version", &version)
        })?;
        real_directory(&profile)?;
        let model_config = ModelConfig::read(&profile)?;
        Ok(Self {
            binary,
            version,
            profile,
            auth,
            binary_stamp: initial,
            auth_stamp,
            model_config,
        })
    }

    pub(super) fn identity(&self) -> String {
        Sha256::of(
            format!(
                "grok-acp-{}\n{:?}\n{:?}\n{:?}",
                self.version, self.binary, self.binary_stamp, self.profile
            )
            .as_bytes(),
        )
        .as_str()
        .into()
    }

    pub(super) fn runtime_identity(&self, session_identity: &str) -> String {
        if self.model_config.text.is_empty() {
            return session_identity.into();
        }
        Sha256::of(format!("{session_identity}\n{}", self.model_config.text).as_bytes())
            .as_str()
            .into()
    }

    pub(super) fn is_custom_model(&self, id: &str) -> bool {
        self.model_config.contains(id)
    }

    pub(super) fn configured_default(&self) -> Option<&str> {
        self.model_config.default_model.as_deref()
    }

    pub(super) fn profile(&self) -> &Path {
        &self.profile
    }

    fn check_installation_state(&self) -> Result<()> {
        real_directory(&self.profile)?;
        let home = self.profile.parent().expect("profile is beneath home");
        let launcher = home.join(".grok/bin/grok");
        let dedicated = home.join(".yss-grok-build");
        let selection_changed = self.profile != dedicated
            && !matches!(fs::symlink_metadata(&dedicated), Err(error) if error.kind() == std::io::ErrorKind::NotFound);
        if fs::canonicalize(launcher).ok().as_deref() != Some(&self.binary)
            || selection_changed
            || binary_stamp(&self.binary)? != self.binary_stamp
        {
            return Err(not_ready(
                "identityChanged",
                "Grok Build 的可执行文件或登录配置已变化，请重新核对",
            ));
        }
        Ok(())
    }

    fn revalidate_installation(&self, cancel: &Cancellation) -> Result<()> {
        self.check_installation_state()?;
        verify_signature(&self.binary, cancel)
    }

    fn check_profile_state(&self) -> Result<()> {
        if auth_stamp(&self.auth)? != self.auth_stamp
            || ModelConfig::read(&self.profile)? != self.model_config
        {
            return Err(not_ready(
                "identityChanged",
                "Grok Build 的登录文件或模型配置已变化，请重新核对",
            ));
        }
        Ok(())
    }

    pub(super) fn matches_cached_probe(&self) -> bool {
        self.check_installation_state().is_ok() && self.check_profile_state().is_ok()
    }

    pub(super) fn revalidate(&self, cancel: &Cancellation) -> Result<()> {
        self.revalidate_installation(cancel)?;
        self.check_profile_state()
    }

    pub(super) fn refresh_auth_stamp(&mut self, cancel: &Cancellation) -> Result<()> {
        self.revalidate_installation(cancel)?;
        self.auth_stamp = auth_stamp(&self.auth)?;
        Ok(())
    }

    pub(super) fn start(
        &self,
        scratch: &Scratch,
        cwd: &Path,
        sessions: &Path,
        run: Option<RunOptions<'_>>,
        cancel: &Cancellation,
    ) -> Result<Acp> {
        if !Path::new(LAUNCHER).is_file() {
            return Err(not_ready(
                "sandbox",
                "macOS Seatbelt 不可用，Grok Build 作业已关闭",
            ));
        }
        self.revalidate(cancel)?;
        real_directory(cwd)?;
        real_directory(sessions)?;
        let launch_home = scratch.path().join("home");
        directory(&launch_home)?;
        let grok_home = launch_home.join(".grok");
        directory(&grok_home)?;
        std::os::unix::fs::symlink(sessions, grok_home.join("sessions"))?;
        if !self.model_config.text.is_empty() {
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(grok_home.join("config.toml"))?
                .write_all(self.model_config.text.as_bytes())?;
        }
        let mut command = Command::new(LAUNCHER);
        command
            .env_clear()
            .env("HOME", &launch_home)
            .env("GROK_HOME", &grok_home)
            .env("GROK_AUTH_PATH", &self.auth)
            .env("TMPDIR", scratch.path())
            .env("PATH", "/usr/bin:/bin")
            .env("LANG", "en_US.UTF-8")
            .env("GROK_TELEMETRY_ENABLED", "0")
            .env("GROK_GOAL", "0")
            .env("GROK_WORKFLOWS", "0")
            .env("GROK_LSP_TOOLS", "0")
            .env("GROK_WEB_FETCH", "0")
            .env("GROK_MANAGED_MCPS_ENABLED", "0")
            .env("GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED", "0")
            .env("GROK_OFFICIAL_MARKETPLACE_AUTO_REGISTER", "0")
            .current_dir(scratch.path());
        for kind in ["GROK_CURSOR", "GROK_CLAUDE"] {
            for capability in ["AGENTS", "RULES", "MCPS", "HOOKS", "SKILLS"] {
                command.env(format!("{kind}_{capability}_ENABLED"), "0");
            }
        }
        let mut policy = String::from(POLICY);
        if let Some(port) = run
            .as_ref()
            .and_then(|run| self.model_config.port(&run.model.id))
        {
            policy.push_str(&format!(
                "\n(allow network-outbound (remote tcp \"localhost:{port}\"))"
            ));
        }
        for (name, path) in [
            ("BIN", self.binary.as_path()),
            ("SCRATCH", scratch.path()),
            ("CWD", cwd),
            ("AUTH", self.auth.as_path()),
            ("SESSIONS", sessions),
        ] {
            let mut value = OsString::from(format!("{name}="));
            value.push(path);
            command.arg("-D").arg(value);
            for ancestor in path.ancestors().skip(1) {
                let rule = format!("ANCESTOR_{}", command.get_args().count());
                let mut value = OsString::from(format!("{rule}="));
                value.push(ancestor);
                command.arg("-D").arg(value);
                policy.push_str(&format!(
                    "\n(allow file-read-metadata file-test-existence (literal (param \"{rule}\")))"
                ));
            }
        }
        command.arg("-p").arg(policy).arg(&self.binary).args([
            "--no-auto-update",
            "--no-memory",
            "--no-subagents",
            "--no-plan",
            "--disable-web-search",
            "--permission-mode",
            "dontAsk",
            "--deny",
            "Grep",
            "--deny",
            "Glob",
            "--deny",
            "Bash",
            "--deny",
            "MCPTool",
            "--deny",
            "WebFetch",
            "--deny",
            "WebSearch",
        ]);
        use crate::workbench::agent::ProjectMode;
        match run.as_ref().and_then(|run| run.mode) {
            Some(ProjectMode::Edit) => command.args([
                "--tools",
                "todo_write,read_file,write,search_replace",
                "--allow",
                "Read",
                "--allow",
                "Edit",
            ]),
            Some(_) => command.args([
                "--tools",
                "todo_write,read_file",
                "--allow",
                "Read",
                "--deny",
                "Edit",
            ]),
            None => command.args(["--tools", "todo_write", "--deny", "Read", "--deny", "Edit"]),
        };
        command.args(["agent", "--no-leader"]);
        if let Some(run) = &run
            && !run.select_default
        {
            command.arg("--model").arg(&run.model.id);
        }
        command.arg("stdio");
        Acp::open(command, cancel, run.map(|run| run.context), ADAPTER)
    }
}

pub(super) fn storage(root: &Path, name: &str) -> Result<PathBuf> {
    let relative = RelPath::new(name)?;
    if relative.as_str().contains('/') {
        return Err(not_ready("configuration", "Grok Build 专用目录名无效"));
    }
    let path = Root::open(root)?.path.join(relative.as_str());
    directory(&path)?;
    Ok(path)
}

pub(super) fn session_available(data_dir: &Path, run_id: &str, session_id: &str) -> bool {
    fn verify(data_dir: &Path, run_id: &str, session_id: &str) -> Result<bool> {
        let storage = |id: &str| {
            !id.is_empty()
                && id.len() <= 128
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        };
        if !storage(run_id) || !storage(session_id) {
            return Ok(false);
        }
        let path = Root::open(data_dir)?
            .path
            .join("grok")
            .join(run_id)
            .join("sessions");
        real_directory(&path)?;
        let mut found = false;
        for category in fs::read_dir(&path)?.take(128) {
            let category = category?;
            if !category.file_type()?.is_dir() {
                continue;
            }
            let candidate = category.path().join(session_id);
            if !candidate.is_dir() {
                continue;
            }
            real_directory(&category.path())?;
            real_directory(&candidate)?;
            let transcript = fs::symlink_metadata(candidate.join("chat_history.jsonl"))?;
            if found
                || !transcript.is_file()
                || !owned(&transcript)
                || transcript.nlink() != 1
                || transcript.len() == 0
            {
                return Ok(false);
            }
            found = true;
        }
        Ok(found)
    }
    verify(data_dir, run_id, session_id).unwrap_or(false)
}
