use crate::{
    bundle::archive::{self, Entry},
    cancel::Cancellation,
    cli::{
        WorkbenchArgs, WorkbenchClausesArgs, WorkbenchCommand, WorkbenchQueryArgs,
        WorkbenchResponseArgs, WorkbenchSpecAdvanceArgs, WorkbenchSpecSelector,
    },
    error::{ErrorCode, Result, YssError},
    fs::{FileSnapshot, Root},
    model::{FileDescriptor, MAX_ASSET, RelPath, RenderedTree, Sha256},
    workbench::{
        instance_registry::{
            LiveInstance, NormalizedSpecSource, ambiguous_workbench_error, canonical_string,
            detect_git_root, discover_live_instances, format_instances_json,
            format_other_instances_hint, instance_has_repo, instance_has_spec_id,
            instance_has_spec_source, normalize_spec_source_path, resolve_explicit_root,
            shell_quote_data_dir,
        },
        model::{Stage, WorkEntity},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256 as Sha256Hasher};
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    ffi::OsString,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub(crate) const CANDIDATE_ROOT: &str = "YSS_WORKBENCH_NODE_ROOT";
const EMBEDDED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/workbench-runtime.tar.gz"));
const ENTRY: &str = "dist/cli.js";
const INDEX: &str = "runtime/ui/index.html";
const LOCK_ADDON: &str = "build/Release/workbench_lock.node";

fn runtime_binary() -> &'static str {
    if cfg!(windows) {
        "runtime/node.exe"
    } else {
        "runtime/node"
    }
}

pub(crate) fn selected() -> bool {
    !EMBEDDED.is_empty() || env::var_os(CANDIDATE_ROOT).is_some()
}

fn required_files() -> [&'static str; 5] {
    [runtime_binary(), ENTRY, INDEX, "package.json", LOCK_ADDON]
}

fn allowed_file(path: &RelPath) -> bool {
    matches!(path.as_str(), "package.json" | LOCK_ADDON)
        || ["dist/", "runtime/", "node_modules/"]
            .iter()
            .any(|prefix| path.as_str().starts_with(prefix))
}

fn validate_components(entries: &BTreeMap<RelPath, Entry>) -> Result<()> {
    use object::Object;
    for path in required_files() {
        if !entries.contains_key(&RelPath::new(path)?) {
            return Err(YssError::new(ErrorCode::NotReady, "随包工作台组件不完整").at(path));
        }
    }
    let expected = match (env::consts::OS, env::consts::ARCH) {
        ("macos", "aarch64") => object::Architecture::Aarch64,
        ("windows", "x86_64") => object::Architecture::X86_64,
        _ => {
            return Err(YssError::new(
                ErrorCode::UnsupportedPlatform,
                "此平台没有适用的随包工作台",
            ));
        }
    };
    for path in [runtime_binary(), LOCK_ADDON] {
        let entry = &entries[&RelPath::new(path)?];
        if !object::File::parse(entry.bytes.as_slice())
            .is_ok_and(|file| file.architecture() == expected)
        {
            return Err(YssError::new(
                ErrorCode::UnsupportedPlatform,
                "随包工作台载荷与当前架构不符",
            )
            .at(path));
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePackage {
    sha256: Sha256,
    bytes: usize,
}

pub fn package_runtime(source: &Path, output: &Path) -> Result<RuntimePackage> {
    fn collect(
        root: &Root,
        directory: Option<&RelPath>,
        entries: &mut BTreeMap<RelPath, Entry>,
        remaining: &mut u64,
    ) -> Result<()> {
        for name in root.list(directory)? {
            let path = match directory {
                Some(parent) => parent.join(&name)?,
                None => RelPath::new(name)?,
            };
            match root.inspect(&path)? {
                FileSnapshot::Directory { .. } => collect(root, Some(&path), entries, remaining)?,
                FileSnapshot::File { .. } if allowed_file(&path) => {
                    let checked = root.read_checked_single_link(&path, *remaining)?;
                    *remaining -= checked.bytes.len() as u64;
                    let mode = if path.as_str() == runtime_binary() {
                        0o755
                    } else {
                        0o644
                    };
                    entries.insert(
                        path,
                        Entry {
                            bytes: checked.bytes,
                            mode,
                        },
                    );
                }
                _ => {
                    return Err(
                        YssError::new(ErrorCode::UnsafePath, "随包工作台含未知载荷").at(path)
                    );
                }
            }
        }
        Ok(())
    }
    let mut entries = BTreeMap::new();
    let mut remaining = MAX_ASSET;
    collect(&Root::open(source)?, None, &mut entries, &mut remaining)?;
    validate_components(&entries)?;
    let bytes = archive::pack(&entries)?;
    let output = crate::fs::absolute(output)?;
    let root = Root::open(
        output
            .parent()
            .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "缺少归档父目录"))?,
    )?;
    let name = RelPath::new(
        output
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(""),
    )?;
    let stage = RelPath::new(format!(".yss-workbench-pack-{}", crate::fs::unique_id()?))?;
    let snapshot = root.create_file(&stage, &bytes, 0o644)?;
    if let Err(error) = root.rename(&stage, &name, &FileSnapshot::Missing, false) {
        let _ = root.remove(&stage, &snapshot);
        return Err(error);
    }
    Ok(RuntimePackage {
        sha256: Sha256::of(&bytes),
        bytes: bytes.len(),
    })
}

#[cfg(windows)]
fn node_compatible_path(path: PathBuf) -> Result<PathBuf> {
    use std::path::{Component, Prefix};

    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return Ok(path);
    };
    let mut compatible = match prefix.kind() {
        Prefix::VerbatimDisk(disk) => PathBuf::from(format!("{}:", char::from(disk))),
        Prefix::VerbatimUNC(server, share) => {
            let mut unc = OsString::from(r"\\");
            unc.push(server);
            unc.push(r"\");
            unc.push(share);
            PathBuf::from(unc)
        }
        _ => return Ok(path),
    };
    compatible.push(components.as_path());
    if fs::canonicalize(&compatible)? != path {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "Node.js 工作台路径与已核对的组件位置不一致",
        )
        .at(path.display()));
    }
    Ok(compatible)
}

struct Runtime {
    program: PathBuf,
    entry: PathBuf,
    assets: PathBuf,
}

#[derive(Deserialize)]
struct Reply {
    format: String,
    #[serde(rename = "formatVersion")]
    version: u64,
    status: String,
    result: Option<Value>,
    error: Option<Fault>,
}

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

// The candidate owns only the child it started. Closing the inherited pipe
// also releases it when the CLI itself is interrupted.
struct OwnedService(Child);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServiceIdentity {
    data_dir: PathBuf,
    instance_id: String,
    pid: u32,
}

struct Attachment {
    identity: ServiceIdentity,
    owned: Option<OwnedService>,
}

