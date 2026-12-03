//! Serializes attachment and process ownership changes. Readers clone the
//! published view without waiting for the operation holding those resources.
mod config;
mod protocol;
mod service;

pub(crate) use config::{config_file, read_config, save_desktop_file, update_config};
pub(crate) use protocol::{Session, get, get_response, json_response, post};

use crate::{
    EXITING, freeze_and_flush, open_window, random_id, retire_workbench_views, terminal, tools,
    window_placement,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

use config::default_dir;
use protocol::{check_info, read_data_id, read_session};
use service::{Active, AttachmentState, cleanup_staged, stage};

#[derive(Clone)]
pub(crate) struct Connection {
    pub session: Session,
    // A fresh attachment ID is also the local generation, even for the same
    // data directory and service instance on a later connection.
    pub client_id: String,
    pub instance_id: String,
    pub editor_id: String,
    pub data_dir: PathBuf,
    pub data_id: String,
    pub service_version: Option<String>,
    pub owned: bool,
}

impl Connection {
    pub fn kind(&self) -> &'static str {
        if self.owned { "owned" } else { "external" }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    message: &'static str,
    target_dir: Option<PathBuf>,
}

#[derive(Clone, Default)]
pub(crate) struct Snapshot {
    pub connection: Option<Connection>,
    pub verification_pending: bool,
    pub verification_dir: Option<PathBuf>,
    pub progress: Option<Progress>,
    pub message: String,
    pub revision: u64,
}

#[derive(Default)]
pub(crate) struct Connections {
    active: Mutex<Option<Active>>,
    published: Mutex<Snapshot>,
}

impl Connections {
    pub fn published(&self) -> Result<MutexGuard<'_, Snapshot>, String> {
        self.published
            .lock()
            .map_err(|_| "桌面工作台状态不可用".into())
    }

    pub fn snapshot(&self) -> Result<Snapshot, String> {
        Ok(self.published()?.clone())
    }

    pub fn with_current<T>(
        &self,
        run: impl FnOnce(Option<&Connection>) -> Result<T, String>,
    ) -> Result<T, String> {
        let active = self.active.lock().map_err(|_| "桌面工作台状态不可用")?;
        if EXITING.load(Ordering::Acquire) {
            return Err("桌面应用正在退出".into());
        }
        run(active.as_ref().map(|active| &active.connection))
    }

    fn operate<T>(
        &self,
        app: &AppHandle,
        message: &'static str,
        target_dir: Option<PathBuf>,
        run: impl FnOnce(&mut Operation<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut active = self.active.lock().map_err(|_| "桌面工作台状态不可用")?;
        if EXITING.load(Ordering::Acquire) || tools::updating() {
            return Err("桌面应用正在退出或更新本机工具，请稍后重试".into());
        }
        let mut operation = Operation {
            app,
            connections: self,
            active: &mut active,
            target_dir,
        };
        operation.phase(message)?;
        let result = run(&mut operation);
        let mut published = self.published()?;
        operation.copy_connection(&mut published);
        published.progress = None;
        if let Err(error) = &result {
            published.message.clone_from(error);
        }
        published.revision = published.revision.wrapping_add(1);
        result
    }

    fn heartbeat(&self, app: &AppHandle) -> Result<(), String> {
        let Ok(mut active) = self.active.try_lock() else {
            return Ok(());
        };
        if active.is_none() || EXITING.load(Ordering::Acquire) {
            return Ok(());
        }
        let mut op = Operation {
            app,
            connections: self,
            active: &mut active,
            target_dir: None,
        };
        match op.clear_exited() {
            Ok(false) => {}
            result => {
                let mut published = self.published()?;
                published.progress = None;
                if let Err(error) = result {
                    published.message = error;
                }
                published.revision = published.revision.wrapping_add(1);
                return Ok(());
            }
        }
        let current = op.active.as_mut().expect("connection present");
        if !matches!(
            current.attachment,
            AttachmentState::Confirmed | AttachmentState::Unavailable
        ) {
            return Ok(());
        }
        let mut message = match current.renew() {
            Ok(()) => "工作台已连接".into(),
            Err(error) => format!("工作台连接待核对。{error}"),
        };
        if matches!(
            current.attachment,
            AttachmentState::Unavailable | AttachmentState::Expired
        ) && let Ok(info) = current.confirm_instance()
            && current.became_external(&info)
        {
            message = match current.renew() {
                Ok(()) => "工作台已转为外部服务，退出桌面时将保留服务及其作业".into(),
                Err(error) => format!("工作台已转为外部服务，连接待核对。{error}"),
            };
        }
        let published = self.published()?;
        let changed = current.attachment != AttachmentState::Confirmed
            || published.verification_pending
            || published
                .connection
                .as_ref()
                .is_some_and(|previous| previous.owned != current.connection.owned);
        drop(published);
        if changed {
            op.publish(&message)?;
        }
        Ok(())
    }
}

struct Operation<'a> {
    app: &'a AppHandle,
    connections: &'a Connections,
    active: &'a mut Option<Active>,
    target_dir: Option<PathBuf>,
}

