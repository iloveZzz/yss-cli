use super::{
    Runtime, Session, Turn, edit::EditServer, remote_error, tools, unavailable as problem,
};
use crate::{
    cancel::Cancellation,
    codec::{Limits, decode_yaml},
    error::{ErrorCode, Result, YssError},
    fs::{Root, unique_id},
    model::{RelPath, Sha256},
    workbench::{
        agent::{
            AgentHost, ProjectMode,
            acp::{
                deny_permission, initialize_params, matches_reply, request as acp_request,
                stdio::{Acp, Adapter},
            },
        },
        agent_protocol::{PiModel, ThinkingLevel, pi::workspace::Projects},
        jobs::JobContext,
        process,
    },
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs::{self, OpenOptions},
    io::Write,
    net::TcpListener,
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, symlink},
    },
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
    time::{Duration, Instant},
};

const APP: &str = "/Applications/DeepSeek Harness.app";
const BIN: &str = "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness";
const CLI: &str = "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js";
const LAUNCHER: &str = "/usr/bin/sandbox-exec";
const SIGNATURE: &str = r#"-R=anchor apple generic and certificate leaf[subject.OU] = "NAN929V4UM" and identifier "com.deepseek.dsh""#;
const ACCOUNT_PROVIDER: &str = "deepseek-account";
const DELIVERY_DISABLED_PLUGINS: &[&str] = &[
    "tool-plugin-manager",
    "tool-bash",
    "tool-pwsh",
    "tool-jobs",
    "tool-fs",
    "tool-fs-search",
    "agent-instructions",
    "skill-filesystem",
    "tool-skill",
    "tool-web",
    "tool-agent-team",
    "tool-subagent-control",
    "tool-subagent",
    "tool-subagent-fork",
    "tool-workflow",
    "tool-todo",
    "tool-goal",
    "mcp-resources",
];
const POLICY: &str = r#"
(version 1)
(deny default)
(import "system.sb")
(deny file-read* file-write* file-map-executable)
(deny mach-register mach-lookup)
(allow mach-lookup (global-name "com.apple.secinitd" "com.apple.system.opendirectoryd.libinfo" "com.apple.mDNSResponder" "com.apple.SystemConfiguration.DNSConfiguration"))
(deny sysctl-read (sysctl-name-prefix "kern.procargs"))
(deny signal process-info*)
(allow signal process-info* (target same-sandbox))
(deny process-exec)
(allow process-fork)
(allow process-exec (subpath (param "APP")) (literal "/bin/sh" "/bin/cat" "/bin/ls" "/bin/bash"))
(deny network*)
(allow network-outbound (remote tcp "*:443"))
(deny network-outbound (remote tcp "localhost:443"))
(allow network-outbound (remote unix-socket (literal "/private/var/run/mDNSResponder")))
(allow file-read* file-map-executable
  (subpath (param "APP")) (subpath "/usr/lib") (subpath "/System/Library")
  (subpath "/private/var/db/timezone") (literal "/bin/sh" "/bin/cat" "/bin/ls" "/bin/bash")
  (literal "/dev/null" "/dev/random" "/dev/urandom" "/private/etc/hosts" "/private/etc/resolv.conf" "/private/etc/ssl/cert.pem"))
(allow file-read-metadata file-test-existence (literal "/" "/Applications" "/private" "/private/var"))
(allow file-read* (subpath (param "PROJECT")))
(allow file-read* file-write* (subpath (param "STATE")))
(allow file-write-data (literal "/dev/null"))
(deny file-link)
(allow file-link file-map-executable (subpath (param "STATE")))
"#;

pub(super) struct Installation {
    pub identity: String,
    credentials: Value,
    version: String,
    profile: PathBuf,
    loopback: Option<u16>,
}

fn sandbox_failure() -> YssError {
    problem("sandbox", "无法核对 DeepSeek Harness 的本机隔离")
}

impl Installation {
    pub(super) fn version(&self) -> &str {
        &self.version
    }