impl Drop for OwnedService {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if !matches!(self.0.try_wait(), Ok(None)) {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Runtime {
    fn embedded(cancel: &Cancellation) -> Result<Self> {
        let cache = env::var_os("YSS_WORKBENCH_NODE_CACHE")
            .map(PathBuf::from)
            .or_else(|| {
                directories::ProjectDirs::from("com", "ysstech", "yss-workbench")
                    .map(|paths| paths.cache_dir().join("node-runtime"))
            })
            .ok_or_else(|| YssError::new(ErrorCode::Io, "无法找到工作台组件缓存目录"))?;
        let parent = cache
            .parent()
            .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "组件缓存目录无效"))?;
        let name = RelPath::new(
            cache
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "组件缓存目录无效"))?,
        )?;
        let parent = super::store::prepare_dir(parent)?;
        let root = Root::open(&parent)?;
        if root.inspect(&name)? == FileSnapshot::Missing
            && let Err(error) = root.create_private_dir(&name)
            && !matches!(root.inspect(&name)?, FileSnapshot::Directory { .. })
        {
            return Err(error);
        }
        if !matches!(root.inspect(&name)?, FileSnapshot::Directory { .. }) {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "工作台组件缓存须是私有目录",
            ));
        }
        let cache = Root::open(&parent.join(name.as_str()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let metadata = fs::metadata(&cache.path)?;
            // geteuid has no inputs and returns the current process identity.
            if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
                return Err(YssError::new(
                    ErrorCode::UnsafePath,
                    "工作台组件缓存须是私有目录",
                ));
            }
            cache.revalidate()?;
        }
        #[cfg(windows)]
        cache.verify_private_dir()?;
        let bundle_id = RelPath::new(Sha256::of(EMBEDDED).as_str())?;
        let entries = archive::unpack(EMBEDDED)?;
        validate_components(&entries)?;
        let mut tree = RenderedTree::default();
        for (path, entry) in entries {
            if !allowed_file(&path) {
                return Err(
                    YssError::new(ErrorCode::UnsafePath, "随包工作台包含未知载荷").at(path),
                );
            }
            tree.insert(path, entry.bytes, entry.mode)?;
        }
        let directory = cache.path.join(bundle_id.as_str());
        if cache.inspect(&bundle_id)? == FileSnapshot::Missing
            && let Err(error) = crate::fs::publish_new_tree(&directory, &tree, cancel)
            && !matches!(cache.inspect(&bundle_id)?, FileSnapshot::Directory { .. })
        {
            return Err(error);
        }
        let installed = Root::open(&directory)?;
        let mut directories = BTreeMap::<&str, BTreeSet<&str>>::new();
        for path in tree.files.keys() {
            let mut child = path.as_str();
            loop {
                let (parent, name) = child.rsplit_once('/').unwrap_or(("", child));
                directories.entry(parent).or_default().insert(name);
                if parent.is_empty() {
                    break;
                }
                child = parent;
            }
        }
        for (path, expected) in directories {
            let relative = (!path.is_empty()).then(|| RelPath::new(path)).transpose()?;
            let observed = installed.list(relative.as_ref())?;
            if observed.iter().map(String::as_str).collect::<BTreeSet<_>>() != expected {
                return Err(YssError::new(
                    ErrorCode::DigestMismatch,
                    "本机工作台组件目录含缺失或未知文件，请恢复原组件缓存",
                )
                .at(installed.path.join(path).display()));
            }
        }
        for (path, file) in tree.files {
            cancel.check()?;
            let expected = FileDescriptor::new(&file.bytes, crate::fs::observable_mode(file.mode));
            if installed.inspect(&path)?.descriptor() != Some(&expected) {
                return Err(YssError::new(
                    ErrorCode::DigestMismatch,
                    "本机工作台组件与 CLI 内嵌版本不符，请恢复该缓存目录",
                )
                .at(installed.path.join(path.as_str()).display()));
            }
        }
        Self::from_root(directory)
    }

    fn from_root(root: PathBuf) -> Result<Self> {
        if !root.is_absolute() {
            return Err(YssError::new(
                ErrorCode::Argument,
                "Node.js 工作台候选目录必须是绝对路径",
            ));
        }
        let root = fs::canonicalize(root)?;
        let checked = |relative: &str| -> Result<PathBuf> {
            let selected = fs::canonicalize(root.join(relative)).map_err(|_| {
                YssError::new(
                    ErrorCode::NotReady,
                    "Node.js 工作台组件不完整，请核对本机候选目录",
                )
            })?;
            if !selected.starts_with(&root) || !selected.is_file() {
                return Err(YssError::new(
                    ErrorCode::UnsafePath,
                    "Node.js 工作台组件不在指定目录内",
                ));
            }
            Ok(selected)
        };
        let program = checked(runtime_binary())?;
        let entry = checked(ENTRY)?;
        let assets = checked(INDEX)?
            .parent()
            .expect("checked asset has a parent")
            .to_owned();
        // Node’s Windows script loader cannot resolve a verbatim path.
        #[cfg(windows)]
        let (entry, assets) = (node_compatible_path(entry)?, node_compatible_path(assets)?);
        Ok(Self {
            program,
            entry,
            assets,
        })
    }

    fn command(&self, command: &str, directory: &Path) -> Command {
        let mut child = Command::new(&self.program);
        child
            .arg(&self.entry)
            .arg(command)
            .arg("--data-dir")
            .arg(directory)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("ELECTRON_RUN_AS_NODE");
        child
    }

    fn call(
        &self,
        command: &str,
        directory: &Path,
        args: &[OsString],
        input: Option<Vec<u8>>,
        cancel: &Cancellation,
    ) -> Result<Value> {
        let mut child = self.command(command, directory);
        child.args(args);
        let timeout = Duration::from_secs(30);
        let (status, output, _) = match input {
            Some(bytes) => {
                super::process::capture_command_with_input(child, bytes, cancel, timeout)?
            }
            None => super::process::capture_command(child, cancel, timeout)?,
        };
        let reply: Reply = serde_json::from_slice(&output).map_err(|_| {
            YssError::new(ErrorCode::NotReady, "无法核对 Node.js 工作台运行组件或结果")
        })?;
        if reply.format != "yss.output" || reply.version != 1 {
            return Err(YssError::new(
                ErrorCode::UnsupportedFormat,
                "Node.js 工作台响应版本不兼容",
            ));
        }
        if status.success() && reply.status == "ok" {
            reply
                .result
                .ok_or_else(|| YssError::new(ErrorCode::Io, "Node.js 工作台无有效结果"))
        } else {
            Err(reply
                .error
                .map(Fault::into_error)
                .unwrap_or_else(|| YssError::new(ErrorCode::Io, "Node.js 工作台操作失败")))
        }
    }

    fn attach_or_start(
        &self,
        directory: &Path,
        port: u16,
        initialize: bool,
        cancel: &Cancellation,
    ) -> Result<Attachment> {
        match self.call("inspect", directory, &[], None, cancel) {
            Ok(info) => return Self::attachment(info, None),
            Err(error) if error.code == ErrorCode::NotReady => {}
            Err(error) => return Err(error),
        }
        let mut command = self.command("serve", directory);
        command
            .arg("--assets")
            .arg(&self.assets)
            .arg("--port")
            .arg(port.to_string())
            .arg("--source-kind")
            .arg("cli")
            .arg("--parent-stream")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if std::env::var_os("YSS_WORKBENCH_ENGINEERING_CLI").is_none() {
            command.env("YSS_WORKBENCH_ENGINEERING_CLI", std::env::current_exe()?);
        }
        if initialize {
            command.arg("--initialize");
        } else if !directory.is_dir() {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "找不到所选数据目录，请恢复原目录或明确选择一个新目录",
            ));
        }
        let mut owned = Some(OwnedService(command.spawn()?));
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            cancel.check()?;
            match self.call("inspect", directory, &[], None, cancel) {
                Ok(info) => return Self::attachment(info, owned),
                Err(error) if error.code == ErrorCode::NotReady => {}
                Err(error) => return Err(error),
            }
            if let Some(service) = owned.as_mut()
                && service.0.try_wait()?.is_some()
            {
                let mut output = Vec::new();
                if let Some(stdout) = service.0.stdout.take() {
                    stdout.take(16 * 1024).read_to_end(&mut output)?;
                }
                let fault = serde_json::from_slice::<Reply>(&output)
                    .ok()
                    .and_then(|reply| reply.error)
                    .map(Fault::into_error)
                    .unwrap_or_else(|| {
                        YssError::new(
                            ErrorCode::NotReady,
                            "随包 Node.js 服务未就绪，请核对工作台组件和数据目录",
                        )
                    });
                if fault.code != ErrorCode::Locked {
                    return Err(fault);
                }
                // The process holding the lock may still be preparing its session.
                owned = None;
            }
            thread::sleep(Duration::from_millis(100));
        }
        Err(YssError::new(ErrorCode::NotReady, "Node.js 工作台就绪超时"))
    }

    fn attachment(info: Value, owned: Option<OwnedService>) -> Result<Attachment> {
        let identity: ServiceIdentity = serde_json::from_value(info)
            .map_err(|_| YssError::new(ErrorCode::RecoveryRequired, "无法核对工作台实例信息"))?;
        if !identity.data_dir.is_absolute() {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "无法核对工作台数据目录",
            ));
        }
        let owned = owned.filter(|service| identity.pid == service.0.id());
        Ok(Attachment { identity, owned })
    }

    fn call_attached(
        &self,
        attachment: &Attachment,
        operation: &str,
        mut flags: Vec<OsString>,
        input: Option<Vec<u8>>,
        cancel: &Cancellation,
    ) -> Result<Value> {
        flags.extend([
            "--expect-instance".into(),
            attachment.identity.instance_id.as_str().into(),
        ]);
        self.call(
            operation,
            &attachment.identity.data_dir,
            &flags,
            input,
            cancel,
        )
    }
}

fn read_json_input(input: &str, limit: u64) -> Result<Vec<u8>> {
    if input == "-" {
        let mut bytes = Vec::new();
        std::io::stdin().take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "工作台输入超过大小限制",
            ));
        }
        Ok(bytes)
    } else {
        let path = crate::fs::absolute(Path::new(input))?;
        let parent = path
            .parent()
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "输入路径无效"))?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "输入文件名无效"))?;
        Ok(Root::open(&fs::canonicalize(parent)?)?
            .read_checked(&RelPath::new(name)?, limit)?
            .bytes)
    }
}

#[cfg(target_os = "macos")]
fn platform_check(cancel: &Cancellation) -> Result<()> {
    let bytes = super::process::run(
        "/usr/bin/sw_vers",
        &["-productVersion".to_owned()],
        cancel,
        Duration::from_secs(3),
    )?;
    let version = String::from_utf8_lossy(&bytes);
    let mut parts = version.trim().split('.');
    match (
        parts.next().and_then(|v| v.parse::<u32>().ok()),
        parts.next().and_then(|v| v.parse::<u32>().ok()),
    ) {
        (Some(major), Some(minor)) if major > 13 || (major == 13 && minor >= 5) => Ok(()),
        _ => Err(YssError::new(
            ErrorCode::UnsupportedPlatform,
            "新版工作台需要 macOS 13.5 或以上；请使用兼容旧版及备份迁移",
        )),
    }
}