impl Operation<'_> {
    fn phase(&self, message: &'static str) -> Result<(), String> {
        let mut published = self.connections.published()?;
        self.copy_connection(&mut published);
        published.progress = Some(Progress {
            message,
            target_dir: self.target_dir.clone(),
        });
        published.revision = published.revision.wrapping_add(1);
        Ok(())
    }

    fn copy_connection(&self, published: &mut Snapshot) {
        published.connection = self.active.as_ref().map(|active| active.connection.clone());
        published.verification_pending = self
            .active
            .as_ref()
            .is_some_and(|active| active.attachment != AttachmentState::Confirmed);
    }

    fn publish(&self, message: &str) -> Result<(), String> {
        let mut published = self.connections.published()?;
        self.copy_connection(&mut published);
        published.message = message.into();
        published.revision = published.revision.wrapping_add(1);
        Ok(())
    }

    fn note_uncertain_candidate(&self, directory: &Path) -> Result<(), String> {
        let mut published = self.connections.published()?;
        published.verification_dir = Some(directory.to_path_buf());
        published.revision = published.revision.wrapping_add(1);
        Ok(())
    }

    fn clear_exited(&mut self) -> Result<bool, String> {
        let Some(active) = self.active.as_mut() else {
            return Ok(false);
        };
        if !active.exited()? && !replaced(active) {
            return Ok(false);
        }
        active.attachment = AttachmentState::ShutdownPending;
        self.phase("工作台服务已退出，正在回收原终端")?;
        terminal::shutdown(self.app)?;
        *self.active = None;
        self.publish("工作台服务已退出，请重新连接")?;
        retire_workbench_views(self.app)?;
        Ok(true)
    }

    fn retire(&mut self) -> Result<(), String> {
        if self.clear_exited()? {
            return Ok(());
        }
        let active = self.active.as_mut().ok_or("工作台连接已中断")?;
        let info = active.confirm_instance()?;
        active.became_external(&info);
        if active.owned.is_some() {
            active.verify_owner()?;
            let lease = active.acquire_lease()?;
            terminal::shutdown(self.app)?;
            active.shutdown(lease)?;
        } else {
            active.verify_release_order()?;
            terminal::shutdown(self.app)?;
            active.detach()?;
        }
        *self.active = None;
        self.publish("原工作台连接已解除")?;
        retire_workbench_views(self.app)
    }

    fn candidate_error(&self, mut active: Active, error: String) -> String {
        if cleanup_staged(&mut active) {
            return error;
        }
        let _ = self.note_uncertain_candidate(&active.connection.data_dir);
        format!("{error}；尝试连接的工作台释放结果待核对，请从该服务的原入口检查")
    }

    fn reopen(&mut self, visible: bool) -> Result<(), String> {
        let current = self.active.as_mut().expect("same directory");
        let info = match current.confirm_instance() {
            Ok(info) => info,
            Err(error) => {
                if current.attachment == AttachmentState::Confirmed {
                    current.attachment = AttachmentState::Unavailable;
                }
                return Err(format!("{error}。当前页面已保留，可返回核对未保存的内容"));
            }
        };
        current.became_external(&info);
        if current.attachment != AttachmentState::Expired
            && let Err(error) = current.renew()
            && current.attachment != AttachmentState::Expired
        {
            return Err(error);
        }
        if current.attachment == AttachmentState::Expired {
            self.phase("原连接已失效，正在保存草稿并重新附接")?;
            let current = self.active.as_mut().expect("same directory");
            let _freeze = freeze_and_flush(self.app, &current.connection)?;
            terminal::shutdown(self.app)?;
            if let Err(error) = current.reattach(info) {
                if error.unknown {
                    let directory = current.connection.data_dir.clone();
                    self.note_uncertain_candidate(&directory)?;
                }
                return Err(error.message);
            }
            if let Err(error) = retire_workbench_views(self.app) {
                // Without a retired view the old generation cannot safely
                // serve new navigation or terminal commands.
                let candidate = self.active.take().expect("reattached");
                return Err(self.candidate_error(candidate, error));
            }
        }
        let connection = self
            .active
            .as_ref()
            .expect("same directory")
            .connection
            .clone();
        self.publish("工作台已连接")?;
        let opened = open_window(self.app, &connection, visible);
        terminal::connection_changed(self.app);
        opened
    }

    fn connect(&mut self, requested: Option<PathBuf>, visible: bool) -> Result<(), String> {
        self.clear_exited()?;
        let config = read_config()?;
        let remembered = config.last_data_dir.is_some();
        let dir = requested
            .clone()
            .or(config.last_data_dir)
            .map_or_else(default_dir, Ok)?;
        self.target_dir = Some(dir.clone());
        self.phase("正在检查数据目录和现有服务")?;
        if !dir.is_absolute() {
            return Err("数据目录必须是绝对路径".into());
        }
        let exists = dir.is_dir();
        if !exists && (remembered || requested.is_some()) {
            return Err("所选工作台目录不可用，请重试或选择已有目录".into());
        }
        if requested.is_some()
            && (!dir.join("state.json").is_file() || !dir.join("workbench.sqlite3").is_file())
        {
            return Err("请选择已有的有效工作台数据目录".into());
        }
        let canonical = if exists {
            fs::canonicalize(&dir).map_err(|_| "无法打开数据目录")?
        } else {
            dir.clone()
        };
        let initial_root = if exists {
            Some(
                yss::fs::Root::open(&canonical)
                    .map_err(|_| "工作台数据目录不安全或不可访问")?
                    .identity,
            )
        } else {
            None
        };
        if exists && requested.is_none() {
            // An older installation may have remembered the path before
            // first launch, without Windows' canonical prefix.
            let expected_root = config
                .data_roots
                .get(&canonical)
                .or_else(|| config.data_roots.get(&dir));
            let expected_data_id = config
                .data_ids
                .get(&canonical)
                .or_else(|| config.data_ids.get(&dir));
            if remembered && expected_root.is_none() && expected_data_id.is_none() {
                return Err("无法确认先前工作台目录身份，请选择已有目录以继续".into());
            }
            if expected_root.is_some_and(|expected| initial_root.as_ref() != Some(expected))
                || expected_data_id.is_some_and(|expected| {
                    read_data_id(&canonical).map_or(true, |actual| &actual != expected)
                })
            {
                return Err("工作台数据目录身份已变化，请核对后重新选择".into());
            }
        }
        if let Some(active) = self
            .active
            .as_ref()
            .filter(|active| active.connection.data_dir == canonical)
        {
            match active.attachment {
                AttachmentState::DetachUnknown | AttachmentState::ShutdownPending => {
                    self.phase("正在核对原工作台的释放结果")?;
                    self.retire()?;
                }
                _ => return self.reopen(visible),
            }
        }
        let editor_id = match config
            .editors
            .get(&canonical)
            .or_else(|| config.editors.get(&dir))
        {
            Some(id)
                if id.len() == 32
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()) =>
            {
                id.clone()
            }
            _ => random_id()?,
        };
        self.phase("正在握手并核对目标服务的身份")?;
        let (mut candidate, root) =
            match stage(&canonical, editor_id, initial_root.as_ref(), || {
                let _ = self.phase("正在启动随包工作台服务并等待握手");
            }) {
                Ok(staged) => staged,
                Err(error) => {
                    if error.unknown {
                        self.note_uncertain_candidate(&canonical)?;
                        return Err(format!("连接结果待核对。{}", error.message));
                    }
                    return Err(error.message);
                }
            };
        let publish = (|| {
            if let Some(current) = self.active.as_ref() {
                self.phase("正在保存原工作台草稿")?;
                let _freeze = freeze_and_flush(self.app, &current.connection)?;
                self.phase("正在回收原终端并解除原服务连接")?;
                self.retire()?;
            } else {
                retire_workbench_views(self.app)?;
            }
            self.phase("正在确认目标服务并保存桌面设置")?;
            root.revalidate()
                .map_err(|_| "工作台目录身份发生变化，请重新选择")?;
            candidate.confirm_instance()?;
            candidate.renew()?;
            update_config(|config| {
                let connection = &candidate.connection;
                let dir = &connection.data_dir;
                config.last_data_dir = Some(dir.clone());
                config
                    .editors
                    .insert(dir.clone(), connection.editor_id.clone());
                config
                    .data_ids
                    .insert(dir.clone(), connection.data_id.clone());
                config.data_roots.insert(dir.clone(), root.identity);
            })
        })();
        if let Err(error) = publish {
            return Err(self.candidate_error(candidate, error));
        }
        let connection = candidate.connection.clone();
        *self.active = Some(candidate);
        self.publish("工作台已连接")?;
        let opened = open_window(self.app, &connection, visible);
        terminal::connection_changed(self.app);
        opened
    }
}