    pub(super) fn discover(data_dir: &Path, cancel: &Cancellation) -> Result<Self> {
        if !Path::new(BIN).is_file() || !Path::new(APP).is_dir() {
            return Err(problem(
                "missing",
                "请先安装官方 DeepSeek Harness 到「应用程序」",
            ));
        }
        if fs::canonicalize(APP).ok().as_deref() != Some(Path::new(APP))
            || !Path::new(LAUNCHER).is_file()
        {
            return Err(sandbox_failure());
        }
        let source_pin = std::env::var("YSS_DSH_ACP_SOURCE_CDHASH").ok();
        let requirement = if let Some(pin) = &source_pin {
            if pin.len() != 40 || !pin.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(problem("version", "本机 DSH 源码构建的签名摘要无效"));
            }
            format!("-R=cdhash H\"{pin}\"")
        } else {
            SIGNATURE.into()
        };
        let mut signature = Command::new("/usr/bin/codesign");
        signature.args(["--verify", "--deep", "--strict", &requirement, APP]);
        let (status, _, _) = process::capture_command(signature, cancel, Duration::from_secs(8))
            .map_err(|_| sandbox_failure())?;
        if !status.success() {
            return Err(problem(
                "version",
                "DeepSeek Harness 的应用签名与当前运行配置不匹配",
            ));
        }
        let home = directories::UserDirs::new().ok_or_else(sandbox_failure)?;
        let default_profile = home.home_dir().join(".dsh");
        let path = if let Some(profile) = std::env::var_os("DSH_HOME") {
            Root::open(Path::new(&profile))?.path
        } else {
            default_profile.clone()
        };
        let loopback = std::env::var("YSS_DSH_ACP_LOOPBACK_PORT")
            .ok()
            .map(|value| {
                value
                    .parse::<u16>()
                    .ok()
                    .filter(|port| *port >= 1024)
                    .filter(|_| source_pin.is_some() && path != default_profile)
                    .ok_or_else(|| {
                        problem(
                            "sandbox",
                            "回环测试要求固定签名的 DSH 源码构建和独立 Profile",
                        )
                    })
            })
            .transpose()?;
        if source_pin.is_some() && path == default_profile {
            return Err(problem("sandbox", "DSH 源码构建须使用独立 Profile"));
        }
        let credentials = if loopback.is_some() {
            fixture_credentials()
        } else {
            Self::credentials(&path)?
        };
        let mut bundle_version = Command::new("/usr/libexec/PlistBuddy");
        bundle_version.args([
            "-c",
            "Print CFBundleShortVersionString",
            "/Applications/DeepSeek Harness.app/Contents/Info.plist",
        ]);
        let (status, stdout, _) =
            process::capture_command(bundle_version, cancel, Duration::from_secs(3))
                .map_err(|_| problem("version", "无法核对 DeepSeek Harness 版本"))?;
        let version = String::from_utf8_lossy(&stdout).trim().to_owned();
        if !status.success() || semver::Version::parse(&version).is_err() {
            return Err(problem("version", "无法核对 DeepSeek Harness 版本"));
        }
        let runtime_basis = if source_pin.is_none() && path == default_profile && loopback.is_none()
        {
            json!([version, credentials, data_dir])
        } else {
            json!([version, credentials, data_dir, path, source_pin, loopback])
        };
        let identity = Sha256::of(runtime_basis.to_string().as_bytes())
            .as_str()
            .to_owned();
        Ok(Self {
            identity,
            credentials,
            version,
            profile: path,
            loopback,
        })
    }
    fn credentials(path: &Path) -> Result<Value> {
        let key = RelPath::new(".credentials.yaml")?;
        let credential = Root::open(path)
            .and_then(|root| root.read_private_checked(&key, 64 * 1024))
            .and_then(|file| decode_yaml(&file.bytes, Limits::yaml()))
            .unwrap_or_default();
        let mut records = serde_json::Map::new();
        let mut refs = serde_json::Map::new();
        for name in [
            "deepseek-account-platform/device",
            "deepseek-account-platform/default",
        ] {
            if credential["records"][name].is_object() {
                records.insert(name.into(), credential["records"][name].clone());
            }
        }
        if let Some(key) = credential["refs"]["DEEPSEEK_API_KEY"]
            .as_str()
            .filter(|key| !key.trim().is_empty())
        {
            refs.insert("DEEPSEEK_API_KEY".into(), json!(key));
        }
        if !records.contains_key("deepseek-account-platform/default") && refs.is_empty() {
            return Err(problem(
                "credentials",
                "请先在本机 DeepSeek Harness 中登录或配置 DeepSeek API 密钥",
            ));
        }
        Ok(json!({"version":1,"records":records,"refs":refs}))
    }

    fn verify_credentials(&self) -> Result<()> {
        if self.loopback.is_none() && Self::credentials(&self.profile)? != self.credentials {
            return Err(problem(
                "runtimeChanged",
                "DeepSeek Harness 登录配置已变化，请重新核对",
            ));
        }
        Ok(())
    }
}

fn fixture_credentials() -> Value {
    json!({"version":1,"records":{},"refs":{"DEEPSEEK_API_KEY":"yss-isolated-acp-fixture"}})
}

pub(super) fn session_home(data_dir: &Path, name: &str) -> Result<PathBuf> {
    if name.len() != 32 || !name.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(sandbox_failure());
    }
    let root = fs::canonicalize(data_dir).map_err(|_| sandbox_failure())?;
    Ok(root.join("dsh-agent").join(name))
}

fn require_owned_dir(path: &Path, private: bool) -> Result<()> {
    let metadata = fs::symlink_metadata(path).map_err(|_| sandbox_failure())?;
    if !metadata.is_dir()
        || (private && metadata.mode() & 0o077 != 0)
        || metadata.uid() != unsafe { libc::geteuid() }
    {
        return Err(sandbox_failure());
    }
    Ok(())
}

fn private_dir(path: &Path, require_private: bool) -> Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(sandbox_failure()),
    }
    require_owned_dir(path, require_private)
}

struct RunHome(PathBuf);