#[cfg(not(target_os = "macos"))]
fn platform_check(_cancel: &Cancellation) -> Result<()> {
    Ok(())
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

fn random_hex_id() -> Result<String> {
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

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn encode_uri_segment(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn parse_loopback_origin(origin: &str) -> bool {
    let Some(port_str) = origin.strip_prefix("http://127.0.0.1:") else {
        return false;
    };
    !port_str.is_empty() && port_str.parse::<u16>().is_ok()
}

pub(crate) struct DirectNodeSession {
    session: NodeSessionInfo,
    client: reqwest::Client,
    rt: tokio::runtime::Runtime,
}

pub(crate) enum ProbeOutcome {
    Live(Box<DirectNodeSession>),
    ConfirmedDead,
    TimedOut,
}

impl DirectNodeSession {
    pub(crate) fn data_dir(&self) -> &str {
        &self.session.data_dir
    }

    pub(crate) fn database_id(&self) -> &str {
        &self.session.database_id
    }

    pub(crate) fn instance_id(&self) -> &str {
        &self.session.instance_id
    }

    pub(crate) fn origin(&self) -> &str {
        &self.session.origin
    }

    pub(crate) fn try_connect_probe(directory: &Path) -> ProbeOutcome {
        let session_path = directory.join("workbench-node.session.json");
        let meta = match fs::symlink_metadata(&session_path) {
            Ok(m) => m,
            Err(_) => return ProbeOutcome::ConfirmedDead,
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 16 * 1024 {
            return ProbeOutcome::ConfirmedDead;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
                return ProbeOutcome::ConfirmedDead;
            }
        }
        let Ok(bytes) = fs::read(&session_path) else {
            return ProbeOutcome::ConfirmedDead;
        };
        let Ok(session) = serde_json::from_slice::<NodeSessionInfo>(&bytes) else {
            return ProbeOutcome::ConfirmedDead;
        };
        if session.protocol_version != 2
            || session.runtime != "node"
            || !parse_loopback_origin(&session.origin)
            || session.token.len() != 64
        {
            return ProbeOutcome::ConfirmedDead;
        }
        let expected_dir = canonical_string(directory);
        if session.data_dir != expected_dir {
            return ProbeOutcome::ConfirmedDead;
        }

        let mut challenge_bytes = [0u8; 32];
        if getrandom::fill(&mut challenge_bytes).is_err() {
            return ProbeOutcome::TimedOut;
        }
        let challenge = hex_encode(&challenge_bytes);

        let Ok(rt) = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        else {
            return ProbeOutcome::TimedOut;
        };
        let _ = rustls::crypto::ring::default_provider().install_default();
        let Ok(client) = ({
            let _guard = rt.enter();
            reqwest::Client::builder()
                .tls_backend_rustls()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .referer(false)
                .connect_timeout(Duration::from_millis(600))
                .timeout(Duration::from_secs(15))
                .build()
        }) else {
            return ProbeOutcome::TimedOut;
        };

        let challenge_url = format!(
            "{}/api/desktop-challenge?challenge={challenge}",
            session.origin
        );
        let (challenge_ok, body) = match rt.block_on(async {
            let resp = client
                .get(&challenge_url)
                .timeout(Duration::from_millis(900))
                .send()
                .await?;
            let ok = resp.status().is_success();
            let bytes = resp.bytes().await?;
            Ok::<_, reqwest::Error>((ok, bytes))
        }) {
            Ok(pair) => pair,
            Err(e) if e.is_connect() => return ProbeOutcome::ConfirmedDead,
            Err(e) if e.is_timeout() => return ProbeOutcome::TimedOut,
            Err(_) => return ProbeOutcome::ConfirmedDead,
        };
        if !challenge_ok {
            return ProbeOutcome::ConfirmedDead;
        }
        let Ok(proof) = serde_json::from_slice::<ChallengeProof>(&body) else {
            return ProbeOutcome::ConfirmedDead;
        };
        let Ok(payload) = serde_json::to_string(&json!([
            session.protocol_version,
            session.version,
            session.pid,
            session.origin,
            session.instance_id,
            session.data_dir,
            session.database_id,
            challenge,
        ])) else {
            return ProbeOutcome::ConfirmedDead;
        };
        let expected_proof = hmac_sha256_hex(session.token.as_bytes(), payload.as_bytes());
        if proof.instance_id != session.instance_id
            || !constant_time_eq(&proof.proof, &expected_proof)
        {
            return ProbeOutcome::ConfirmedDead;
        }

        ProbeOutcome::Live(Box::new(Self {
            session,
            client,
            rt,
        }))
    }

    fn try_connect(directory: &Path) -> Result<Option<Self>> {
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
            || session.token.len() != 64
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
        let (challenge_ok, body) = match rt.block_on(async {
            let resp = client
                .get(&challenge_url)
                .timeout(Duration::from_millis(1200))
                .send()
                .await?;
            let ok = resp.status().is_success();
            let bytes = resp.bytes().await?;
            Ok::<_, reqwest::Error>((ok, bytes))
        }) {
            Ok(pair) => pair,
            Err(e) if e.is_connect() => return Ok(None),
            Err(_) => {
                return Err(YssError::new(
                    ErrorCode::RecoveryRequired,
                    "未能核对原服务，暂不接管其数据",
                ));
            }
        };
        if !challenge_ok {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "原服务协议无法核对，暂不接管",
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

        Ok(Some(Self {
            session,
            client,
            rt,
        }))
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
            req = req.timeout(limit.min(Duration::from_secs(15)));
        }
        req = req.header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {}", self.session.token),
        );
        let (status, bytes) = self
            .rt
            .block_on(async {
                let resp = req.send().await?;
                let status = resp.status();
                let bytes = resp.bytes().await?;
                Ok::<_, reqwest::Error>((status, bytes))
            })
            .map_err(|_| YssError::new(ErrorCode::NotReady, "无法连接本地 Node.js 工作台服务"))?;
        let parsed: Value = serde_json::from_slice(&bytes)
            .map_err(|_| YssError::new(ErrorCode::Io, "工作台响应无法核对"))?;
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

fn check_retired_or_unsupported(command: &WorkbenchCommand) -> Result<()> {
    match command {
        WorkbenchCommand::Query(q) if q.entity == WorkEntity::Task => Err(YssError::new(
            ErrorCode::NotReady,
            "Node.js 工作台暂不支持旧单机任务实体查询（--entity task）；请改用 --entity spec 查询规格",
        )),
        WorkbenchCommand::Impact { .. } => Err(YssError::new(
            ErrorCode::NotReady,
            "旧单机关联影响分析（impact）已随 W2-DEF-01 停止在 Node.js 工作台迁移，不在本期支持范围",
        )),
        WorkbenchCommand::Progress(_)
        | WorkbenchCommand::ReviewMaterials(_)
        | WorkbenchCommand::LifecycleConfirm(_)
        | WorkbenchCommand::LifecycleAutoConfirm { .. }
        | WorkbenchCommand::LifecycleIssue { input: Some(_), .. } => Err(YssError::new(
            ErrorCode::NotReady,
            "该旧单机生命周期写入命令已随 W2-DEF-01 退役；单机个人阶段推进请改用 yss workbench spec-advance，团队轮次推进请改用 yss workbench team，人工内容确认请改用 yss workbench confirm-content",
        )),
        _ => Ok(()),
    }
}

pub(crate) fn run_instances(root: Option<&Path>) -> Result<Value> {
    let effective_root = match root {
        Some(r) => Some(resolve_explicit_root(r)?),
        None => env::current_dir().ok().and_then(|c| detect_git_root(&c)),
    };
    let report = discover_live_instances(effective_root.as_deref(), true)?;
    Ok(format_instances_json(&report, effective_root.as_deref()))
}

fn is_direct_http_command(command: &WorkbenchCommand) -> bool {
    matches!(
        command,
        WorkbenchCommand::Snapshot { .. }
            | WorkbenchCommand::ProjectList { .. }
            | WorkbenchCommand::Register { .. }
            | WorkbenchCommand::Query(_)
            | WorkbenchCommand::Clauses(_)
            | WorkbenchCommand::SpecStatus { .. }
            | WorkbenchCommand::SpecSource { .. }
            | WorkbenchCommand::SpecCheckout { .. }
            | WorkbenchCommand::Lifecycle { .. }
            | WorkbenchCommand::LifecycleStatus { .. }
            | WorkbenchCommand::RecommendStatus { .. }
            | WorkbenchCommand::Request { .. }
            | WorkbenchCommand::LifecycleIssue { input: None, .. }
            | WorkbenchCommand::SpecAdvance(_)
            | WorkbenchCommand::ConfirmContent { .. }
            | WorkbenchCommand::Respond(_)
            | WorkbenchCommand::LedgerExport { .. }
            | WorkbenchCommand::LedgerRetry { .. }
    )
}

fn is_offline_storage_admin(command: &WorkbenchCommand) -> bool {
    matches!(
        command,
        WorkbenchCommand::Adopt { .. }
            | WorkbenchCommand::StorageUpgradeWal { .. }
            | WorkbenchCommand::StorageDowngradeDelete
    )
}

fn command_spec_selector(command: &WorkbenchCommand) -> Option<WorkbenchSpecSelector> {
    match command {
        WorkbenchCommand::Request { selector }
        | WorkbenchCommand::SpecSource { selector }
        | WorkbenchCommand::SpecCheckout { selector }
        | WorkbenchCommand::SpecStatus { selector }
        | WorkbenchCommand::LifecycleStatus { selector }
        | WorkbenchCommand::RecommendStatus { selector }
        | WorkbenchCommand::LifecycleIssue { selector, .. }
        | WorkbenchCommand::ConfirmContent { selector, .. }
        | WorkbenchCommand::LedgerExport { selector, .. }
        | WorkbenchCommand::LedgerRetry { selector, .. }
        | WorkbenchCommand::SpecEdit { selector, .. }
        | WorkbenchCommand::SpecEditResolve { selector, .. }
        | WorkbenchCommand::SpecReview { selector, .. }
        | WorkbenchCommand::SpecRuns { selector, .. } => Some(selector.clone()),
        WorkbenchCommand::SpecAdvance(a) => Some(a.selector.clone()),
        WorkbenchCommand::Respond(r) => Some(r.selector.clone()),
        WorkbenchCommand::Lifecycle { spec, source, root } => Some(WorkbenchSpecSelector {
            spec_id: spec.clone(),
            source: source.clone(),
            root: root.clone(),
        }),
        WorkbenchCommand::Clauses(c) if c.spec_id.is_some() || c.source.is_some() => {
            Some(WorkbenchSpecSelector {
                spec_id: c.spec_id.clone(),
                source: c.source.clone(),
                root: c.root.clone(),
            })
        }
        _ => None,
    }
}

struct ResolvedTarget {
    directory: PathBuf,
    initialize: bool,
    connected: Option<DirectNodeSession>,
    auto_matched_non_default: bool,
    other_live_instances: Vec<LiveInstance>,
}

fn resolve_explicit_or_env_data_dir(
    cli_override: Option<&Path>,
) -> Result<Option<(PathBuf, bool)>> {
    if let Some(dir) = cli_override {
        let resolved = super::store::resolve_data_dir(Some(dir))?;
        return Ok(Some((resolved, false)));
    }
    if let Some(raw) = env::var_os("YSS_WORKBENCH_DATA_DIR") {
        let s = raw.to_string_lossy();
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if !path.is_absolute() {
                return Err(YssError::new(
                    ErrorCode::InvalidInput,
                    "环境变量 YSS_WORKBENCH_DATA_DIR 必须是绝对路径",
                ));
            }
            let resolved = super::store::resolve_data_dir(Some(&path))?;
            super::store::reject_git(&resolved)?;
            if !resolved.is_dir() {
                return Err(YssError::new(
                    ErrorCode::RecoveryRequired,
                    "环境变量 YSS_WORKBENCH_DATA_DIR 指向的目录不存在或不可访问，请核对路径或改用显式 --data-dir",
                )
                .at(resolved.display()));
            }
            return Ok(Some((resolved, false)));
        }
    }
    Ok(None)
}

fn pick_single_instance(
    mut instances: Vec<LiveInstance>,
    target_dir: &str,
) -> (Option<LiveInstance>, Vec<LiveInstance>) {
    let mut chosen = None;
    let mut rest = Vec::new();
    for inst in instances.drain(..) {
        if chosen.is_none() && inst.data_dir_str == target_dir {
            chosen = Some(inst);
        } else {
            rest.push(inst);
        }
    }
    (chosen, rest)
}

fn resolve_target_workbench(
    args: &WorkbenchArgs,
    pre_normalized_source: Option<&NormalizedSpecSource>,
) -> Result<ResolvedTarget> {
    let default_dir = super::store::resolve_data_dir(None)?;

    // Level 1 & 2: Explicit --data-dir or YSS_WORKBENCH_DATA_DIR
    if let Some((directory, initialize)) =
        resolve_explicit_or_env_data_dir(args.data_dir.as_deref())?
    {
        return Ok(ResolvedTarget {
            directory,
            initialize,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: Vec::new(),
        });
    }

    // Bare launcher (`yss workbench`) and offline storage admin skip cross-instance routing
    let Some(command) = &args.command else {
        return Ok(ResolvedTarget {
            directory: default_dir,
            initialize: true,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: Vec::new(),
        });
    };
    if is_offline_storage_admin(command) {
        return Ok(ResolvedTarget {
            directory: default_dir,
            initialize: true,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: Vec::new(),
        });
    }

    // Level 3: Discover verified live instances without cold-starting anything
    let cwd_git_root = env::current_dir().ok().and_then(|c| detect_git_root(&c));

    // Helper for global read-only rule (FR-02.5)
    let apply_global_readonly =
        |report_instances: Vec<LiveInstance>, default_dir: PathBuf| -> Result<ResolvedTarget> {
            if report_instances.len() == 1 {
                let mut list = report_instances;
                let inst = list.remove(0);
                let auto_non_default = !inst.is_default;
                return Ok(ResolvedTarget {
                    directory: inst.data_dir,
                    initialize: false,
                    connected: Some(inst.session),
                    auto_matched_non_default: auto_non_default,
                    other_live_instances: Vec::new(),
                });
            }
            if report_instances.len() >= 2 {
                let refs: Vec<&LiveInstance> = report_instances.iter().collect();
                return Err(ambiguous_workbench_error(
                    "本机同时运行了多个工作台实例且未绑定具体仓库，无法静默择一查询",
                    &refs,
                    None,
                ));
            }
            Ok(ResolvedTarget {
                directory: default_dir,
                initialize: true,
                connected: None,
                auto_matched_non_default: false,
                other_live_instances: Vec::new(),
            })
        };

    // Case A: Register command (creating write vs --refresh-only)
    if let WorkbenchCommand::Register {
        root, refresh_only, ..
    } = command
    {
        let repo = resolve_explicit_root(root)?;
        let report = discover_live_instances(Some(&repo), false)?;
        let matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_repo(inst, &repo, false, false))
            .collect();
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            let (chosen, rest) = pick_single_instance(report.instances, &chosen_dir);
            let inst = chosen.expect("matched exists");
            let auto_non_default = !inst.is_default;
            return Ok(ResolvedTarget {
                directory: inst.data_dir,
                initialize: false,
                connected: Some(inst.session),
                auto_matched_non_default: auto_non_default,
                other_live_instances: rest,
            });
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "当前仓库在多个运行中的工作台实例中均有登记，禁止静默写入",
                &matched,
                None,
            ));
        }
        if !*refresh_only {
            let non_default_live: Vec<&LiveInstance> = report
                .instances
                .iter()
                .filter(|inst| !inst.is_default)
                .collect();
            if !non_default_live.is_empty() {
                let default_running = report.instances.iter().any(|inst| inst.is_default);
                let all_refs: Vec<&LiveInstance> = report.instances.iter().collect();
                return Err(ambiguous_workbench_error(
                    "当前仓库尚未在任何运行中工作台登记，且本机存在运行中的非默认工作台；为防止串库，请显式指定 --data-dir",
                    &all_refs,
                    if default_running {
                        None
                    } else {
                        Some(&report.default_data_dir)
                    },
                ));
            }
        }
        return Ok(ResolvedTarget {
            directory: default_dir,
            initialize: true,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: report.instances,
        });
    }

    // Case B: Single-Spec command with --source (+ optional --root)
    if let Some(norm) = pre_normalized_source {
        let report = discover_live_instances(Some(&norm.root), true)?;
        let mut matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_repo(inst, &norm.root, true, false))
            .collect();
        if matched.is_empty() {
            // Also check inactive records when explicitly targeting --source so FR-03 can return CONFLICT accurately
            matched = report
                .instances
                .iter()
                .filter(|inst| instance_has_spec_source(inst, &norm.root, &norm.source, true))
                .collect();
        }
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            let (chosen, rest) = pick_single_instance(report.instances, &chosen_dir);
            let inst = chosen.expect("matched exists");
            let auto_non_default = !inst.is_default;
            return Ok(ResolvedTarget {
                directory: inst.data_dir,
                initialize: false,
                connected: Some(inst.session),
                auto_matched_non_default: auto_non_default,
                other_live_instances: rest,
            });
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "当前仓库在多个运行中的工作台实例中均有登记，请显式指定 --data-dir",
                &matched,
                None,
            ));
        }
        return Ok(ResolvedTarget {
            directory: default_dir,
            initialize: true,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: report.instances,
        });
    }

    // Case C: Single-Spec command with --spec-id / --spec
    if let Some(selector) = command_spec_selector(command)
        && let Some(spec_id) = selector.spec_id.as_deref()
    {
        let report = discover_live_instances(cwd_git_root.as_deref(), true)?;
        let matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_spec_id(inst, spec_id))
            .collect();
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            let (chosen, rest) = pick_single_instance(report.instances, &chosen_dir);
            let inst = chosen.expect("matched exists");
            let auto_non_default = !inst.is_default;
            return Ok(ResolvedTarget {
                directory: inst.data_dir,
                initialize: false,
                connected: Some(inst.session),
                auto_matched_non_default: auto_non_default,
                other_live_instances: rest,
            });
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "多个运行中的工作台实例均包含该 Spec ID，请显式指定 --data-dir",
                &matched,
                None,
            ));
        }
        return Ok(ResolvedTarget {
            directory: default_dir,
            initialize: true,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: report.instances,
        });
    }

    // Case D: Global read-only commands (Query / Clauses / ProjectList / Snapshot) with optional --root
    let explicit_query_root = match command {
        WorkbenchCommand::Query(q) => q.root.as_deref(),
        WorkbenchCommand::Clauses(c) => c.root.as_deref(),
        WorkbenchCommand::ProjectList { root } | WorkbenchCommand::Snapshot { root } => {
            root.as_deref()
        }
        _ => None,
    };
    let is_global_readonly = matches!(
        command,
        WorkbenchCommand::Query(_)
            | WorkbenchCommand::Clauses(_)
            | WorkbenchCommand::ProjectList { .. }
            | WorkbenchCommand::Snapshot { .. }
    );
    let effective_repo = match explicit_query_root {
        Some(r) => Some(resolve_explicit_root(r)?),
        None => cwd_git_root,
    };

    let report = discover_live_instances(effective_repo.as_deref(), true)?;
    if let Some(ref repo) = effective_repo {
        let matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_repo(inst, repo, true, false))
            .collect();
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            let (chosen, rest) = pick_single_instance(report.instances, &chosen_dir);
            let inst = chosen.expect("matched exists");
            let auto_non_default = !inst.is_default;
            return Ok(ResolvedTarget {
                directory: inst.data_dir,
                initialize: false,
                connected: Some(inst.session),
                auto_matched_non_default: auto_non_default,
                other_live_instances: rest,
            });
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "当前仓库在多个运行中的工作台实例中均有登记，请显式指定 --data-dir",
                &matched,
                None,
            ));
        }
        if explicit_query_root.is_some() {
            return Ok(ResolvedTarget {
                directory: default_dir,
                initialize: true,
                connected: None,
                auto_matched_non_default: false,
                other_live_instances: report.instances,
            });
        }
    }

    if is_global_readonly {
        return apply_global_readonly(report.instances, default_dir);
    }

    // Other workbench commands (Queue / Delivery / Mandates / etc.): single live instance auto-connect, >=2 ambiguous
    apply_global_readonly(report.instances, default_dir)
}