fn replaced(active: &Active) -> bool {
    if active.owned.is_some() {
        return false;
    }
    let Ok(Some(session)) = read_session(&active.connection.data_dir) else {
        return false;
    };
    session != active.connection.session
        && session.root == active.connection.session.root
        && check_info(&session).is_ok_and(|info| {
            info.data_id == active.connection.data_id
                && info.instance_id != active.connection.instance_id
        })
}

pub(crate) fn connect(
    app: &AppHandle,
    requested: Option<PathBuf>,
    visible: bool,
) -> Result<(), String> {
    app.state::<Connections>()
        .operate(app, "正在准备连接工作台", requested.clone(), |op| {
            op.connect(requested, visible)
        })
}

pub(crate) fn refresh_service(app: &AppHandle) -> Result<(), String> {
    app.state::<Connections>()
        .operate(app, "正在刷新工作台服务", None, |op| {
            let current = op.active.as_ref().ok_or("请先连接工作台")?;
            if current.owned.is_none() {
                return Err("请由外部服务所有者刷新后重新检测".into());
            }
            let _freeze = freeze_and_flush(app, &current.connection)?;
            op.retire()?;
            drop(_freeze);
            op.connect(None, false)
        })
}

pub(crate) fn stop_for_tool_update<T>(
    app: &AppHandle,
    generation: &str,
    begin_maintenance: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    app.state::<Connections>().operate(
        app,
        "正在协调工作台，准备更新本机工具",
        None,
        |op| {
            let current = op
                .active
                .as_ref()
                .filter(|active| {
                    active.owned.is_some() && active.connection.client_id == generation
                })
                .ok_or("工作台连接已变化，请重新检查版本")?;
            let maintenance = begin_maintenance()?;
            let _freeze = freeze_and_flush(app, &current.connection)?;
            op.retire()?;
            op.publish("本机工具更新中，工作台服务已协调停止")?;
            Ok(maintenance)
        },
    )
}

