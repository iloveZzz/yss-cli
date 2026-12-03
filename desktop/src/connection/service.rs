use super::{
    Connection, Session,
    protocol::{NO_LOCAL_LISTENER, WriteError, check_info, read_data_id, read_session, write},
};
use crate::random_id;
use serde_json::{Value, json};
use sha2::Digest;
use std::{
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use yss::{
    fs::Root,
    workbench::desktop_protocol::{ATTACHMENT_RENEW, DesktopInfo, RenewAttachment},
};

#[derive(PartialEq, Eq)]
pub(super) enum AttachmentState {
    Confirmed,
    Unavailable,
    Expired,
    LegacyRenewalUnknown,
    DetachUnknown,
    ShutdownPending,
}

pub(super) struct Active {
    pub connection: Connection,
    pub owned: Option<OwnedService>,
    pub attachment: AttachmentState,
    supports_renew: bool,
}

impl Active {
    pub fn confirm_instance(&self) -> Result<DesktopInfo, String> {
        let info = check_info(&self.connection.session)?;
        if info.instance_id != self.connection.instance_id
            || info.data_id != self.connection.data_id
        {
            return Err("工作台实例或存储身份已变化，请重新连接".into());
        }
        Ok(info)
    }

    fn owner(&self) -> Option<&str> {
        self.owned.as_ref().map(|owned| owned.nonce.as_str())
    }

    pub fn verify_owner(&mut self) -> Result<(), String> {
        let info = self.confirm_instance()?;
        let owned = self.owned.as_mut().ok_or("不能关闭外部工作台服务")?;
        if !owner_matches(&info, &owned.nonce) || owned.exited()? {
            return Err("无法确认当前工作台服务所有权，请重新连接".into());
        }
        Ok(())
    }

    pub fn renew(&mut self) -> Result<(), String> {
        let connection = &self.connection;
        match self.attachment {
            AttachmentState::LegacyRenewalUnknown => return Err(legacy_unknown()),
            AttachmentState::Expired => return Err("工作台连接已失效，请重新连接".into()),
            AttachmentState::DetachUnknown | AttachmentState::ShutdownPending => {
                return Err("工作台释放结果待核对，请重试原操作".into());
            }
            AttachmentState::Confirmed | AttachmentState::Unavailable => {}
        }
        let renewed = if self.supports_renew {
            let request = RenewAttachment {
                client_id: connection.client_id.clone(),
                instance_id: connection.instance_id.clone(),
                managed_owner: self.owner().map(str::to_owned),
            };
            write(&connection.session, "/api/desktop/renew", &request)
        } else {
            write(
                &connection.session,
                "/api/desktop/attach",
                &json!({"clientId": connection.client_id, "managedOwner": self.owner()}),
            )
        };
        let renewed = renewed.and_then(|value| {
            let value = confirm(value, "attached")?;
            if self.owned.is_some() && value.get("owner").and_then(Value::as_bool) != Some(true) {
                return Err("无法确认工作台服务所有权，请重新连接".to_owned().into());
            }
            Ok(value)
        });
        match renewed {
            Ok(_) => {
                self.attachment = AttachmentState::Confirmed;
                Ok(())
            }
            Err(error) if error.unknown && !self.supports_renew => {
                self.attachment = AttachmentState::LegacyRenewalUnknown;
                Err(legacy_unknown())
            }
            Err(error) => {
                self.attachment = if error.attachment_expired {
                    AttachmentState::Expired
                } else {
                    AttachmentState::Unavailable
                };
                Err(error.message)
            }
        }
    }

    pub fn reattach(&mut self, info: DesktopInfo) -> Result<(), WriteError> {
        self.became_external(&info);
        if self.owned.is_some() {
            self.verify_owner()?;
        }
        let mut active = attach(
            self.connection.session.clone(),
            info,
            self.connection.data_dir.clone(),
            self.connection.editor_id.clone(),
            self.owner(),
        )?;
        active.owned = self.owned.take();
        *self = active;
        Ok(())
    }

    pub fn verify_release_order(&self) -> Result<(), String> {
        if self.attachment == AttachmentState::LegacyRenewalUnknown {
            Err(legacy_unknown())
        } else {
            Ok(())
        }
    }

    pub fn detach(&mut self) -> Result<(), String> {
        self.verify_release_order()?;
        let result = write(
            &self.connection.session,
            "/api/desktop/detach",
            &json!({"clientId": self.connection.client_id}),
        )
        .and_then(|value| confirm(value, "detached"));
        match result {
            Ok(_) => Ok(()),
            Err(error) if error.unknown || self.attachment == AttachmentState::DetachUnknown => {
                self.attachment = AttachmentState::DetachUnknown;
                Err(format!(
                    "原工作台解除结果待核对，请重试解除。{}",
                    error.message
                ))
            }
            Err(error) => Err(error.message),
        }
    }

    pub fn acquire_lease(&mut self) -> Result<DesktopLease, String> {
        // A legacy request may still arrive after a lost response. The owned
        // process may be stopped with a confirmed lease, but sending another
        // legacy attach cannot establish the order of the outstanding writes.
        if !matches!(
            self.attachment,
            AttachmentState::LegacyRenewalUnknown | AttachmentState::ShutdownPending
        ) {
            self.renew()?;
        } else if self.owned.is_none() {
            return Err(legacy_unknown());
        }
        DesktopLease::acquire(&self.connection)
    }

    pub fn shutdown(&mut self, lease: DesktopLease) -> Result<(), String> {
        self.verify_owner()?;
        let result = lease.request_shutdown(self.owner().expect("verified owner"));
        if !result.as_ref().is_err_and(|error| !error.unknown) {
            self.attachment = AttachmentState::ShutdownPending;
            if self.wait_for_exit(Duration::from_secs(10))? {
                return Ok(());
            }
            return Err("工作台停止结果待核对，请稍后重试".into());
        }
        result.map_err(|error| error.message)
    }

    pub fn exited(&mut self) -> Result<bool, String> {
        self.owned.as_mut().map_or(Ok(false), OwnedService::exited)
    }

    fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, String> {
        let Some(owned) = self.owned.as_mut() else {
            return Ok(false);
        };
        owned.wait_for_exit(timeout)
    }

    pub fn became_external(&mut self, info: &DesktopInfo) -> bool {
        if self.owned.is_some() && !info.managed {
            self.owned = None;
            self.connection.owned = false;
            true
        } else {
            false
        }
    }
}

fn legacy_unknown() -> String {
    "旧版工作台的续期结果待核对。请从原入口核对该服务，确认原实例退出后再重新连接。".into()
}

fn confirm(value: Value, field: &str) -> Result<Value, WriteError> {
    if value.get(field).and_then(Value::as_bool) == Some(true) {
        Ok(value)
    } else {
        Err(WriteError {
            message: "工作台未返回有效确认".into(),
            unknown: true,
            attachment_expired: false,
        })
    }
}

pub(super) struct DesktopLease {
    session: Session,
    client_id: String,
    id: String,
    deadline: Instant,
    shutdown_requested: bool,
}

impl DesktopLease {
    fn acquire(conn: &Connection) -> Result<Self, String> {
        let requested_at = Instant::now();
        let lease = write(
            &conn.session,
            "/api/desktop/quiesce",
            &json!({"clientId": conn.client_id}),
        )
        .map_err(|error| {
            if error.unknown {
                format!(
                    "工作台协调租约结果待核对，租约会自动释放。{}",
                    error.message
                )
            } else {
                error.message
            }
        })?;
        let id = lease
            .get("leaseId")
            .and_then(Value::as_str)
            .ok_or("工作台未返回有效协调租约")?;
        let seconds = lease
            .get("ttlSeconds")
            .and_then(Value::as_u64)
            .filter(|ttl| *ttl > 0 && *ttl <= 300)
            .ok_or("工作台未返回有效协调租约期限")?;
        Ok(Self {
            session: conn.session.clone(),
            client_id: conn.client_id.clone(),
            id: id.to_owned(),
            deadline: requested_at + Duration::from_secs(seconds),
            shutdown_requested: false,
        })
    }

    pub fn ensure_current(&self) -> Result<(), String> {
        if Instant::now() >= self.deadline {
            return Err("工作台协调租约已到期，请重新核对作业".into());
        }
        Ok(())
    }

    fn request_shutdown(mut self, managed_owner: &str) -> Result<(), WriteError> {
        self.ensure_current()?;
        let result = write(
            &self.session,
            "/api/desktop/shutdown",
            &json!({"clientId": self.client_id, "leaseId": self.id, "managedOwner": managed_owner}),
        )
        .and_then(|value| confirm(value, "stopping"));
        self.shutdown_requested = !result.as_ref().is_err_and(|error| !error.unknown);
        result.map(|_| ())
    }
}

impl Drop for DesktopLease {
    fn drop(&mut self) {
        if !self.shutdown_requested {
            let _ = write(
                &self.session,
                "/api/desktop/release",
                &json!({"clientId": self.client_id, "leaseId": self.id}),
            );
        }
    }
}

pub(super) struct OwnedService {
    child: Child,
    nonce: String,
}

impl OwnedService {
    fn exited(&mut self) -> Result<bool, String> {
        self.child
            .try_wait()
            .map(|status| status.is_some())
            .map_err(|_| "无法核对工作台进程状态".into())
    }

    fn wait_for_exit(&mut self, timeout: Duration) -> Result<bool, String> {
        let until = Instant::now() + timeout;
        while !self.exited()? {
            if Instant::now() >= until {
                return Ok(false);
            }
            thread::sleep(Duration::from_millis(100));
        }
        Ok(true)
    }

    fn start(data_dir: &Path) -> Result<Self, String> {
        let nonce = random_id()?;
        let mut command = Command::new(sidecar_path()?);
        #[cfg(target_os = "macos")]
        yss::workbench::process::host::apply_macos_login_environment(&mut command);
        #[cfg(windows)]
        yss::workbench::process::apply_windows_user_path(&mut command);
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        for tool in [
            yss::workbench::managed_tools::Tool::Gh,
            yss::workbench::managed_tools::Tool::Glab,
        ] {
            command.env_remove(tool.environment());
            if let Ok(Some(install)) = yss::workbench::managed_tools::inspect(tool) {
                command.env(tool.environment(), install.path);
            }
        }
        command
            .args(["workbench", "--no-open", "--port", "0", "--data-dir"])
            .arg(data_dir)
            .env("YSS_DESKTOP_MANAGED", "1")
            .env("YSS_DESKTOP_INSTANCE", &nonce)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000);
        }
        let child = command.spawn().map_err(|_| "无法启动工作台服务")?;
        Ok(Self { child, nonce })
    }
}