fn resolve_spec_id_on_session(
    direct: &DirectNodeSession,
    selector: &WorkbenchSpecSelector,
    pre_normalized: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<String> {
    resolve_spec_id_on_session_opts(
        direct,
        selector,
        pre_normalized,
        other_live_instances,
        false,
    )
}

fn resolve_spec_id_on_session_opts(
    direct: &DirectNodeSession,
    selector: &WorkbenchSpecSelector,
    pre_normalized: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
    allow_inactive: bool,
) -> Result<String> {
    if let Some(id) = &selector.spec_id {
        return Ok(id.clone());
    }
    let norm = match pre_normalized {
        Some(n) => n.clone(),
        None => normalize_spec_source_path(
            selector.root.as_deref(),
            selector.source.as_deref().unwrap_or(""),
        )?,
    };
    let query_url = format!(
        "/api/specs/resolve?root={}&source={}",
        encode_uri_segment(&norm.root_str),
        encode_uri_segment(&norm.source),
    );
    let resp = direct.call(&query_url, None)?;
    if resp.get("found").and_then(Value::as_bool) == Some(true) {
        let project_active = resp
            .get("projectActive")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let spec_active = resp
            .get("specActive")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if (!project_active || !spec_active) && !allow_inactive {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "该规格或所属工程已停用，请先从原入口恢复",
            )
            .at(&norm.source)
            .context("dataDir", direct.data_dir()));
        }
        if let Some(spec_id) = resp.get("specId").and_then(Value::as_str) {
            return Ok(spec_id.to_owned());
        }
    }

    let mut err = YssError::new(
        ErrorCode::NotFound,
        format!(
            "未在当前工作台找到已登记的主规格 `{}`；若为新建主规格请先执行 `yss workbench register`，若为主规格改名请先在工作台修改原记录路径后再刷新",
            norm.source
        ),
    )
    .at(&norm.source)
    .context("dataDir", direct.data_dir());

    let alt_matches: Vec<&LiveInstance> = other_live_instances
        .iter()
        .filter(|inst| instance_has_spec_source(inst, &norm.root, &norm.source, true))
        .collect();
    if !alt_matches.is_empty() {
        let hints: Vec<String> = alt_matches
            .iter()
            .map(|inst| {
                format!(
                    "yss workbench --data-dir {}",
                    shell_quote_data_dir(&inst.data_dir_str)
                )
            })
            .collect();
        err = err.context(
            "hint",
            format!(
                "本机其他运行中工作台存在该主规格，可显式指定：{}",
                hints.join(" 或 ")
            ),
        );
    } else if !other_live_instances.is_empty() {
        err = err.context("hint", format_other_instances_hint(other_live_instances));
    }
    Err(err)
}