pub(crate) fn install_update(
    app: &AppHandle,
    generation: &str,
    install: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    app.state::<Connections>().operate(
        app,
        "正在协调工作台，准备安装桌面更新",
        None,
        |op| {
            let current = op
                .active
                .as_ref()
                .filter(|active| active.connection.client_id == generation)
                .ok_or("工作台连接已变化，请重新检查活动作业后安装更新")?;
            let _freeze = freeze_and_flush(app, &current.connection)?;
            if current.owned.is_some() {
                op.retire()?;
                install()?;
            } else {
                let active = op.active.as_mut().expect("current");
                let lease = active.acquire_lease()?;
                terminal::shutdown(app)?;
                lease.ensure_current()?;
                // Windows starts the installer and then exits this process. In
                // that case the external service's lease releases via its TTL.
                if let Some(window) = app.get_window("workbench") {
                    window_placement::save(&window);
                }
                install()?;
                drop(lease);
                if let Err(error) = active.detach() {
                    op.publish(&error)?;
                } else {
                    *op.active = None;
                }
            }
            EXITING.store(true, Ordering::Release);
            Ok(())
        },
    )?;
    app.restart()
}

pub(crate) fn exit(app: &AppHandle, stop_jobs_requested: bool) -> Result<(), String> {
    if EXITING.load(Ordering::Acquire) {
        return Ok(());
    }
    app.state::<Connections>()
        .operate(app, "正在准备退出桌面应用", None, |op| {
            op.clear_exited()?;
            let _freeze = if let Some(current) = op.active.as_mut() {
                if stop_jobs_requested {
                    if current.owned.is_none() {
                        return Err("外部工作台的作业请从原入口处理，可单独退出桌面应用".into());
                    }
                    current.verify_owner()?;
                }
                op.phase("正在保存工作台草稿")?;
                let current = op.active.as_ref().expect("current");
                let freeze = freeze_and_flush(app, &current.connection)?;
                if stop_jobs_requested {
                    op.phase("正在暂停队列并停止活动作业")?;
                    stop_jobs(&current.connection)?;
                }
                if let Some(window) = app.get_window("workbench") {
                    window_placement::save(&window);
                }
                op.phase("正在回收终端并解除服务连接")?;
                op.retire()?;
                Some(freeze)
            } else {
                terminal::shutdown(app)?;
                None
            };
            EXITING.store(true, Ordering::Release);
            Ok(())
        })?;
    app.exit(0);
    Ok(())
}