fn sidecar_path() -> Result<PathBuf, String> {
    let current = std::env::current_exe().map_err(|_| "无法确定桌面程序位置")?;
    let name = if cfg!(windows) { "yss.exe" } else { "yss" };
    let path = current.parent().ok_or("桌面程序位置无效")?.join(name);
    if path.is_file() {
        return Ok(path);
    }
    #[cfg(debug_assertions)]
    {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!(
                "yss-{}{}",
                env!("YSS_DESKTOP_TARGET"),
                if cfg!(windows) { ".exe" } else { "" }
            ));
        if path.is_file() {
            return Ok(path);
        }
    }
    Err("桌面应用缺少工作台服务程序".into())
}

fn owner_matches(info: &DesktopInfo, owner: &str) -> bool {
    let expected = sha2::Sha256::digest(
        format!("yss-desktop-owner/1:{owner}:{}", info.instance_id).as_bytes(),
    );
    let expected: String = expected.iter().map(|byte| format!("{byte:02x}")).collect();
    info.managed
        && info.managed_owner_proof.as_ref().is_some_and(|actual| {
            actual.len() == expected.len()
                && bool::from(actual.as_bytes().ct_eq(expected.as_bytes()))
        })
}

fn live_info(directory: &Path) -> Result<Option<(Session, DesktopInfo)>, String> {
    let Some(session) = read_session(directory)? else {
        return Ok(None);
    };
    match check_info(&session) {
        Ok(info) => Ok(Some((session, info))),
        Err(error) if error == NO_LOCAL_LISTENER => Ok(None),
        Err(error) => Err(error),
    }
}