fn enrich_with_data_dir(mut value: Value, data_dir: &str, database_id: Option<&str>) -> Value {
    if let Value::Object(ref mut map) = value {
        map.entry("dataDir".to_owned())
            .or_insert_with(|| json!(data_dir));
        if let Some(db_id) = database_id {
            map.entry("databaseId".to_owned())
                .or_insert_with(|| json!(db_id));
        }
    }
    value
}

fn attach_other_instances_hint(mut error: YssError, other_live: &[LiveInstance]) -> YssError {
    if !other_live.is_empty()
        && matches!(error.code, ErrorCode::NotFound | ErrorCode::NotReady)
        && !error.context.contains_key("hint")
    {
        error = error.context("hint", format_other_instances_hint(other_live));
    }
    error
}

fn validate_clauses_args(args: &WorkbenchClausesArgs) -> Result<()> {
    let selectors = usize::from(args.spec_id.is_some())
        + usize::from(args.source.is_some())
        + usize::from(args.team_spec_id.is_some());
    if selectors > 1 {
        return Err(YssError::new(
            ErrorCode::Argument,
            "--spec-id、--source 与 --team-spec-id 三者互斥，单 Spec 查询请至多指定一项",
        ));
    }
    if args.limit == 0 || args.limit > 200 {
        return Err(YssError::new(
            ErrorCode::Argument,
            "--limit 须在 1 到 200 之间",
        ));
    }
    Ok(())
}

