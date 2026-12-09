use crate::{
    bundle::archive::{self, Entry},
    cancel::Cancellation,
    cli::{WorkbenchArgs, WorkbenchCommand},
    error::{ErrorCode, Result, YssError},
    fs::{FileSnapshot, Root},
    model::{FileDescriptor, MAX_ASSET, RelPath, RenderedTree, Sha256},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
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
}

impl Fault {
    fn into_error(self) -> YssError {
        let code = match self.code.as_str() {
            "INVALID_INPUT" | "NOT_FOUND" | "UNSUPPORTED_SECURITY_CONSTRAINT" => {
                ErrorCode::InvalidInput
            }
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
            | "CAPABILITY_UNSUPPORTED" => ErrorCode::NotReady,
            _ => ErrorCode::Io,
        };
        YssError::new(code, self.message)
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
    platform_check(cancel)?;
    let runtime = match env::var_os(CANDIDATE_ROOT) {
        Some(path) => Runtime::from_root(PathBuf::from(path))?,
        None => Runtime::embedded(cancel)?,
    };
    let directory = super::store::resolve_data_dir(args.data_dir.as_deref())?;
    let initialize = args.data_dir.is_none();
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

    let mut input = None;
    let (operation, flags) = match command {
        WorkbenchCommand::Snapshot => ("snapshot", vec![]),
        WorkbenchCommand::ProjectList => ("project-list", vec![]),
        WorkbenchCommand::SpecSource { spec_id } => {
            ("spec-source", vec!["--spec-id".into(), spec_id.into()])
        }
        WorkbenchCommand::SpecStatus { spec_id } => {
            ("spec-status", vec!["--spec-id".into(), spec_id.into()])
        }
        WorkbenchCommand::SpecCheckout { spec_id } => {
            ("spec-checkout", vec!["--spec-id".into(), spec_id.into()])
        }
        WorkbenchCommand::SpecEdit {
            spec_id,
            path,
            dry_run,
            request_id,
            authorization,
            dsh_session_id,
        } => {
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
            spec_id,
            request_id,
            dsh_session_id,
        } => {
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
            spec_id,
            request_id,
            spec_digest,
            checkout_digest,
            dsh_session_id,
        } => {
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
            spec_id,
            request_id,
            dsh_session_id,
        } => {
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
        WorkbenchCommand::Register { root, source } => (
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
    let attachment = runtime.attach_or_start(&directory, args.port, initialize, cancel)?;
    runtime
        .call_attached(&attachment, operation, flags, input, cancel)
        .map(Some)
}