impl RunHome {
    fn create() -> Result<Self> {
        // DSH's bundled plugins fail to resolve under Seatbelt when its
        // transient profile lives under the user's home directory.
        let mut buffer = [0u8; libc::PATH_MAX as usize];
        let length = unsafe {
            libc::confstr(
                libc::_CS_DARWIN_USER_TEMP_DIR,
                buffer.as_mut_ptr().cast(),
                buffer.len(),
            )
        };
        if length <= 1 || length > buffer.len() {
            return Err(sandbox_failure());
        }
        let directory = OsStr::from_bytes(&buffer[..length - 1]);
        let root = fs::canonicalize(directory).map_err(|_| sandbox_failure())?;
        require_owned_dir(&root, true)?;
        let home = root.join(format!("yss-dsh-{}", unique_id()?));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&home)
            .map_err(|_| sandbox_failure())?;
        Ok(Self(home))
    }
}

impl Drop for RunHome {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(super) fn has_session(data_dir: &Path, run_id: &str, session_id: &str) -> bool {
    if !valid_session_id(session_id) {
        return false;
    }
    session_home(data_dir, run_id).is_ok_and(|home| {
        let sessions = home.join("sessions");
        if !home
            .parent()
            .is_some_and(|parent| require_owned_dir(parent, true).is_ok())
            || require_owned_dir(&home, true).is_err()
            || require_owned_dir(&sessions, false).is_err()
        {
            return false;
        }
        fs::read_dir(sessions).is_ok_and(|mut projects| {
            projects.any(|entry| {
                entry.is_ok_and(|entry| {
                    entry.file_type().is_ok_and(|kind| kind.is_dir())
                        && require_owned_dir(&entry.path().join(session_id), false).is_ok()
                })
            })
        })
    })
}

pub(super) fn delete_session(data_dir: &Path, run_id: &str) -> Result<()> {
    let home = session_home(data_dir, run_id)?;
    let parent = home.parent().ok_or_else(sandbox_failure)?;
    if !parent.try_exists().map_err(|_| sandbox_failure())? {
        return Ok(());
    }
    require_owned_dir(parent, true)?;
    match fs::symlink_metadata(&home) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Ok(_) => {
            require_owned_dir(&home, true)?;
            fs::remove_dir_all(&home)
                .map_err(|_| problem("sessionCleanup", "无法清理 DeepSeek Harness 的本机会话记录"))
        }
        Err(_) => Err(sandbox_failure()),
    }
}