fn run_clauses_direct(
    direct: &DirectNodeSession,
    c: &WorkbenchClausesArgs,
    pre_normalized_source: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<Value> {
    if let Some(team_id) = c.team_spec_id.as_deref() {
        if team_id.trim().is_empty() {
            return Err(YssError::new(
                ErrorCode::Argument,
                "--team-spec-id 不能为空",
            ));
        }
        return direct.call(
            &format!(
                "/api/team/specs/{}/clauses",
                encode_uri_segment(team_id.trim())
            ),
            None,
        );
    }

    if c.spec_id.is_some() || c.source.is_some() {
        let selector = WorkbenchSpecSelector {
            spec_id: c.spec_id.clone(),
            source: c.source.clone(),
            root: c.root.clone(),
        };
        let spec_id = resolve_spec_id_on_session_opts(
            direct,
            &selector,
            pre_normalized_source,
            other_live_instances,
            c.include_inactive,
        )?;
        let url = format!(
            "/api/specs/{}/clauses?scope={}&includeInactive={}",
            encode_uri_segment(&spec_id),
            encode_uri_segment(&c.scope),
            if c.include_inactive { "true" } else { "false" },
        );
        return direct.call(&url, None);
    }

    // Global scoped clauses query
    let mut project_ids = c.project_ids.clone();
    if project_ids.is_empty()
        && let Some(root) = c.root.as_deref()
    {
        let abs_root = resolve_explicit_root(root)?;
        let target_root = canonical_string(&abs_root);
        let projects_resp = direct.call("/api/projects", None)?;
        if let Some(items) = projects_resp.get("items").and_then(Value::as_array) {
            for item in items {
                let Some(rp) = item.get("rootPath").and_then(Value::as_str) else {
                    continue;
                };
                if canonical_string(Path::new(rp)) == target_root
                    && let Some(pid) = item.get("id").and_then(Value::as_str)
                {
                    project_ids.push(pid.to_owned());
                }
            }
        }
    }

    let mut payload = json!({
        "dimension": c.dimension,
        "q": c.q,
        "projectIds": project_ids,
        "teamProjectIds": c.team_project_ids,
        "specIds": c.spec_ids,
        "statusBuckets": c.status_buckets,
        "authoritySources": c.authority_sources,
        "coverage": if c.uncovered_only { "uncovered" } else { "all" },
        "activity": c.activity,
        "includeClosed": c.include_closed,
        "offset": c.offset,
        "limit": c.limit,
    });
    if c.pending_oq_only {
        payload["hasPendingOq"] = json!(true);
    }
    if c.drift_only {
        payload["hasDrift"] = json!(true);
    }
    direct.call("/api/clauses/query", Some(&payload))
}

fn run_query_direct(direct: &DirectNodeSession, q: &WorkbenchQueryArgs) -> Result<Value> {
    let payload = json!({
        "query": {
            "entity": "spec",
            "progressBasis": q.progress_basis,
            "q": q.q,
            "projectIds": q.project_ids,
            "specIds": q.spec_ids,
            "stages": q.stages,
            "statuses": q.statuses,
            "activity": q.activity,
            "includeClosed": q.include_closed,
            "sourceProblemsOnly": q.source_problems_only,
            "contentStatuses": q.content_statuses,
            "reminderKinds": q.reminder_kinds,
            "needsReconfirmation": q.needs_reconfirmation,
            "attention": q.attention,
            "sort": q.sort,
        },
        "offset": 0,
        "limit": 200,
    });
    direct.call("/api/work-items", Some(&payload))
}

fn read_spec_revision(direct: &DirectNodeSession, spec_id: &str) -> Result<u64> {
    let status = direct.call(
        &format!("/api/specs/{}/status", encode_uri_segment(spec_id)),
        None,
    )?;
    status
        .get("revision")
        .and_then(Value::as_u64)
        .ok_or_else(|| YssError::new(ErrorCode::Io, "无法读取当前工作台修订号"))
}

fn run_spec_advance_direct(
    direct: &DirectNodeSession,
    spec_id: &str,
    args: &WorkbenchSpecAdvanceArgs,
) -> Result<Value> {
    if !valid_identifier(&args.request_id) {
        return Err(YssError::new(
            ErrorCode::Argument,
            "request-id 格式无效（须为字母数字开头的 1~128 位标识）",
        ));
    }
    if args.stage.is_none()
        && args.status.is_none()
        && args.stage_progress.is_none()
        && args.stage_note.is_none()
        && !args.clear_stage_note
        && args.next_action.is_none()
        && args.blocker.is_none()
        && !args.clear_blocker
        && args.notes.is_none()
    {
        return Err(YssError::new(
            ErrorCode::Argument,
            "至少指定一项要推进的字段（--stage / --status / --stage-progress / --next-action / --blocker / --notes）",
        ));
    }
    if let Some(b) = &args.blocker
        && b.trim().is_empty()
    {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "阻塞原因不能为空；如需清空请使用 --clear-blocker",
        ));
    }
    if let Some(n) = &args.stage_note
        && n.trim().is_empty()
    {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "阶段说明不能为空；如需清空请使用 --clear-stage-note",
        ));
    }
    if (args.stage_progress.is_some() || args.stage_note.is_some() || args.clear_stage_note)
        && matches!(args.stage, None | Some(Stage::Unmarked))
    {
        return Err(YssError::new(
            ErrorCode::Argument,
            "使用 --stage-progress / --stage-note / --clear-stage-note 时必须指定具体生命周期阶段 --stage（不可为 unmarked）",
        ));
    }

    let encoded = encode_uri_segment(spec_id);
    let mut action = serde_json::Map::new();
    action.insert("kind".into(), json!("advanceSpec"));
    action.insert("specId".into(), json!(spec_id));
    if let Some(s) = args.stage {
        action.insert("stage".into(), serde_json::to_value(s).unwrap());
    }
    if let Some(s) = args.status {
        action.insert("status".into(), serde_json::to_value(s).unwrap());
    }
    if let Some(next_action) = &args.next_action {
        action.insert("nextAction".into(), json!(next_action));
    }
    if args.clear_blocker {
        action.insert("blocker".into(), json!(""));
    } else if let Some(blocker) = &args.blocker {
        action.insert("blocker".into(), json!(blocker));
    }
    if let Some(notes) = &args.notes {
        action.insert("notes".into(), json!(notes));
    }
    if args.stage_progress.is_some() || args.stage_note.is_some() || args.clear_stage_note {
        let stage = args.stage.expect("validated above");
        // Only explicit fields identify the request. Merge omissions inside the server transaction.
        let mut patch = json!({ "stage": stage });
        if let Some(progress) = args.stage_progress {
            patch["progress"] = json!(progress);
        }
        if args.clear_stage_note {
            patch["note"] = json!("");
        } else if let Some(note) = &args.stage_note {
            patch["note"] = json!(note);
        }
        action.insert("stageRecord".into(), patch);
    }

    let mut payload = json!({
        "expectedRevision": args.expected_revision.unwrap_or(0),
        "requestId": args.request_id,
        "action": Value::Object(action),
    });
    let lookup = |body: &Value| -> Result<Option<Value>> {
        let path = format!(
            "/api/receipts/{}/match",
            encode_uri_segment(&args.request_id)
        );
        let matched = direct.call(&path, Some(body))?;
        if matched["found"] == false {
            return Ok(None);
        }
        if matched["matches"] != true || !matched["result"].is_object() {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "请求号已被使用或目标归属不明，请核对原请求。",
            ));
        }
        Ok(Some(matched["result"].clone()))
    };
    let outcome = if let Some(prior) = lookup(&payload)? {
        prior
    } else {
        if args.expected_revision.is_none() {
            let current = direct.call(&format!("/api/specs/{encoded}/status"), None)?;
            let revision = current["revision"]
                .as_u64()
                .ok_or_else(|| YssError::new(ErrorCode::Io, "无法读取规格当前修订号"))?;
            payload["expectedRevision"] = json!(revision);
        }
        match direct.call("/api/commands", Some(&payload)) {
            Ok(result) => result,
            Err(err) if matches!(err.code, ErrorCode::Io | ErrorCode::NotReady) => {
                lookup(&payload).ok().flatten().ok_or_else(|| {
                    YssError::new(
                        ErrorCode::NotReady,
                        format!(
                            "请求 {} 的执行结果待核对，请保留原请求号和原参数重试。",
                            args.request_id
                        ),
                    )
                })?
            }
            Err(err) => return Err(err),
        }
    };
    // The command is committed. A failing refresh cannot turn it into a failed write.
    let refreshed = direct
        .call(&format!("/api/specs/{encoded}/status"), None)
        .ok();
    let active_team_round = refreshed.as_ref().is_some_and(|view| {
        let progress = &view["effective"];
        progress["source"] == "team"
            && !matches!(progress["status"].as_str(), Some("done" | "canceled"))
    });
    let warning = if active_team_round {
        Some(
            "当前 Spec 存在在办团队轮次，本机个人态不影响团队主进度；共享步骤进展请通过 yss workbench team report 上报。",
        )
    } else {
        None
    };

    Ok(json!({
        "scope": "personal",
        "scopeNotice": "本机个人设备态，不跨主机同步",
        "specId": spec_id,
        "requestId": args.request_id,
        "revision": outcome.get("revision"),
        "changed": outcome.get("changed").and_then(Value::as_bool),
        "currentRevision": refreshed.as_ref().and_then(|v| v.get("revision")),
        "refreshFailed": refreshed.is_none(),
        "personal": refreshed.as_ref().and_then(|v| v.get("personal")),
        "effective": refreshed.as_ref().and_then(|v| v.get("effective")),
        "warning": warning,
    }))
}

fn run_respond_direct(
    direct: &DirectNodeSession,
    spec_id: &str,
    r: &WorkbenchResponseArgs,
) -> Result<Value> {
    let request_id = match &r.request_id {
        Some(id) => {
            if !valid_identifier(id) {
                return Err(YssError::new(
                    ErrorCode::Argument,
                    "request-id 格式无效（须为字母数字开头的 1~128 位标识）",
                ));
            }
            id.clone()
        }
        None => random_hex_id()?,
    };
    let expected_rev = match r.expected_revision {
        Some(rev) => rev,
        None => read_spec_revision(direct, spec_id)?,
    };
    let payload = json!({
        "expectedRevision": expected_rev,
        "requestId": request_id,
        "action": {
            "kind": "respondQuestion",
            "specId": spec_id,
            "questionId": r.question_id,
            "questionDigest": r.question_digest,
            "responseKind": r.response_kind,
            "answer": r.answer,
            "reason": r.reason,
            "impact": r.impact,
            "excludedScope": r.excluded_scope,
            "reviewAt": r.review_at,
            "reviewWhen": r.review_when,
            "reviewUtcOffsetMinutes": r.review_utc_offset_minutes,
        }
    });
    direct.call("/api/commands", Some(&payload))
}