pub(crate) fn heartbeat(app: AppHandle) {
    loop {
        thread::sleep(Duration::from_secs(20));
        let _ = app.state::<Connections>().heartbeat(&app);
    }
}

fn stop_jobs(conn: &Connection) -> Result<(), String> {
    post(
        &conn.session,
        "/api/desktop/pause-queues",
        json!({"clientId":conn.client_id}),
    )?;
    let jobs = get(&conn.session, "/api/jobs")?;
    let jobs = jobs.as_array().ok_or("工作台作业列表无效")?;
    for job in jobs {
        let status = job.get("status").and_then(Value::as_str).unwrap_or("");
        if matches!(
            status,
            "completed" | "failed" | "canceled" | "interrupted" | "recoveryRequired"
        ) {
            continue;
        }
        let id = job
            .get("id")
            .and_then(Value::as_str)
            .ok_or("工作台作业标识无效")?;
        if id.is_empty() || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("工作台作业标识无效".into());
        }
        post(&conn.session, &format!("/api/jobs/{id}/cancel"), json!({}))?;
    }
    let until = Instant::now() + Duration::from_secs(15);
    while Instant::now() < until {
        let jobs = get(&conn.session, "/api/jobs")?;
        let jobs = jobs.as_array().ok_or("工作台作业列表无效")?;
        if jobs.iter().all(|job| {
            matches!(
                job.get("status").and_then(Value::as_str),
                Some("completed" | "failed" | "canceled" | "interrupted" | "recoveryRequired")
            )
        }) {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err("作业仍在停止，请稍后重试；未强制终止服务".into())
}