#[allow(clippy::too_many_arguments)]
fn launch(
    install: &Installation,
    home: &Path,
    project: &Path,
    sessions: Option<&Path>,
    excluded: &[PathBuf],
    edit_port: Option<u16>,
    cancel: &Cancellation,
    context: Option<&JobContext>,
    delivery: bool,
) -> Result<Acp> {
    let project = fs::canonicalize(project).map_err(|_| sandbox_failure())?;
    if context.is_some()
        && (project.starts_with(home)
            || home.starts_with(&project)
            || sessions.is_some_and(|path| project.starts_with(path) || path.starts_with(&project)))
    {
        return Err(sandbox_failure());
    }
    let auth_path = home.join(".credentials.yaml");
    let mut auth = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&auth_path)
        .map_err(|_| sandbox_failure())?;
    auth.write_all(install.credentials.to_string().as_bytes())
        .map_err(|_| sandbox_failure())?;
    drop(auth);

    // The sandbox always forbids native project writes. Editable turns get
    // the Workbench MCP tools instead, while native read and search stay available.
    let profile = home.join("profiles/acp");
    fs::create_dir_all(&profile).map_err(|_| sandbox_failure())?;
    let tools = if delivery {
        DELIVERY_DISABLED_PLUGINS
            .iter()
            .map(|id| format!("- id: {id}\n  disabled: true\n"))
            .collect::<String>()
    } else {
        "- id: tool-bash\n  disabled: true\n- id: tool-fs\n  config:\n    edit: false\n    write: false\n    applyPatch: false\n".into()
    };
    fs::write(profile.join("cordis.patch.yml"), tools).map_err(|_| sandbox_failure())?;

    let mut policy = POLICY.to_owned();
    if delivery {
        policy.push_str("\n(deny process-exec (subpath \"/bin\") (subpath \"/usr/bin\") (subpath \"/usr/sbin\"))");
    }
    let mut command = Command::new(LAUNCHER);
    command
        .arg("-D")
        .arg(format!("APP={APP}"))
        .arg("-D")
        .arg(format!("PROJECT={}", project.display()))
        .arg("-D")
        .arg(format!("STATE={}", home.display()));
    if let Some(port) = edit_port {
        command.arg("-D").arg(format!("EDIT_MCP=localhost:{port}"));
        policy.push_str("\n(allow network-outbound (remote tcp (param \"EDIT_MCP\")))");
    }
    if let Some(port) = install.loopback {
        command
            .arg("-D")
            .arg(format!("MODEL_FIXTURE=localhost:{port}"));
        policy.push_str("\n(deny network-outbound)\n(allow network-outbound (remote tcp (param \"MODEL_FIXTURE\")))");
        if edit_port.is_some() {
            policy.push_str("\n(allow network-outbound (remote tcp (param \"EDIT_MCP\")))");
        }
    }
    if let Some(sessions) = sessions {
        symlink(sessions, home.join("sessions")).map_err(|_| sandbox_failure())?;
        command
            .arg("-D")
            .arg(format!("SESSIONS={}", sessions.display()));
        policy
            .push_str("\n(allow file-read* file-write* file-link (subpath (param \"SESSIONS\")))");
    }
    let ancestors = home
        .ancestors()
        .skip(1)
        .chain(project.ancestors().skip(1))
        .chain(
            sessions
                .into_iter()
                .flat_map(|path| path.ancestors().skip(1)),
        )
        .collect::<std::collections::BTreeSet<_>>();
    for (i, path) in ancestors.into_iter().enumerate() {
        let parameter = format!("PARENT_{i}");
        command
            .arg("-D")
            .arg(format!("{parameter}={}", path.display()));
        policy.push_str(&format!(
            "\n(allow file-read-metadata file-test-existence (literal (param \"{parameter}\")))"
        ));
    }
    for (i, path) in excluded.iter().enumerate() {
        let parameter = format!("OUTSIDE_{i}");
        command
            .arg("-D")
            .arg(format!("{parameter}={}", path.display()));
        policy.push_str(&format!(
            "\n(deny file-read* file-write* file-map-executable (subpath (param \"{parameter}\")))"
        ));
    }
    command
        .arg("-p")
        .arg(policy)
        .args([BIN, "--expose-internals", CLI, "--profile", "acp"])
        .current_dir(&project)
        .env_clear()
        .env("ELECTRON_RUN_AS_NODE", "1")
        .env("HOME", home)
        .env("DSH_HOME", home)
        .env("DSH_PERMISSION_MODE", "read-only")
        .env("TMPDIR", home)
        .env("PATH", "/usr/bin:/bin")
        .env("SHELL", "/bin/sh")
        .env("LANG", "en_US.UTF-8");
    if let Some(port) = install.loopback {
        command.env("DEEPSEEK_BASE_URL", format!("http://127.0.0.1:{port}/v1"));
    }
    let adapter = Adapter {
        name: "DeepSeek Harness",
        protocol_error: |message| problem("protocol", message),
        spawn_error: sandbox_failure,
        reply: |frame| {
            frame
                .get("result")
                .cloned()
                .ok_or_else(|| remote_error(&frame["error"]))
        },
        callback: deny_permission,
    };
    let mut acp = Acp::open(command, cancel, context, adapter).map_err(|error| {
        if matches!(
            error.code,
            ErrorCode::Cancelled
                | ErrorCode::Conflict
                | ErrorCode::RecoveryRequired
                | ErrorCode::Locked
        ) {
            error
        } else {
            sandbox_failure()
        }
    })?;
    let initialize = acp.request("initialize", initialize_params(false), cancel)?;
    if initialize["protocolVersion"] != 1
        || initialize["agentInfo"]["name"] != "deepseek-harness-acp"
        || !initialize["agentCapabilities"]["sessionCapabilities"]["resume"].is_object()
        || !initialize["agentCapabilities"]["sessionCapabilities"]["close"].is_object()
    {
        return Err(problem(
            "protocol",
            "DeepSeek Harness 未声明所需的 ACP 会话能力",
        ));
    }
    Ok(acp)
}

fn config<'a>(session: &'a Value, id: &str) -> Option<&'a Value> {
    session["configOptions"]
        .as_array()?
        .iter()
        .find(|item| item["id"] == id && item["type"] == "select")
}

fn model(id: &str) -> Option<PiModel> {
    let [provider, model] = serde_json::from_str::<[String; 2]>(id).ok()?;
    if !matches!(provider.as_str(), "deepseek-official" | ACCOUNT_PROVIDER) {
        return None;
    }
    PiModel::new(&provider, &model)
}