fn execute_direct_http(
    direct: &DirectNodeSession,
    command: &WorkbenchCommand,
    pre_normalized_source: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<Value> {
    let resolve_id = |selector: &WorkbenchSpecSelector| -> Result<String> {
        resolve_spec_id_on_session(
            direct,
            selector,
            pre_normalized_source,
            other_live_instances,
        )
    };
    match command {
        WorkbenchCommand::Snapshot { .. } => direct.call("/api/snapshot", None),
        WorkbenchCommand::ProjectList { .. } => direct.call("/api/projects", None),
        WorkbenchCommand::Register {
            root,
            source,
            refresh_only,
            request_id,
        } => {
            let abs_root = resolve_explicit_root(root)?;
            let req_id = match request_id {
                Some(id) => id.clone(),
                None => random_hex_id()?,
            };
            let mut payload = json!({
                "root": canonical_string(&abs_root),
                "source": source,
                "requestId": req_id,
            });
            if *refresh_only {
                payload["refreshOnly"] = json!(true);
            }
            direct.call("/api/register", Some(&payload))
        }
        WorkbenchCommand::Query(q) => run_query_direct(direct, q),
        WorkbenchCommand::Clauses(c) => {
            run_clauses_direct(direct, c, pre_normalized_source, other_live_instances)
        }
        WorkbenchCommand::SpecStatus { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/status", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::SpecSource { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/source", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::SpecCheckout { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/checkout", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::Lifecycle { spec, source, root } => {
            let selector = WorkbenchSpecSelector {
                spec_id: spec.clone(),
                source: source.clone(),
                root: root.clone(),
            };
            let spec_id = resolve_id(&selector)?;
            direct.call(
                &format!("/api/specs/{}/lifecycle", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::LifecycleStatus { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/lifecycle", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::RecommendStatus { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!(
                    "/api/specs/{}/recommend-status",
                    encode_uri_segment(&spec_id)
                ),
                None,
            )
        }
        WorkbenchCommand::Request { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/request", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::LifecycleIssue {
            selector,
            round,
            input: None,
        } => {
            let spec_id = resolve_id(selector)?;
            let suffix = match round {
                Some(r) => format!("?round={}", encode_uri_segment(r)),
                None => String::new(),
            };
            direct.call(
                &format!(
                    "/api/specs/{}/lifecycle-issue{suffix}",
                    encode_uri_segment(&spec_id)
                ),
                None,
            )
        }
        WorkbenchCommand::SpecAdvance(args) => {
            let spec_id = resolve_id(&args.selector)?;
            run_spec_advance_direct(direct, &spec_id, args)
        }
        WorkbenchCommand::ConfirmContent {
            selector,
            scope,
            artifact_digest,
            request_id,
            expected_revision,
        } => {
            let spec_id = resolve_id(selector)?;
            let expected_rev = match expected_revision {
                Some(rev) => *rev,
                None => read_spec_revision(direct, &spec_id)?,
            };
            let payload = json!({
                "expectedRevision": expected_rev,
                "requestId": request_id,
                "action": {
                    "kind": "confirmContent",
                    "specId": spec_id,
                    "scope": scope,
                    "artifactDigest": artifact_digest,
                }
            });
            direct.call("/api/commands", Some(&payload))
        }
        WorkbenchCommand::Respond(r) => {
            let spec_id = resolve_id(&r.selector)?;
            run_respond_direct(direct, &spec_id, r)
        }
        WorkbenchCommand::LedgerExport {
            selector,
            request_id,
            expected_revision,
        } => {
            let spec_id = resolve_id(selector)?;
            let expected_rev = match expected_revision {
                Some(rev) => *rev,
                None => read_spec_revision(direct, &spec_id)?,
            };
            let payload = json!({
                "expectedRevision": expected_rev,
                "requestId": request_id,
                "action": {
                    "kind": "exportSpecLedger",
                    "specId": spec_id,
                }
            });
            direct.call("/api/commands", Some(&payload))
        }
        WorkbenchCommand::LedgerRetry {
            selector,
            request_id,
            expected_revision,
        } => {
            let spec_id = resolve_id(selector)?;
            let req_id = match request_id {
                Some(id) => {
                    if !valid_identifier(id) {
                        return Err(YssError::new(
                            ErrorCode::Argument,
                            "request-id 格式无效（须为字母数字开头的 1~128 位标识）",
                        ));
                    }
                    id.clone()
                }
                None => random_hex_id()?,
            };
            let expected_rev = match expected_revision {
                Some(rev) => *rev,
                None => read_spec_revision(direct, &spec_id)?,
            };
            let payload = json!({
                "expectedRevision": expected_rev,
                "requestId": req_id,
                "action": {
                    "kind": "retryLedgerFlush",
                    "specId": spec_id,
                }
            });
            direct.call("/api/commands", Some(&payload))
        }
        _ => unreachable!("is_direct_http_command matched"),
    }
}

pub(crate) fn execute(
    args: &WorkbenchArgs,
    json: bool,
    cancel: &Cancellation,
    err: &mut dyn Write,
) -> Result<Option<Value>> {
    if json && args.command.is_none() {
        return Err(YssError::new(
            ErrorCode::Argument,
            "持续服务不支持 --json；请使用 workbench snapshot --json",
        ));
    }
    if let Some(command) = &args.command {
        check_retired_or_unsupported(command)?;
        if let WorkbenchCommand::Clauses(c) = command {
            validate_clauses_args(c)?;
        }
    }

    // Pre-validate and normalize --source (+ optional --root) before instance discovery
    let pre_normalized_source = match args.command.as_ref().and_then(command_spec_selector) {
        Some(sel) if sel.source.is_some() => Some(normalize_spec_source_path(
            sel.root.as_deref(),
            sel.source.as_deref().unwrap_or(""),
        )?),
        _ => None,
    };

    let target = resolve_target_workbench(args, pre_normalized_source.as_ref())?;
    let directory = target.directory;
    let initialize = target.initialize;
    let other_live = target.other_live_instances;
    if target.auto_matched_non_default && !json {
        let _ = writeln!(
            err,
            "[yss workbench] 已自动连接运行中的非默认工作台：dataDir={}",
            canonical_string(&directory)
        );
    }

    if let Some(WorkbenchCommand::Bot(action)) = &args.command {
        let direct = match target.connected {
            Some(session) => session,
            None => DirectNodeSession::try_connect(&directory)?.ok_or_else(|| {
                YssError::new(
                    ErrorCode::NotReady,
                    "请先启动对应的常驻工作台，再交办或核对 Bot 任务",
                )
            })?,
        };
        let result = super::bot_cli::execute(&direct, action, cancel)?;
        return Ok(Some(enrich_with_data_dir(
            result,
            direct.data_dir(),
            Some(direct.database_id()),
        )));
    }

    // Fast path: directly attach to an already-running verified Node.js workbench over loopback HTTP,
    // bypassing embedded archive unpack/re-hash and Node CLI subprocess spawn (~15ms vs ~4.7s).
    if let Some(command) = &args.command
        && is_direct_http_command(command)
    {
        let direct_opt = match target.connected {
            Some(d) => Some(d),
            None => DirectNodeSession::try_connect(&directory)?,
        };
        if let Some(direct) = direct_opt {
            let res = execute_direct_http(
                &direct,
                command,
                pre_normalized_source.as_ref(),
                &other_live,
            )
            .map_err(|e| attach_other_instances_hint(e, &other_live))?;
            return Ok(Some(enrich_with_data_dir(
                res,
                direct.data_dir(),
                Some(direct.database_id()),
            )));
        }
        if args.if_running {
            return Err(attach_other_instances_hint(
                YssError::new(
                    ErrorCode::NotReady,
                    "工作台服务未运行（已启用 --if-running，未冷启动）",
                ),
                &other_live,
            ));
        }
        platform_check(cancel)?;
        let runtime = match env::var_os(CANDIDATE_ROOT) {
            Some(path) => Runtime::from_root(PathBuf::from(path))?,
            None => Runtime::embedded(cancel)?,
        };
        let _attachment = runtime.attach_or_start(&directory, args.port, initialize, cancel)?;
        let direct = DirectNodeSession::try_connect(&directory)?.ok_or_else(|| {
            YssError::new(ErrorCode::NotReady, "无法核对刚启动的 Node.js 工作台会话")
        })?;
        let res = execute_direct_http(
            &direct,
            command,
            pre_normalized_source.as_ref(),
            &other_live,
        )
        .map_err(|e| attach_other_instances_hint(e, &other_live))?;
        return Ok(Some(enrich_with_data_dir(
            res,
            direct.data_dir(),
            Some(direct.database_id()),
        )));
    }

    if args.if_running
        && args.command.is_some()
        && target.connected.is_none()
        && DirectNodeSession::try_connect(&directory)?.is_none()
    {
        return Err(attach_other_instances_hint(
            YssError::new(
                ErrorCode::NotReady,
                "工作台服务未运行（已启用 --if-running，未冷启动）",
            ),
            &other_live,
        ));
    }

    platform_check(cancel)?;
    let runtime = match env::var_os(CANDIDATE_ROOT) {
        Some(path) => Runtime::from_root(PathBuf::from(path))?,
        None => Runtime::embedded(cancel)?,
    };
    let Some(command) = &args.command else {
        let attachment = runtime.attach_or_start(&directory, args.port, initialize, cancel)?;
        let link = runtime.call_attached(&attachment, "url", vec![], None, cancel)?;
        let url = link["url"]
            .as_str()
            .filter(|v| v.starts_with("http://127.0.0.1:"))
            .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "无法核对工作台浏览器入口"))?;
        writeln!(
            err,
            "个人 Spec 工作台：{url}\n个人数据：{}",
            attachment.identity.data_dir.display()
        )?;
        if !args.no_open && webbrowser::open(url).is_err() {
            writeln!(err, "无法自动打开浏览器，请复制上方链接。")?;
        }
        if let Some(mut owned) = attachment.owned {
            writeln!(err, "按 Ctrl-C 停止本次启动的服务。")?;
            while cancel.check().is_ok() {
                if let Some(status) = owned.0.try_wait()? {
                    if status.success() {
                        break;
                    }
                    return Err(YssError::new(
                        ErrorCode::NotReady,
                        "Node.js 工作台服务提前退出",
                    ));
                }
                thread::sleep(Duration::from_millis(100));
            }
        }
        return Ok(None);
    };

    // Offline storage administration commands acquire the directory lock directly without booting the HTTP service.
    match command {
        WorkbenchCommand::Adopt {
            backup_dir,
            carry_recovery_required,
        } => {
            let mut flags = vec![
                OsString::from("--backup-dir"),
                crate::fs::absolute(backup_dir)?.into_os_string(),
            ];
            if *carry_recovery_required {
                flags.push("--carry-recovery-required".into());
            }
            return runtime
                .call("adopt", &directory, &flags, None, cancel)
                .map(Some);
        }
        WorkbenchCommand::StorageUpgradeWal { cold_backup } => {
            let flags = vec![
                OsString::from("--cold-backup"),
                crate::fs::absolute(cold_backup)?.into_os_string(),
            ];
            return runtime
                .call("storage-upgrade-wal", &directory, &flags, None, cancel)
                .map(Some);
        }
        WorkbenchCommand::StorageDowngradeDelete => {
            return runtime
                .call("storage-downgrade-delete", &directory, &[], None, cancel)
                .map(Some);
        }
        WorkbenchCommand::DshView { input } => {
            let bytes = read_json_input(input, 256 * 1024)?;
            return runtime
                .call("dsh-view", &directory, &[], Some(bytes), cancel)
                .map(Some);
        }
        WorkbenchCommand::DshProposal { input } => {
            let bytes = read_json_input(input, 256 * 1024)?;
            return runtime
                .call("dsh-proposal", &directory, &[], Some(bytes), cancel)
                .map(Some);
        }
        _ => {}
    }

    // Attach (or start) workbench first so --source can be resolved cleanly for call_attached commands too
    let attachment = runtime.attach_or_start(&directory, args.port, initialize, cancel)?;
    let direct_for_meta = match target.connected {
        Some(d) => Some(d),
        None => DirectNodeSession::try_connect(&attachment.identity.data_dir)?,
    };
    let resolve_attached_spec_id = |selector: &WorkbenchSpecSelector| -> Result<String> {
        if let Some(id) = &selector.spec_id {
            return Ok(id.clone());
        }
        let direct = direct_for_meta.as_ref().ok_or_else(|| {
            YssError::new(ErrorCode::NotReady, "无法连接工作台以解析 --source 路径")
        })?;
        resolve_spec_id_on_session(
            direct,
            selector,
            pre_normalized_source.as_ref(),
            &other_live,
        )
    };

    let mut input = None;
    let (operation, flags) = match command {
        WorkbenchCommand::Snapshot { .. } => ("snapshot", vec![]),
        WorkbenchCommand::ProjectList { .. } => ("project-list", vec![]),
        WorkbenchCommand::SpecSource { selector } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            ("spec-source", vec!["--spec-id".into(), spec_id.into()])
        }
        WorkbenchCommand::SpecStatus { selector } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            ("spec-status", vec!["--spec-id".into(), spec_id.into()])
        }
        WorkbenchCommand::SpecCheckout { selector } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            ("spec-checkout", vec!["--spec-id".into(), spec_id.into()])
        }
        WorkbenchCommand::SpecEdit {
            selector,
            path,
            dry_run,
            request_id,
            authorization,
            dsh_session_id,
        } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            const LIMIT: u64 = 16 * 1024;
            let mut bytes = Vec::new();
            std::io::stdin().take(LIMIT + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > LIMIT
                || bytes.contains(&0)
                || std::str::from_utf8(&bytes).is_err()
            {
                return Err(YssError::new(
                    ErrorCode::InvalidInput,
                    "仅支持不超过 16 KiB 的 UTF-8 文本",
                ));
            }
            input = Some(bytes);
            let mut flags = vec![
                "--spec-id".into(),
                spec_id.into(),
                "--path".into(),
                path.into(),
            ];
            if *dry_run {
                flags.push("--dry-run".into());
            } else if let (Some(id), Some(proof)) = (request_id, authorization) {
                flags.extend([
                    "--request-id".into(),
                    id.into(),
                    "--authorization".into(),
                    proof.into(),
                ]);
            }
            if let Some(id) = dsh_session_id {
                flags.extend([OsString::from("--dsh-session-id"), id.into()]);
            }
            ("spec-edit", flags)
        }
        WorkbenchCommand::SpecEditResolve {
            selector,
            request_id,
            dsh_session_id,
        } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            let mut flags = vec![
                OsString::from("--spec-id"),
                spec_id.into(),
                OsString::from("--request-id"),
                request_id.into(),
            ];
            if let Some(id) = dsh_session_id {
                flags.extend([OsString::from("--dsh-session-id"), id.into()]);
            }
            ("spec-edit-resolve", flags)
        }
        WorkbenchCommand::SpecReview {
            selector,
            request_id,
            spec_digest,
            checkout_digest,
            dsh_session_id,
        } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            let mut flags = vec![
                OsString::from("--spec-id"),
                spec_id.into(),
                OsString::from("--request-id"),
                request_id.into(),
                OsString::from("--spec-digest"),
                spec_digest.into(),
                OsString::from("--checkout-digest"),
                checkout_digest.into(),
            ];
            if let Some(id) = dsh_session_id {
                flags.extend([OsString::from("--dsh-session-id"), id.into()]);
            }
            ("spec-review", flags)
        }
        WorkbenchCommand::SpecRuns {
            selector,
            request_id,
            dsh_session_id,
        } => {
            let spec_id = resolve_attached_spec_id(selector)?;
            let mut flags = vec!["--spec-id".into(), spec_id.into()];
            if let Some(id) = request_id {
                flags.extend([OsString::from("--request-id"), id.into()]);
            }
            if let Some(id) = dsh_session_id {
                flags.extend([OsString::from("--dsh-session-id"), id.into()]);
            }
            ("spec-runs", flags)
        }
        WorkbenchCommand::Queue {
            project,
            request_id,
            include_terminal,
        } => {
            let mut flags = Vec::new();
            if let Some(key) = project {
                flags.extend([OsString::from("--project"), key.into()]);
            }
            if let Some(rid) = request_id {
                flags.extend([OsString::from("--request-id"), rid.into()]);
            }
            if *include_terminal {
                flags.push("--include-terminal".into());
            }
            ("queue", flags)
        }
        WorkbenchCommand::Delivery { delivery_id } => {
            ("delivery", vec!["--delivery-id".into(), delivery_id.into()])
        }
        WorkbenchCommand::Mandates { delivery_id } => {
            ("mandates", vec!["--delivery-id".into(), delivery_id.into()])
        }
        WorkbenchCommand::Mandate { mandate_id } => {
            ("mandate", vec!["--mandate-id".into(), mandate_id.into()])
        }
        WorkbenchCommand::VerifierCapability => ("verifier-capability", vec![]),
        WorkbenchCommand::VerifierCredential { credential_id } => (
            "verifier-credential",
            vec!["--credential-id".into(), credential_id.into()],
        ),
        WorkbenchCommand::DeliveryFrozen {
            delivery_id,
            version_id,
            require_passed,
            patch,
        } => {
            let mut flags = vec![
                "--delivery-id".into(),
                delivery_id.into(),
                "--version-id".into(),
                version_id.into(),
            ];
            if *require_passed {
                flags.push("--require-passed".into());
            }
            if *patch {
                flags.push("--patch".into());
            }
            ("delivery-frozen", flags)
        }
        WorkbenchCommand::Triage { delivery_id } => {
            ("triage", vec!["--delivery-id".into(), delivery_id.into()])
        }
        WorkbenchCommand::Register { root, source, .. } => (
            "register",
            vec![
                "--root".into(),
                crate::fs::absolute(root)?.into_os_string(),
                "--source".into(),
                source.into(),
            ],
        ),
        _ => {
            return Err(YssError::new(
                ErrorCode::NotReady,
                "该命令尚未迁移到 Node.js 工作台候选",
            ));
        }
    };
    let res = runtime
        .call_attached(&attachment, operation, flags, input, cancel)
        .map_err(|e| attach_other_instances_hint(e, &other_live))?;
    let data_dir_str = canonical_string(&attachment.identity.data_dir);
    let db_id = direct_for_meta.as_ref().map(|d| d.database_id());
    Ok(Some(enrich_with_data_dir(res, &data_dir_str, db_id)))
}