fn attach(
    session: Session,
    info: DesktopInfo,
    data_dir: PathBuf,
    editor_id: String,
    owner: Option<&str>,
) -> Result<Active, WriteError> {
    let client_id = random_id()?;
    let supports_renew = info.supports(ATTACHMENT_RENEW);
    let response = write(
        &session,
        "/api/desktop/attach",
        &json!({"clientId": client_id, "managedOwner": owner}),
    )
    .and_then(|value| confirm(value, "attached"))?;
    if owner.is_some() && response.get("owner").and_then(Value::as_bool) != Some(true) {
        return Err(WriteError {
            message: "工作台未确认本次桌面进程所有权".into(),
            unknown: true,
            attachment_expired: false,
        });
    }
    Ok(Active {
        connection: Connection {
            session,
            client_id,
            editor_id,
            data_dir,
            instance_id: info.instance_id,
            data_id: info.data_id,
            service_version: info.build.and_then(|build| build.version),
            owned: owner.is_some(),
        },
        owned: None,
        attachment: AttachmentState::Confirmed,
        supports_renew,
    })
}

pub(super) fn stage(
    directory: &Path,
    editor_id: String,
    initial_root: Option<&yss::fs::RootIdentity>,
    mut service_starting: impl FnMut(),
) -> Result<(Active, Root), WriteError> {
    let initial = live_info(directory)?;
    let mut owned = if initial.is_none() {
        service_starting();
        Some(OwnedService::start(directory)?)
    } else {
        None
    };
    let attempt = (|| -> Result<(Active, Root), WriteError> {
        let (session, info) = if let Some(initial) = initial {
            initial
        } else {
            let until = Instant::now() + Duration::from_secs(15);
            loop {
                if let Some(result) = live_info(directory)? {
                    break result;
                }
                if Instant::now() >= until {
                    return Err("工作台未能就绪；请检查已有服务或重试".to_owned().into());
                }
                thread::sleep(Duration::from_millis(250));
            }
        };
        let connected_dir = std::fs::canonicalize(directory)
            .map_err(|_| "工作台数据目录不安全或不可访问".to_owned())?;
        let root =
            Root::open(&connected_dir).map_err(|_| "工作台数据目录不安全或不可访问".to_owned())?;
        if session.root.as_ref() != Some(&root.identity)
            || initial_root.is_some_and(|id| id != &root.identity)
        {
            return Err("工作台目录身份发生变化，请重新选择".to_owned().into());
        }
        if info.data_id != read_data_id(directory)? {
            return Err("工作台服务与所选数据目录不一致".to_owned().into());
        }
        if let Some(process) = owned.as_mut() {
            if !owner_matches(&info, &process.nonce) {
                if !process.wait_for_exit(Duration::from_secs(2))? {
                    return Err("检测到其他工作台，但本次启动进程状态未知".to_owned().into());
                }
                owned = None;
            } else if process.exited()? {
                return Err("随包工作台服务已经退出，请重试".to_owned().into());
            }
        }
        let mut active = attach(
            session,
            info,
            connected_dir,
            editor_id,
            owned.as_ref().map(|process| process.nonce.as_str()),
        )?;
        active.owned = owned.take();
        Ok((active, root))
    })();
    match attempt {
        Ok(active) => Ok(active),
        Err(mut error) => {
            if let Some(process) = owned
                && !cleanup_failed_spawn(process, directory)
            {
                error.unknown = true;
                error.message += "；启动进程状态待核对，已保留进程，请检查工作台";
            }
            Err(error)
        }
    }
}

// Reclaim a candidate only after authenticating our exact sidecar and obtaining
// a lease. No fallback can kill a process or cancel work by its PID.
fn cleanup_failed_spawn(mut owned: OwnedService, data_dir: &Path) -> bool {
    if owned.exited() == Ok(true) {
        return true;
    }
    let Ok(Some((session, info))) = live_info(data_dir) else {
        return false;
    };
    if !owner_matches(&info, &owned.nonce)
        || !read_data_id(data_dir).is_ok_and(|id| id == info.data_id)
    {
        return false;
    }
    let Ok(mut active) = attach(
        session,
        info,
        data_dir.to_path_buf(),
        String::new(),
        Some(&owned.nonce),
    ) else {
        return owned.exited() == Ok(true);
    };
    active.owned = Some(owned);
    cleanup_staged(&mut active)
}

pub(super) fn cleanup_staged(active: &mut Active) -> bool {
    if active.owned.is_none() {
        return active.detach().is_ok();
    }
    if active.exited() == Ok(true) {
        return true;
    }
    if active.verify_owner().is_ok()
        && let Ok(lease) = DesktopLease::acquire(&active.connection)
        && active.shutdown(lease).is_ok()
    {
        return true;
    }
    active.exited() == Ok(true)
}