fn model_options(config: &Value) -> impl Iterator<Item = &Value> {
    config["options"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|option| {
            option["options"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or(std::slice::from_ref(option))
        })
}

fn wait_for_account_models(
    acp: &mut Acp,
    session_id: &str,
    session: &mut Value,
    selected: Option<&PiModel>,
    install: &Installation,
    cancel: &Cancellation,
) -> Result<()> {
    if selected.is_some_and(|expected| expected.provider != ACCOUNT_PROVIDER)
        || !install.credentials["records"]["deepseek-account-platform/default"].is_object()
    {
        return Ok(());
    }
    let ready = |session: &Value| {
        config(session, "model")
            .into_iter()
            .flat_map(model_options)
            .filter_map(|option| option["value"].as_str().and_then(model))
            .any(|candidate| {
                candidate.provider == ACCOUNT_PROVIDER
                    && selected.is_none_or(|expected| *expected == candidate)
            })
    };

    // The account catalog arrives asynchronously after session/new or session/resume.
    // Use only config updates for this session, before sending any prompt.
    let deadline = Instant::now() + Duration::from_secs(5);
    let interval = Duration::from_millis(250);
    let mut recheck_at = Instant::now() + interval;
    while !ready(session) {
        if let Some(mut frame) = acp.receive(cancel, recheck_at.min(deadline))? {
            if frame["method"] == "session/update"
                && frame["params"]["sessionId"] == session_id
                && frame["params"]["update"]["sessionUpdate"] == "config_option_update"
                && frame["params"]["update"]["configOptions"].is_array()
            {
                session["configOptions"] = frame["params"]["update"]["configOptions"].take();
            }
            acp.block_agent_request(
                &frame,
                cancel,
                deadline.saturating_duration_since(Instant::now()),
            )?;
            continue;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let Some(current) =
            config(session, "model").and_then(|model| model["currentValue"].as_str())
        else {
            break;
        };
        // DSH may populate the catalog without a notification. Reapply the current
        // value to obtain the complete options from the same session.
        let mut refreshed = acp.request_with_timeout(
            "session/set_config_option",
            json!({"sessionId":session_id,"configId":"model","value":current}),
            cancel,
            remaining,
        )?;
        session["configOptions"] = refreshed["configOptions"].take();
        recheck_at = Instant::now() + interval;
    }
    Ok(())
}

fn choose_model(
    session: &Value,
    selected: Option<&PiModel>,
) -> Result<(String, PiModel, Vec<Value>)> {
    let config = config(session, "model")
        .ok_or_else(|| problem("catalog", "DeepSeek Harness 未返回模型目录"))?;
    let mut list = Vec::new();
    let mut choice = None;
    for option in model_options(config) {
        let Some(id) = option["value"].as_str() else {
            continue;
        };
        let Some(candidate) = model(id) else { continue };
        if selected.map_or(config["currentValue"] == id, |selected| {
            selected == &candidate
        }) {
            choice = Some((id.to_owned(), candidate.clone()));
        }
        list.push(
            json!({"provider":candidate.provider,"id":candidate.id,"displayName":option["name"]}),
        );
    }
    let (id, selected) =
        choice.ok_or_else(|| problem("modelUnavailable", "所选 DeepSeek Harness 模型未就绪"))?;
    Ok((id, selected, list))
}

fn levels(session: &Value) -> (Vec<ThinkingLevel>, Option<ThinkingLevel>) {
    let Some(config) = config(session, "reasoning_effort") else {
        return (Vec::new(), None);
    };
    let levels = config["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|value| serde_json::from_value(value["value"].clone()).ok())
        .collect();
    (
        levels,
        serde_json::from_value(config["currentValue"].clone()).ok(),
    )
}

fn valid_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn get_id(response: &Value) -> Result<&str> {
    response["sessionId"]
        .as_str()
        .filter(|id| valid_session_id(id))
        .ok_or_else(|| problem("protocol", "DeepSeek Harness 会话标识无法核对"))
}

struct Probe {
    data_dir: PathBuf,
    at: Instant,
    session: Value,
    version: String,
    identity: String,
}

static PROBE: Mutex<Option<Probe>> = Mutex::new(None);

pub(super) fn probe(
    data_dir: &Path,
    cancel: &Cancellation,
    selected: Option<&PiModel>,
    refresh: bool,
) -> Result<Value> {
    let mut saved = PROBE.lock().map_err(|_| sandbox_failure())?;
    if refresh
        || saved.as_ref().is_none_or(|probe| {
            probe.data_dir != data_dir || probe.at.elapsed() > Duration::from_secs(20)
        })
    {
        let install = Installation::discover(data_dir, cancel)?;
        let home = RunHome::create()?;
        let mut acp = launch(
            &install,
            &home.0,
            &home.0,
            None,
            &[],
            None,
            cancel,
            None,
            false,
        )?;
        let mut session =
            acp.request("session/new", json!({"cwd":home.0,"mcpServers":[]}), cancel)?;
        let id = get_id(&session)?.to_owned();
        wait_for_account_models(&mut acp, &id, &mut session, selected, &install, cancel)?;
        acp.request("session/close", json!({"sessionId":id}), cancel)?;
        acp.stop()?;
        *saved = Some(Probe {
            data_dir: data_dir.to_owned(),
            at: Instant::now(),
            session,
            version: install.version,
            identity: install.identity,
        });
    }
    let probe = saved.as_ref().ok_or_else(sandbox_failure)?;
    let (_, model, models) = choose_model(&probe.session, selected)?;
    let (levels, level) = levels(&probe.session);
    Ok(
        json!({"host":"dsh","available":true,"identity":probe.identity,"version":probe.version,
        "model":model,"models":models,"thinkingLevels":levels,"thinkingLevel":level,
        "message":"DeepSeek Harness ACP、本机隔离和模型配置已核对"}),
    )
}

struct WarmDsh {
    acp: Acp,
    _home: RunHome,
    listener: Option<TcpListener>,
    key: Sha256,
    session_id: String,
}

pub(super) fn run(
    runtime: Runtime,
    turn: Turn<'_>,
    persist: impl FnOnce(Session, Value) -> Result<()>,
    before_prompt: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let stored = session_home(turn.data_dir, turn.run_id)?;
    let sessions = stored.join("sessions");
    private_dir(stored.parent().ok_or_else(sandbox_failure)?, true)?;
    private_dir(&stored, true)?;
    private_dir(&sessions, false)?;
    // Clean up the credential file left by older builds before reusing the
    // session store. Only session logs are visible to a fresh ACP profile.
    let legacy_credentials = stored.join(".credentials.yaml");
    match fs::remove_file(legacy_credentials) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(sandbox_failure()),
    }
    let cancel = &turn.context.cancel;
    let root = Root::open(turn.project)?;
    let workspace_bounds: Vec<_> = turn
        .files
        .iter()
        .flat_map(|(workspaces, _, _)| workspaces.iter())
        .map(|workspace| {
            (
                &workspace.original_root,
                &workspace.original_identity,
                &workspace.worktree_identity,
                &workspace.project_prefixes,
                &workspace.head,
                &workspace.branch,
                workspace.direct.as_ref().map(|direct| {
                    (
                        &direct.project_identities,
                        &direct.excluded_prefixes,
                        &direct.bot_directories,
                    )
                }),
            )
        })
        .collect();
    let read_only = turn
        .files
        .is_none_or(|(_, _, mode)| mode == ProjectMode::Read);
    let key = super::super::agent_scope::digest(&(
        &runtime.installation.identity,
        &root.path,
        &root.identity,
        turn.scope_identity,
        turn.excluded,
        workspace_bounds,
        turn.files.map(|(_, project, mode)| (project, mode)),
    ))?;
    let cache = turn
        .delivery
        .is_none()
        .then(|| turn.context.warm_sessions.upgrade())
        .flatten();
    let candidate = cache
        .as_ref()
        .and_then(|cache| cache.take::<WarmDsh>(AgentHost::Dsh, turn.run_id))
        .and_then(|mut warm| {
            (warm.key == key
                && turn
                    .resume
                    .is_some_and(|session| session.id == warm.session_id)
                && warm.acp.alive())
            .then_some(warm)
        });
    let mut warm = match candidate {
        Some(mut warm) => {
            warm.acp.attach_to_round(turn.context)?;
            turn.context.trace("dshProcessReused");
            warm
        }
        None => {
            let home = RunHome::create()?;
            let listener = turn.files.map(|_| EditServer::listener()).transpose()?;
            let port = listener
                .as_ref()
                .map(|listener| listener.local_addr().map(|addr| addr.port()))
                .transpose()?;
            let acp = launch(
                &runtime.installation,
                &home.0,
                turn.project,
                Some(&sessions),
                turn.excluded,
                port,
                cancel,
                Some(turn.context),
                turn.delivery.is_some(),
            )?;
            turn.context.trace("dshProcessStarted");
            WarmDsh {
                acp,
                _home: home,
                listener,
                key,
                session_id: String::new(),
            }
        }
    };
    let files = turn
        .files
        .zip(warm.listener.as_ref())
        .map(|((workspaces, project, mode), listener)| {
            let build = if turn.delivery.is_some() {
                Projects::delivery
            } else {
                Projects::new
            };
            let projects = build(
                workspaces,
                project,
                turn.data_dir,
                &runtime.installation.profile,
                mode,
                turn.excluded,
            )?;
            EditServer::start(
                listener,
                projects,
                mode,
                &runtime.installation.profile,
                turn.excluded,
                turn.context,
                turn.delivery,
            )
        })
        .transpose()?;
    turn.context
        .set_pi_phase(crate::workbench::jobs::PiPhase::CheckRuntime)?;
    let acp = &mut warm.acp;
    let result = (|| {
        let servers: Vec<_> = files.iter().map(EditServer::descriptor).collect();
        let mut session = if let Some(prior) = turn.resume {
            if prior.identity != runtime.installation.identity
                || prior.scope_identity != turn.scope_identity
            {
                return Err(problem(
                    "resumeIdentityChanged",
                    "DeepSeek Harness 原会话的登录或工程授权已变化",
                ));
            }
            acp.request(
                "session/resume",
                json!({"sessionId":prior.id,"cwd":turn.project,"mcpServers":servers}),
                cancel,
            )?
        } else {
            acp.request(
                "session/new",
                json!({"cwd":turn.project,"mcpServers":servers}),
                cancel,
            )?
        };
        let id = if let Some(prior) = turn.resume {
            prior.id.clone()
        } else {
            get_id(&session)?.to_owned()
        };
        wait_for_account_models(
            acp,
            &id,
            &mut session,
            Some(&runtime.model),
            &runtime.installation,
            cancel,
        )?;
        let (model_id, actual, _) = choose_model(&session, Some(&runtime.model))?;
        if config(&session, "model").is_none_or(|config| config["currentValue"] != model_id) {
            session = acp.request(
                "session/set_config_option",
                json!({"sessionId":id,"configId":"model","value":model_id}),
                cancel,
            )?;
            if config(&session, "model").is_none_or(|config| config["currentValue"] != model_id) {
                return Err(problem(
                    "modelUnavailable",
                    "DeepSeek Harness 未确认选择的模型",
                ));
            }
        }
        if let Some(level) = turn.effort {
            if !levels(&session).0.contains(&level) {
                return Err(problem(
                    "modelUnavailable",
                    "DeepSeek Harness 不支持所选推理档位",
                ));
            }
            session = acp.request(
                "session/set_config_option",
                json!({"sessionId":id,"configId":"reasoning_effort","value":level}),
                cancel,
            )?;
            if levels(&session).1 != Some(level) {
                return Err(problem(
                    "modelUnavailable",
                    "DeepSeek Harness 未确认所选推理档位",
                ));
            }
        }
        persist(
            Session {
                id: id.clone(),
                identity: runtime.installation.identity.clone(),
                scope_identity: turn.scope_identity.into(),
            },
            json!({"host":"dsh","provider":actual.provider,"model":actual.id,"version":runtime.installation.version,
                "thinkingLevel":levels(&session).1,"readOnly":read_only}),
        )?;
        turn.context.mark_running()?;
        runtime.installation.verify_credentials()?;
        before_prompt()?;
        turn.context.trace("dshReady");
        if let Some(server) = &files {
            server.arm();
        }
        let terminal = prompt(acp, &id, &turn)?;
        Ok((terminal, id))
    })();
    // Close the per-round broker before leaving the connection idle. The next
    // session/resume gets a fresh MCP authorization and a freshly checked scope.
    drop(files);
    let replied =
        matches!(&result, Ok((terminal, _)) if !matches!(terminal, PromptEnd::StoppedLocally));
    if replied {
        turn.context.mark_agent_settled()?;
    }
    match result {
        Ok((terminal @ (PromptEnd::Completed | PromptEnd::Cancelled), id))
            if cache.is_some()
                && acp
                    .request_with_timeout(
                        "session/close",
                        json!({"sessionId":id}),
                        &Cancellation::new(),
                        Duration::from_secs(2),
                    )
                    .is_ok()
                && acp.alive() =>
        {
            acp.park()?;
            warm.session_id = id;
            if let Some(cache) = cache {
                cache.keep(AgentHost::Dsh, turn.run_id, warm);
            }
            terminal.result()
        }
        result => {
            acp.stop()?;
            let (terminal, _) = result?;
            if !replied {
                turn.context.mark_agent_settled()?;
            }
            terminal.result()
        }
    }
}

enum PromptEnd {
    Completed,
    Cancelled,
    StoppedLocally,
    ModelLimit,
    Refused,
    Failed(YssError),
}

impl PromptEnd {
    fn result(self) -> Result<()> {
        match self {
            Self::Completed => Ok(()),
            Self::Failed(error) => Err(error),
            Self::Cancelled => Err(YssError::new(
                ErrorCode::Cancelled,
                "DeepSeek Harness 已确认停止",
            )),
            Self::StoppedLocally => Err(YssError::new(
                ErrorCode::Cancelled,
                "DeepSeek Harness 已停止",
            )),
            Self::ModelLimit => Err(problem(
                "responseLimit",
                "DeepSeek Harness 已达到模型请求或回复长度限制",
            )),
            Self::Refused => Err(problem(
                "responseRefused",
                "DeepSeek Harness 拒绝继续本轮任务",
            )),
        }
    }
}

fn prompt(acp: &mut Acp, id: &str, turn: &Turn<'_>) -> Result<PromptEnd> {
    let ctx = turn.context;
    let request = acp.id();
    ctx.mark_agent_dispatching()?;
    if let Err(error) = acp.send(
        acp_request(
            request,
            "session/prompt",
            json!({"sessionId":id,"prompt":[{"type":"text","text":turn.prompt}]}),
        ),
        &ctx.cancel,
    ) {
        if error.code == ErrorCode::Cancelled {
            return Ok(PromptEnd::StoppedLocally);
        }
        return Err(error);
    }
    ctx.trace("promptSent");
    let control = Cancellation::new();
    let mut stop = None;
    let deadline = Instant::now() + Duration::from_secs(30 * 60);
    let mut confirmed = false;
    let mut message = 0;
    let mut tools = HashMap::new();
    let mut check_delivery = Instant::now() + Duration::from_secs(2);
    loop {
        let now = Instant::now();
        if now >= check_delivery
            && stop.is_none()
            && !ctx.cancel.is_cancelled()
            && let Some(access) = turn.delivery
        {
            if let Err(error) = (access.verify)() {
                ctx.emit("deliveryAccessRevoked", json!({"message":error.message}))?;
                ctx.cancel.cancel();
            }
            check_delivery = Instant::now() + Duration::from_secs(2);
        }
        // Repository checks can take longer than the receive interval.
        let now = Instant::now();
        if ctx.cancel.is_cancelled() && stop.is_none() {
            if acp
                .send_with_timeout(
                    json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":id}}),
                    &control,
                    Duration::from_millis(250),
                )
                .is_err()
            {
                return Ok(PromptEnd::StoppedLocally);
            }
            stop = Some(now + Duration::from_secs(2));
        }
        if now >= stop.unwrap_or(deadline) {
            if stop.is_some() {
                // The caller reaps the entire isolated process group before recording a stop.
                return Ok(PromptEnd::StoppedLocally);
            }
            return Err(problem(
                "responseTimeout",
                "DeepSeek Harness 响应超时，提交结果待核对",
            ));
        }
        let frame = match acp.receive(
            &control,
            (now + Duration::from_millis(100)).min(stop.unwrap_or(deadline)),
        ) {
            Ok(Some(frame)) => frame,
            Ok(None) => continue,
            Err(_) if stop.is_some() => {
                return Ok(PromptEnd::StoppedLocally);
            }
            Err(_) => {
                return Err(problem(
                    "protocol",
                    "DeepSeek Harness 连接中断，提交结果待核对",
                ));
            }
        };
        if matches_reply(&frame, request) {
            if let Some(error) = frame.get("error") {
                return Ok(PromptEnd::Failed(remote_error(error)));
            }
            let end = match frame["result"]["stopReason"].as_str() {
                Some("end_turn") => PromptEnd::Completed,
                Some("cancelled") => PromptEnd::Cancelled,
                Some("max_tokens" | "max_turn_requests") => PromptEnd::ModelLimit,
                Some("refusal") => PromptEnd::Refused,
                _ => return Err(problem("protocol", "DeepSeek Harness 返回的终态无法核对")),
            };
            if !confirmed && !matches!(end, PromptEnd::Cancelled) {
                ctx.mark_agent_dispatched(None)?;
            }
            ctx.trace("dshSettled");
            return Ok(end);
        }
        if frame.get("id").is_some() {
            let (cancel, until) = stop.map_or((&ctx.cancel, deadline), |until| (&control, until));
            let timeout = until
                .saturating_duration_since(Instant::now())
                .min(Duration::from_secs(2));
            if let Err(error) = acp.block_agent_request(&frame, cancel, timeout) {
                if ctx.cancel.is_cancelled() {
                    return Ok(PromptEnd::StoppedLocally);
                }
                return Err(error);
            }
            continue;
        }
        let params = &frame["params"];
        if frame["method"] != "session/update" || params["sessionId"] != id {
            continue;
        }
        let update = &params["update"];
        let kind = update["sessionUpdate"].as_str().unwrap_or("");
        if !matches!(
            kind,
            "agent_message_chunk" | "tool_call" | "tool_call_update"
        ) {
            continue;
        }
        if !confirmed {
            ctx.mark_agent_dispatched(None)?;
            confirmed = true;
        }
        if kind == "agent_message_chunk" {
            if let Some(text) = update["content"]["text"]
                .as_str()
                .filter(|text| !text.is_empty())
            {
                message += 1;
                ctx.emit("item/completed", json!({"item":{"type":"agentMessage","id":format!("dsh-message-{message}"),"text":text}}))?;
            }
        } else if let Some(call) = update["toolCallId"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 256)
        {
            let previous = tools.get(call);
            let old: &Value = previous.unwrap_or(&Value::Null);
            let status = match update["status"].as_str() {
                Some("completed") => "completed",
                Some("failed") => "failed",
                Some("pending") => "pending",
                Some("in_progress") => "inProgress",
                _ => old["status"].as_str().unwrap_or("pending"),
            };
            let title = update["title"]
                .as_str()
                .filter(|title| title.len() <= 256 && !title.chars().any(char::is_control))
                .or_else(|| old["message"].as_str());
            let operation = match (update["kind"].as_str(), title) {
                (Some("read"), _) | (_, Some("read" | "mcp__yss__read")) => "read",
                (Some("search"), _) | (_, Some("grep" | "find" | "search")) => "grep",
                (Some("edit" | "delete"), _)
                | (_, Some("edit" | "apply_patch" | "mcp__yss__edit")) => "edit",
                (_, Some("write" | "mcp__yss__write")) => "write",
                (Some("execute"), _) | (_, Some("bash" | "terminal")) => "command",
                _ => old["operation"].as_str().unwrap_or("tool"),
            };
            let requested_path = match title {
                Some("mcp__yss__read" | "mcp__yss__edit" | "mcp__yss__write") => {
                    update["rawInput"]["path"].as_str()
                }
                Some("read" | "read_image" | "edit" | "write") => {
                    update["rawInput"]["file_path"].as_str()
                }
                _ => None,
            };
            let path = update["locations"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|location| location["path"].as_str())
                .chain(requested_path)
                .find_map(|path| {
                    let path = Path::new(path);
                    let relative = if path.is_absolute() {
                        path.strip_prefix(turn.project).ok()?
                    } else {
                        path
                    };
                    RelPath::new(relative.to_str()?)
                        .ok()
                        .map(|path| path.as_str().to_owned())
                })
                .or_else(|| old["displayPath"].as_str().map(str::to_owned));
            let failure = (status == "failed").then(|| {
                tools::diagnose(
                    update,
                    title,
                    operation,
                    turn.files
                        .is_none_or(|(_, _, mode)| mode == ProjectMode::Read),
                )
            });
            let next = json!({"toolCallId":call,"status":status,"message":title,
                "operation":operation,"displayPath":path,
                "error":failure.map(|failure| failure.message),
                "errorCode":failure.map(|failure| failure.code),
                "hint":failure.and_then(|failure| failure.hint)});
            if previous != Some(&next) {
                ctx.emit("piTool", next.clone())?;
                tools.insert(call.to_owned(), next);
            }
        }
    }
}
