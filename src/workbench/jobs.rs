use super::{
    agent::AgentHost, agent_scope::ContinuationSource, process, sources::now, sqlite::EventWrite,
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, Ordering},
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobRecord {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_spec_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) agent_host: Option<AgentHost>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_selection: Option<Value>,
    // Persisted before writing the native prompt and cleared by authoritative settlement.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub agent_dispatch_uncertain: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) agent_handoff_source: Option<ContinuationSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff_submitted: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) quality_work: Option<super::quality_loop::Work>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pi_phase: Option<PiPhase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pi_phase_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) local_project_task: Option<LocalProjectTask>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) bot: Option<super::bots::Round>,
    pub request_id: String,
    pub roots: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) home_dismissed_for: Option<String>,
    pub result: Option<Value>,
    pub error: Option<Value>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PiPhase {
    VerifyScope,
    CheckRuntime,
    PrepareWorkspace,
    PromptAccepted,
    FinalizeArtifacts,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum LocalProjectAction {
    Test,
    Build,
}

impl LocalProjectAction {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Test => "test",
            Self::Build => "build",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LocalProjectTask {
    pub run_id: String,
    pub source_job_id: String,
    pub project_id: String,
    pub directory: String,
    pub action: LocalProjectAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_checkout: Option<LocalProjectCheckout>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct LocalProjectCheckout {
    pub root_path: String,
    pub head: String,
    pub branch: Option<String>,
}

pub(super) struct JobFailure {
    pub error: YssError,
    pub result: Option<Value>,
}

impl From<YssError> for JobFailure {
    fn from(error: YssError) -> Self {
        Self {
            error,
            result: None,
        }
    }
}

impl JobRecord {
    fn pi_phase_payload(&self) -> Option<Value> {
        Some(json!({"phase": self.pi_phase?, "at": self.pi_phase_at.as_deref()?}))
    }

    pub(super) fn session_run_id(&self) -> Option<&str> {
        self.agent_run_id.as_deref().or_else(|| {
            self.local_project_task
                .as_ref()
                .map(|task| task.run_id.as_str())
        })
    }

    pub fn terminal(&self) -> bool {
        matches!(
            self.status.as_str(),
            "completed" | "failed" | "canceled" | "interrupted" | "recoveryRequired"
        )
    }

    pub(super) fn can_dismiss_from_home(&self) -> bool {
        matches!(self.status.as_str(), "failed" | "recoveryRequired")
    }

    pub(super) fn interrupt(&mut self, recovery: Option<YssError>) {
        if let Some(error) =
            recovery.or_else(|| self.agent_dispatch_uncertain.then(agent_dispatch_error))
        {
            self.status = "recoveryRequired".into();
            self.error = serde_json::to_value(error).ok();
        } else {
            self.status = "interrupted".into();
        }
        self.updated_at = now();
    }

    fn persist_event(&self, store: &mut Store, kind: &str, payload: &Value) -> Result<()> {
        store.put_record_with_event(
            "job",
            &self.id,
            self,
            Some(EventWrite {
                job_id: &self.id,
                kind,
                payload,
            }),
        )
    }
}

pub(super) const DELETED_REQUEST: &str = "deletedJobRequest";
pub(super) const DELIVERY_REQUEST: &str = "botDeliveryRequest";

pub(super) fn ensure_request_not_deleted(store: &mut Store, id: &str) -> Result<()> {
    if store.record::<bool>(DELETED_REQUEST, id)?.is_some() {
        return Err(
            YssError::new(ErrorCode::Conflict, "该执行记录已删除").context("httpStatus", 410)
        );
    }
    Ok(())
}

fn check_local_request_available(store: &mut Store, id: &str) -> Result<()> {
    if store.has_record("jobRequest", id)?
        || store.has_record("mutationReceipt", id)?
        || store.has_record(DELIVERY_REQUEST, id)?
    {
        return Err(request_id_conflict());
    }
    Ok(())
}

fn request_id_conflict() -> YssError {
    YssError::new(ErrorCode::Conflict, "请求 ID 已用于另一项操作")
}

pub(super) fn job_by_request(store: &mut Store, request_id: &str) -> Result<Option<JobRecord>> {
    store.job_by_request(request_id)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent {
    pub id: u64,
    pub job_id: String,
    pub kind: String,
    pub payload: Value,
    pub created_at: String,
}

#[derive(Default)]
struct InputState {
    pending: BTreeMap<String, Value>,
    answers: BTreeMap<String, Value>,
}

struct Control {
    cancel: Cancellation,
    input: Mutex<InputState>,
    changed: Condvar,
    saw_tool: AtomicBool,
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    saw_text: AtomicBool,
    recovery_required: AtomicBool,
}

struct Admission {
    kind: String,
    title: String,
    request_id: String,
    roots: Vec<String>,
    agent: Option<DeferredAgent>,
    local_project_task: Option<LocalProjectTask>,
    bot: Option<BotAdmission>,
}

pub(super) struct BotAdmission {
    pub conversation_id: String,
    pub host: AgentHost,
    pub fingerprint: String,
    pub roots: Vec<String>,
}

pub(super) struct DeferredAgent {
    pub spec_id: String,
    pub run_id: Option<String>,
    pub fingerprint: String,
    pub host: AgentHost,
    pub selection: Option<Value>,
}

pub(super) const GROK_CLEANUP_LEASE: &str = "grokCleanupLease";
pub(super) const IDLE_ACP_LEASE: &str = "idleAcpCleanupLease";

#[derive(Deserialize, Serialize)]
struct GrokCleanupLease {
    roots: Vec<String>,
    scope: String,
    child: Option<process::ProcessIdentity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    boot_session: Option<process::HostBootSession>,
}

impl GrokCleanupLease {
    fn cleanup_confirmed(&self) -> bool {
        let (Some(previous), Some(current)) = (&self.boot_session, process::host_boot_session())
        else {
            return false;
        };
        match current.rebooted_since(previous) {
            Some(true) => true,
            Some(false) => self
                .child
                .as_ref()
                .is_some_and(|child| process::group_gone(child, &self.scope)),
            None => false,
        }
    }
}

fn grok_cleanup_error() -> YssError {
    YssError::new(
        ErrorCode::RecoveryRequired,
        "Agent ACP 进程收尾待核实，工程暂时保持占用",
    )
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn move_acp_cleanup_guard(
    store: &mut Store,
    (from_kind, from_id): (&str, &str),
    (to_kind, to_id): (&str, &str),
    lease: GrokCleanupLease,
) -> Result<()> {
    use super::sqlite::{CommitEffects, RecordWrite};

    if store.has_record(to_kind, to_id)? {
        return Err(grok_cleanup_error());
    }
    let lease = serde_json::to_string(&lease).map_err(|_| grok_cleanup_error())?;
    store.write_extensions(&CommitEffects {
        records: vec![
            RecordWrite {
                kind: from_kind.into(),
                id: from_id.into(),
                payload: None,
            },
            RecordWrite {
                kind: to_kind.into(),
                id: to_id.into(),
                payload: Some(lease),
            },
        ],
        ..CommitEffects::default()
    })
}

fn agent_dispatch_error() -> YssError {
    YssError::new(
        ErrorCode::RecoveryRequired,
        "Agent CLI 可能已收到任务，原轮次结果待核实",
    )
    .context("resumeReason", "dispatchUncertain")
}

fn release_finished_grok_lease(
    store: &mut Store,
    kind: &str,
    job_id: &str,
    lease: &GrokCleanupLease,
) -> Result<bool> {
    if (kind == IDLE_ACP_LEASE
        || store
            .record::<JobRecord>("job", job_id)?
            .is_some_and(|job| job.terminal()))
        && lease.cleanup_confirmed()
    {
        store.delete_record(kind, job_id)?;
        return Ok(true);
    }
    Ok(false)
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn reconcile_delivery_cleanup(
    store: &mut Store,
    job: &JobRecord,
    stop: bool,
) -> Result<bool> {
    let Some(lease) = store.record::<GrokCleanupLease>(GROK_CLEANUP_LEASE, &job.id)? else {
        return Ok(true);
    };
    if !job.terminal()
        || !job
            .agent_selection
            .as_ref()
            .is_some_and(|value| value["deliveryId"].is_string())
    {
        return Err(grok_cleanup_error());
    }
    let same_boot = process::host_boot_session()
        .zip(lease.boot_session.as_ref())
        .is_some_and(|(current, previous)| current.rebooted_since(previous) == Some(false));
    let confirmed = || {
        lease.cleanup_confirmed()
            || (same_boot && lease.child.is_none() && process::acp_scope_gone(&lease.scope))
    };
    if !confirmed() {
        if !stop || !same_boot {
            return Ok(false);
        }
        process::stop_acp_scope(&lease.scope);
        if !confirmed() {
            return Ok(false);
        }
    }
    store.delete_record(GROK_CLEANUP_LEASE, &job.id)?;
    Ok(true)
}

pub(super) fn ensure_grok_backup_available(store: &mut Store) -> Result<()> {
    for kind in [GROK_CLEANUP_LEASE, IDLE_ACP_LEASE] {
        for (job_id, lease) in store.record_entries::<GrokCleanupLease>(kind)? {
            if !release_finished_grok_lease(store, kind, &job_id, &lease)? {
                return Err(grok_cleanup_error().context("jobId", job_id));
            }
        }
    }
    Ok(())
}

pub(super) fn ensure_grok_roots_available(store: &mut Store, roots: &[String]) -> Result<()> {
    if roots.is_empty() {
        return Ok(());
    }
    for (job_id, lease) in store.record_entries::<GrokCleanupLease>(GROK_CLEANUP_LEASE)? {
        if !roots_overlap(&lease.roots, roots)? {
            continue;
        }
        if !release_finished_grok_lease(store, GROK_CLEANUP_LEASE, &job_id, &lease)? {
            return Err(grok_cleanup_error().context("jobId", job_id));
        }
    }
    Ok(())
}

#[cfg(windows)]
struct WindowsRoot {
    directory: crate::fs::Root,
    relative: String,
    file_identity: Option<crate::fs::FileIdentity>,
}

#[cfg(windows)]
fn windows_root(path: &std::path::Path) -> Result<WindowsRoot> {
    use std::{io::ErrorKind, path::Component};
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
    {
        return Err(YssError::new(
            ErrorCode::Locked,
            "作业目录无法安全核对，请检查路径",
        ));
    }
    let mut current = path.to_owned();
    let mut existing_file = false;
    loop {
        match std::fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => break,
            Ok(metadata) if metadata.is_file() && !metadata.file_type().is_symlink() => {
                if current == path {
                    existing_file = true;
                }
            }
            Ok(_) => {
                return Err(YssError::new(
                    ErrorCode::Locked,
                    "作业目录包含不安全链接或对象",
                ));
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => {
                return Err(YssError::new(
                    ErrorCode::Locked,
                    "作业目录不可访问，无法确认冲突",
                ));
            }
        }
        current = current
            .parent()
            .ok_or_else(|| YssError::new(ErrorCode::Locked, "作业目录无法安全核对"))?
            .to_owned();
    }
    // Canonical form makes Windows extended paths, case aliases and junctions
    // refer to the same physical directory. Root still validates the opened
    // chain and fails closed if it changes while the comparison is in progress.
    let canonical = std::fs::canonicalize(&current)
        .map_err(|_| YssError::new(ErrorCode::Locked, "作业目录无法解析"))?;
    let directory = crate::fs::Root::open(&canonical)?;
    let relative = directory
        .relative_windows_path(path)?
        .ok_or_else(|| YssError::new(ErrorCode::Locked, "作业目录身份无法确认"))?;
    let file_identity = if existing_file {
        let name = crate::model::RelPath::new(&relative)?;
        Some(directory.regular_file_identity(&name)?)
    } else {
        None
    };
    directory.revalidate()?;
    Ok(WindowsRoot {
        directory,
        relative,
        file_identity,
    })
}

#[cfg(windows)]
fn windows_roots_overlap(left: &str, right: &str) -> Result<bool> {
    use std::path::Path;
    let (left_path, right_path) = (Path::new(left), Path::new(right));
    match (left_path.is_absolute(), right_path.is_absolute()) {
        (false, false) if left.starts_with("external/") && right.starts_with("external/") => {
            return Ok(left.starts_with(right) || right.starts_with(left));
        }
        (false, true) if left.starts_with("external/") => return Ok(false),
        (true, false) if right.starts_with("external/") => return Ok(false),
        (true, true) => {}
        _ => {
            return Err(YssError::new(
                ErrorCode::Locked,
                "作业目录不是可核验的绝对路径",
            ));
        }
    }
    let (left_root, right_root) = (windows_root(left_path)?, windows_root(right_path)?);
    if left_root.file_identity.is_some() && left_root.file_identity == right_root.file_identity {
        return Ok(true);
    }
    let contains = |root: &WindowsRoot, target: &Path| -> Result<bool> {
        let Some(relative) = root.directory.relative_windows_path(target)? else {
            return Ok(false);
        };
        crate::fs::windows_path_under(&relative, &root.relative)
            .ok_or_else(|| YssError::new(ErrorCode::Locked, "无法比较作业目录，请稍后重试"))
    };
    let result = contains(&left_root, right_path)? || contains(&right_root, left_path)?;
    left_root.directory.revalidate()?;
    right_root.directory.revalidate()?;
    Ok(result)
}

pub(super) fn roots_overlap(left: &[String], right: &[String]) -> Result<bool> {
    for root in left {
        for other in right {
            #[cfg(windows)]
            let overlaps = windows_roots_overlap(root, other)?;
            #[cfg(not(windows))]
            let overlaps = std::path::Path::new(root).starts_with(other)
                || std::path::Path::new(other).starts_with(root);
            if overlaps {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub(super) fn check_roots(
    jobs: &[JobRecord],
    roots: &[String],
    exclude: Option<&str>,
) -> Result<()> {
    for active in jobs
        .iter()
        .filter(|job| !job.terminal() && Some(job.id.as_str()) != exclude)
    {
        if roots_overlap(roots, &active.roots)? {
            return Err(
                YssError::new(ErrorCode::Locked, "目标目录已有运行中的写入操作")
                    .context("jobId", &active.id),
            );
        }
    }
    Ok(())
}

pub struct JobManager {
    pub store: Arc<Mutex<Store>>,
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) warm_sessions: Arc<super::agent_sessions::WarmSessions>,
    pub(crate) activity_cache: Mutex<super::activities::ActivityCache>,
    pub(crate) desktop: Mutex<super::server::desktop::DesktopState>,
    controls: Mutex<BTreeMap<String, Arc<Control>>>,
    handles: Mutex<Vec<std::thread::JoinHandle<()>>>,
    stopping: Cancellation,
}

#[derive(Clone)]
pub struct JobContext {
    pub id: String,
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) bot: bool,
    pub store: Arc<Mutex<Store>>,
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) warm_sessions: std::sync::Weak<super::agent_sessions::WarmSessions>,
    pub cancel: Cancellation,
    control: Arc<Control>,
    started: Instant,
    request_id: String,
}

pub fn lock_store(store: &Arc<Mutex<Store>>) -> Result<std::sync::MutexGuard<'_, Store>> {
    store
        .lock()
        .map_err(|_| YssError::new(ErrorCode::Io, "工作台数据锁失效，请重启核实"))
}

impl JobContext {
    fn update_agent_job(
        &self,
        update: impl FnOnce(&mut JobRecord) -> Result<()>,
        event: &str,
    ) -> Result<()> {
        let mut store = lock_store(&self.store)?;
        let mut job = store
            .record::<JobRecord>("job", &self.id)?
            .filter(|job| matches!(job.kind.as_str(), "agent" | "bot") && !job.terminal())
            .ok_or_else(|| YssError::new(ErrorCode::Conflict, "Agent 轮次已经结束"))?;
        update(&mut job)?;
        job.updated_at = now();
        job.persist_event(
            &mut store,
            event,
            &json!({"agentStartedAt":job.agent_started_at,
                "agentDispatchUncertain":job.agent_dispatch_uncertain,
                "handoffSubmitted":job.handoff_submitted.is_some()}),
        )
    }

    pub(super) fn mark_agent_dispatching(&self) -> Result<()> {
        self.update_agent_job(
            |job| {
                self.cancel.check()?;
                if job.agent_dispatch_uncertain || job.agent_started_at.is_some() {
                    return Err(YssError::new(ErrorCode::Conflict, "本轮已开始提交任务"));
                }
                job.agent_dispatch_uncertain = true;
                Ok(())
            },
            "agentDispatching",
        )
    }

    pub(super) fn mark_agent_dispatched(&self, handoff: Option<&str>) -> Result<()> {
        self.update_agent_job(
            |job| {
                if let Some(text) = handoff {
                    job.handoff_submitted = Some(text.to_owned());
                }
                job.agent_started_at.get_or_insert_with(now);
                Ok(())
            },
            "agentDispatched",
        )
    }

    pub(super) fn mark_agent_settled(&self) -> Result<()> {
        self.update_agent_job(
            |job| {
                job.agent_dispatch_uncertain = false;
                Ok(())
            },
            "agentSettled",
        )
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn begin_grok_cleanup_guard(&self, scope: &str) -> Result<()> {
        let boot_session = process::host_boot_session().ok_or_else(|| {
            YssError::new(
                ErrorCode::NotReady,
                "无法核验本机启动标识，无法启动 Agent ACP",
            )
        })?;
        let mut store = lock_store(&self.store)?;
        self.cancel.check()?;
        let job = store
            .record::<JobRecord>("job", &self.id)?
            .filter(|job| {
                job.agent_host
                    .is_some_and(AgentHost::requires_guarded_cleanup)
                    && !job.terminal()
            })
            .filter(|job| {
                !job.roots.is_empty() || job.bot.as_ref().is_some_and(|turn| !turn.has_checkout())
            })
            .ok_or_else(|| YssError::new(ErrorCode::Conflict, "ACP 轮次未核对工程或独立范围"))?;
        if store.has_record(GROK_CLEANUP_LEASE, &self.id)? {
            return Err(grok_cleanup_error());
        }
        store.put_record(
            GROK_CLEANUP_LEASE,
            &self.id,
            &GrokCleanupLease {
                roots: job.roots,
                scope: scope.to_owned(),
                child: None,
                boot_session: Some(boot_session),
            },
        )
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn record_grok_child(
        &self,
        identity: Option<process::ProcessIdentity>,
    ) -> Result<()> {
        let identity = identity.ok_or_else(grok_cleanup_error)?;
        let mut store = lock_store(&self.store)?;
        let mut lease = store
            .record::<GrokCleanupLease>(GROK_CLEANUP_LEASE, &self.id)?
            .filter(|lease| lease.child.is_none())
            .ok_or_else(grok_cleanup_error)?;
        lease.child = Some(identity);
        store.put_record(GROK_CLEANUP_LEASE, &self.id, &lease)
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn clear_grok_cleanup_guard(&self, idle: bool) -> Result<()> {
        let kind = if idle {
            IDLE_ACP_LEASE
        } else {
            GROK_CLEANUP_LEASE
        };
        self.remove_cleanup_guard(kind, GrokCleanupLease::cleanup_confirmed)
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn park_acp_cleanup_guard(&self) -> Result<()> {
        let mut store = lock_store(&self.store)?;
        let lease = store
            .record::<GrokCleanupLease>(GROK_CLEANUP_LEASE, &self.id)?
            .filter(|lease| lease.child.is_some())
            .ok_or_else(grok_cleanup_error)?;
        move_acp_cleanup_guard(
            &mut store,
            (GROK_CLEANUP_LEASE, &self.id),
            (IDLE_ACP_LEASE, &self.id),
            lease,
        )
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn adopt_acp_cleanup_guard(&self, previous: &JobContext) -> Result<()> {
        if !Arc::ptr_eq(&self.store, &previous.store) {
            return Err(grok_cleanup_error());
        }
        let mut store = lock_store(&self.store)?;
        self.cancel.check()?;
        let job = store
            .record::<JobRecord>("job", &self.id)?
            .filter(|job| job.agent_host == Some(AgentHost::Dsh) && !job.terminal())
            .ok_or_else(grok_cleanup_error)?;
        let lease = store
            .record::<GrokCleanupLease>(IDLE_ACP_LEASE, &previous.id)?
            .filter(|lease| lease.child.is_some() && lease.roots == job.roots)
            .ok_or_else(grok_cleanup_error)?;
        move_acp_cleanup_guard(
            &mut store,
            (IDLE_ACP_LEASE, &previous.id),
            (GROK_CLEANUP_LEASE, &self.id),
            lease,
        )
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn clear_unregistered_grok_child(
        &self,
        child: &process::ProcessIdentity,
    ) -> Result<()> {
        self.remove_cleanup_guard(GROK_CLEANUP_LEASE, |lease| {
            // The caller obtained this identity from its own child and reaped it.
            lease
                .child
                .as_ref()
                .is_none_or(|recorded| recorded == child)
                && process::group_gone(child, &lease.scope)
        })
    }

    // Only the launcher can prove that an attempted spawn did not create a child.
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn abandon_grok_cleanup_guard(&self) -> Result<()> {
        self.remove_cleanup_guard(GROK_CLEANUP_LEASE, |lease| lease.child.is_none())
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    fn remove_cleanup_guard(
        &self,
        kind: &str,
        can_remove: impl FnOnce(&GrokCleanupLease) -> bool,
    ) -> Result<()> {
        let mut store = lock_store(&self.store)?;
        let lease = store
            .record::<GrokCleanupLease>(kind, &self.id)?
            .ok_or_else(grok_cleanup_error)?;
        if !can_remove(&lease) {
            return Err(grok_cleanup_error());
        }
        store.delete_record(kind, &self.id)
    }

    pub(super) fn set_pi_phase(&self, phase: PiPhase) -> Result<()> {
        let mut store = lock_store(&self.store)?;
        let mut job: JobRecord = store
            .record("job", &self.id)?
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "执行记录不存在"))?;
        if job.terminal()
            || !matches!(job.kind.as_str(), "agent" | "bot")
            || job.agent_host == Some(AgentHost::Grok)
            || job.pi_phase >= Some(phase)
        {
            return Ok(());
        }
        let at = now();
        job.pi_phase = Some(phase);
        job.pi_phase_at = Some(at.clone());
        job.updated_at.clone_from(&at);
        if phase == PiPhase::PromptAccepted {
            job.agent_started_at.get_or_insert_with(|| at.clone());
        }
        job.persist_event(&mut store, "piPhase", &json!({"phase": phase, "at": at}))
    }

    pub(super) fn trace(&self, phase: &str) {
        if std::env::var_os("YSS_PI_TIMINGS").is_some() {
            eprintln!(
                "{}",
                json!({
                    "requestId":self.request_id,"jobId":self.id,"phase":phase,
                    "elapsedUs":self.started.elapsed().as_micros()
                })
            );
        }
    }

    pub(super) fn mark_running(&self) -> Result<()> {
        let mut store = lock_store(&self.store)?;
        if let Some(mut job) = store
            .record::<JobRecord>("job", &self.id)?
            .filter(|job| job.status == "preparing")
        {
            job.status = "running".into();
            job.updated_at = now();
            job.persist_event(&mut store, "status", &json!({"status":"running"}))?;
        }
        Ok(())
    }

    pub fn emit(&self, kind: &str, payload: Value) -> Result<()> {
        self.emit_with_id(kind, payload).map(|_| ())
    }

    pub(super) fn emit_with_id(&self, kind: &str, payload: Value) -> Result<u64> {
        let id = lock_store(&self.store)?.append_event(&self.id, kind, &payload)?;
        if kind == "piTool" && !self.control.saw_tool.swap(true, Ordering::Relaxed) {
            self.trace("firstTool");
        }
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        if kind == "item/completed"
            && payload["item"]["type"] == "agentMessage"
            && payload["item"]["text"]
                .as_str()
                .is_some_and(|text| !text.trim().is_empty())
            && !self.control.saw_text.swap(true, Ordering::Relaxed)
        {
            self.trace("firstTextStored");
        }
        Ok(id)
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn emit_pi_delta(
        &self,
        kind: &'static str,
        item_id: &str,
        text: &str,
    ) -> Result<Option<Instant>> {
        let mut store = lock_store(&self.store)?;
        let awaiting_text =
            kind == "item/agentMessage/delta" && !self.control.saw_text.load(Ordering::Relaxed);
        let deadline = store.append_pi_delta(&self.id, kind, item_id, text, awaiting_text)?;
        if awaiting_text && !text.trim().is_empty() {
            self.control.saw_text.store(true, Ordering::Relaxed);
            drop(store);
            self.trace("firstTextStored");
        }
        Ok(deadline)
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn flush_pi_delta(&self) -> Result<()> {
        lock_store(&self.store)?.flush_job_delta(&self.id)
    }

    pub fn set_status(&self, status: &str) -> Result<()> {
        if status == "recoveryRequired" {
            // Publish the final status together with the job result and finished event.
            self.control
                .recovery_required
                .store(true, Ordering::Relaxed);
            return Ok(());
        }
        let mut store = lock_store(&self.store)?;
        let mut job: JobRecord = store
            .record("job", &self.id)?
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "执行记录不存在"))?;
        if job.status == "stopping" {
            return Ok(());
        }
        job.status = status.into();
        job.updated_at = now();
        job.persist_event(&mut store, "status", &json!({"status": status}))
    }

    pub fn request_input(&self, request_id: &str, payload: Value) -> Result<Value> {
        self.cancel.check()?;
        {
            let mut input = self
                .control
                .input
                .lock()
                .map_err(|_| YssError::new(ErrorCode::Io, "输入队列失效"))?;
            if input
                .pending
                .insert(request_id.into(), payload.clone())
                .is_some()
            {
                return Err(YssError::new(ErrorCode::Conflict, "输入请求 ID 重复"));
            }
        }
        let method = payload["protocolMethod"].as_str().unwrap_or_default();
        let approval = method.ends_with("/requestApproval")
            || matches!(method, "execCommandApproval" | "applyPatchApproval");
        self.set_status(if approval {
            "waitingApproval"
        } else {
            "waitingInput"
        })?;
        self.emit(
            "inputRequested",
            json!({"requestId":request_id,"request":payload}),
        )?;
        loop {
            self.cancel.check()?;
            let mut input = self
                .control
                .input
                .lock()
                .map_err(|_| YssError::new(ErrorCode::Io, "输入队列失效"))?;
            if let Some(answer) = input.answers.remove(request_id) {
                input.pending.remove(request_id);
                drop(input);
                self.emit("inputResolved", json!({"requestId":request_id}))?;
                self.set_status("running")?;
                return Ok(answer);
            }
            let _guard = self
                .control
                .changed
                .wait_timeout(input, Duration::from_millis(200))
                .map_err(|_| YssError::new(ErrorCode::Io, "输入队列失效"))?;
        }
    }
}

impl JobManager {
    pub fn new(store: Arc<Mutex<Store>>) -> Result<Arc<Self>> {
        {
            let mut state = lock_store(&store)?;
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            let pending = super::command_recovery::retry_cleanups(&mut state)
                .and_then(|()| super::command_recovery::unresolved(&mut state));
            let jobs = state.records::<JobRecord>("job")?;
            for mut job in jobs {
                #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
                if pending.as_ref().map_or_else(
                    |_| !job.terminal() && job.kind == "agent",
                    |records| records.iter().any(|record| record.job_id == job.id),
                ) {
                    if job.status != "recoveryRequired" {
                        let prior_error = job.error.take();
                        job.status = "recoveryRequired".into();
                        job.updated_at = now();
                        job.error = Some(
                            json!({"code":"RECOVERY_REQUIRED", "message":"命令暂存待恢复，请保留现场并核对", "previousError":prior_error}),
                        );
                        job.persist_event(&mut state, "finished", &json!(job))?;
                    }
                    continue;
                }
                if !job.terminal() {
                    let lease = if job
                        .agent_host
                        .is_some_and(AgentHost::requires_guarded_cleanup)
                    {
                        state.record::<GrokCleanupLease>(GROK_CLEANUP_LEASE, &job.id)?
                    } else {
                        None
                    };
                    let cleanup_error = match lease {
                        Some(lease) if lease.cleanup_confirmed() => {
                            state.delete_record(GROK_CLEANUP_LEASE, &job.id)?;
                            None
                        }
                        Some(_) => Some(grok_cleanup_error()),
                        None => None,
                    };
                    job.interrupt(cleanup_error);
                    if job.status == "interrupted" {
                        let message = if job.kind == "agent" {
                            "工作台服务已重启。可核对原执行和已有成果，后续任务请在 DSH 办理。"
                        } else {
                            "工作台服务已重启，请核对工作区后续接"
                        };
                        job.error = Some(json!({"code":"INTERRUPTED","message":message}));
                    }
                    job.persist_event(&mut state, "finished", &json!(job))?;
                }
            }
        }
        Ok(Arc::new(Self {
            store,
            activity_cache: Mutex::default(),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            warm_sessions: Arc::new(super::agent_sessions::WarmSessions::new()?),
            desktop: Mutex::new(super::server::desktop::DesktopState::new()?),
            controls: Mutex::new(BTreeMap::new()),
            handles: Mutex::new(Vec::new()),
            stopping: Cancellation::new(),
        }))
    }

    pub fn store(&self) -> Arc<Mutex<Store>> {
        self.store.clone()
    }

    pub fn list(&self) -> Result<Vec<JobRecord>> {
        let mut store = lock_store(&self.store)?;
        let mut jobs = store.records::<JobRecord>("job")?;
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        jobs.retain(|job| super::bots::check_delivery_job_visibility(&mut store, job).is_ok());
        jobs.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
        Ok(jobs)
    }

    pub fn get(&self, id: &str) -> Result<JobRecord> {
        lock_store(&self.store)?.record("job", id)?.ok_or_else(|| {
            YssError::new(ErrorCode::InvalidInput, "执行记录不存在").context("httpStatus", 404)
        })
    }

    pub(super) fn existing_local_project_task(
        store: &mut Store,
        request_id: &str,
        task: &LocalProjectTask,
    ) -> Result<Option<JobRecord>> {
        ensure_request_not_deleted(store, request_id)?;
        match job_by_request(store, request_id)? {
            Some(job) if job.local_project_task.as_ref() == Some(task) => Ok(Some(job)),
            Some(_) => Err(request_id_conflict()),
            None => {
                check_local_request_available(store, request_id)?;
                Ok(None)
            }
        }
    }

    pub(super) fn start_local_project_task(
        self: &Arc<Self>,
        task: LocalProjectTask,
        request_id: String,
        root: String,
        check: impl FnOnce(&mut Store) -> Result<()>,
        work: impl FnOnce(JobContext) -> std::result::Result<Value, JobFailure> + Send + 'static,
    ) -> Result<JobRecord> {
        let title = match task.action {
            LocalProjectAction::Test => "本机测试",
            LocalProjectAction::Build => "本机构建",
        };
        self.admit(
            Admission {
                kind: "localProjectTask".into(),
                title: title.into(),
                request_id,
                roots: vec![root],
                agent: None,
                local_project_task: Some(task),
                bot: None,
            },
            |store, _| check(store),
            |context, ()| work(context),
        )
    }

    pub fn start<F>(
        self: &Arc<Self>,
        kind: String,
        title: String,
        request_id: String,
        roots: Vec<String>,
        work: F,
    ) -> Result<JobRecord>
    where
        F: FnOnce(JobContext) -> Result<Value> + Send + 'static,
    {
        self.start_checked(
            kind,
            title,
            request_id,
            roots,
            |_, _| Ok(()),
            |context, ()| work(context),
        )
    }

    pub(super) fn start_checked<F, T>(
        self: &Arc<Self>,
        kind: String,
        title: String,
        request_id: String,
        roots: Vec<String>,
        check: impl FnOnce(&mut Store, &mut JobRecord) -> Result<T>,
        work: F,
    ) -> Result<JobRecord>
    where
        F: FnOnce(JobContext, T) -> Result<Value> + Send + 'static,
        T: Send + 'static,
    {
        self.admit(
            Admission {
                kind,
                title,
                request_id,
                roots,
                agent: None,
                local_project_task: None,
                bot: None,
            },
            check,
            |context, admission| work(context, admission).map_err(JobFailure::from),
        )
    }

    pub(super) fn start_preparing(
        self: &Arc<Self>,
        title: String,
        request_id: String,
        agent: DeferredAgent,
        check: impl FnOnce(&mut Store, &mut JobRecord) -> Result<()>,
        work: impl FnOnce(JobContext) -> Result<Value> + Send + 'static,
    ) -> Result<JobRecord> {
        self.admit(
            Admission {
                kind: "agent".into(),
                title,
                request_id,
                roots: Vec::new(),
                agent: Some(agent),
                local_project_task: None,
                bot: None,
            },
            check,
            |context, ()| work(context).map_err(JobFailure::from),
        )
    }

    pub(super) fn start_bot<F, T>(
        self: &Arc<Self>,
        title: String,
        request_id: String,
        mut bot: BotAdmission,
        check: impl FnOnce(&mut Store, &mut JobRecord) -> Result<T>,
        work: F,
    ) -> Result<JobRecord>
    where
        F: FnOnce(JobContext, T) -> std::result::Result<Value, JobFailure> + Send + 'static,
        T: Send + 'static,
    {
        self.admit(
            Admission {
                kind: "bot".into(),
                title,
                request_id,
                roots: std::mem::take(&mut bot.roots),
                agent: None,
                local_project_task: None,
                bot: Some(bot),
            },
            check,
            work,
        )
    }

    pub(super) fn reserve_agent_roots(
        &self,
        context: &JobContext,
        roots: Vec<String>,
        recheck: impl FnOnce(&mut Store) -> Result<()>,
    ) -> Result<()> {
        let _controls = self
            .controls
            .lock()
            .map_err(|_| YssError::new(ErrorCode::Io, "作业调度器失效"))?;
        let mut store = lock_store(&self.store)?;
        context.cancel.check()?;
        let mut job: JobRecord = store
            .record("job", &context.id)?
            .filter(|job: &JobRecord| job.status == "preparing")
            .ok_or_else(|| YssError::new(ErrorCode::Conflict, "执行已结束，请核对作业回执"))?;
        recheck(&mut store)?;
        check_roots(&store.active_jobs()?, &roots, Some(&job.id))?;
        super::agent::ensure_roots_available(&mut store, &roots)?;
        job.roots = roots;
        job.updated_at = now();
        store.put_record("job", &job.id, &job)
    }

    fn admit<F, T>(
        self: &Arc<Self>,
        request: Admission,
        check: impl FnOnce(&mut Store, &mut JobRecord) -> Result<T>,
        work: F,
    ) -> Result<JobRecord>
    where
        F: FnOnce(JobContext, T) -> std::result::Result<Value, JobFailure> + Send + 'static,
        T: Send + 'static,
    {
        let started = Instant::now();
        let Admission {
            kind,
            title,
            request_id,
            roots,
            agent,
            local_project_task,
            bot,
        } = request;
        self.stopping.check()?;
        if request_id.trim().is_empty() || request_id.len() > 128 {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "请提供有效的执行请求 ID",
            ));
        }
        let mut controls = self
            .controls
            .lock()
            .map_err(|_| YssError::new(ErrorCode::Io, "作业调度器失效"))?;
        let id = fs::unique_id()?;
        let at = now();
        let mut job = JobRecord {
            id: id.clone(),
            kind,
            title,
            status: "preparing".into(),
            agent_run_id: agent
                .as_ref()
                .map(|value| value.run_id.clone().unwrap_or_else(|| id.clone()))
                .or_else(|| bot.as_ref().map(|value| value.conversation_id.clone())),
            agent_spec_id: agent.as_ref().map(|value| value.spec_id.clone()),
            agent_host: agent
                .as_ref()
                .map(|value| value.host)
                .or_else(|| bot.as_ref().map(|value| value.host)),
            agent_selection: agent.as_ref().and_then(|value| value.selection.clone()),
            agent_dispatch_uncertain: false,
            agent_handoff_source: None,
            handoff_submitted: None,
            agent_started_at: None,
            quality_work: None,
            pi_phase: None,
            pi_phase_at: None,
            local_project_task,
            bot: None,
            request_id,
            roots,
            created_at: at.clone(),
            updated_at: at,
            home_dismissed_for: None,
            result: None,
            error: None,
        };
        let admission = {
            let mut store = lock_store(&self.store)?;
            super::server::desktop::check_admission(self)?;
            ensure_request_not_deleted(&mut store, &job.request_id)?;
            let fingerprint = agent
                .as_ref()
                .map(|value| &value.fingerprint)
                .or_else(|| bot.as_ref().map(|value| &value.fingerprint));
            if store
                .record::<String>(DELIVERY_REQUEST, &job.request_id)?
                .as_ref()
                .is_some_and(|reserved| Some(reserved) != fingerprint)
            {
                return Err(request_id_conflict());
            }
            if let Some(fingerprint) = fingerprint
                && store
                    .record::<String>("jobRequest", &job.request_id)?
                    .is_some_and(|previous| &previous != fingerprint)
            {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "执行请求 ID 已用于不同参数",
                ));
            }
            if let Some(existing) = job_by_request(&mut store, &job.request_id)? {
                if existing.kind != job.kind
                    || existing.local_project_task != job.local_project_task
                    || (agent.is_none()
                        && bot.is_none()
                        && job.local_project_task.is_none()
                        && (existing.roots != job.roots || existing.title != job.title))
                {
                    return Err(request_id_conflict());
                }
                return Ok(existing);
            }
            if let Some(task) = &job.local_project_task {
                check_local_request_available(&mut store, &job.request_id)?;
                super::agent::queue::check_local_task_start(&mut store, &task.run_id)?;
            }
            // Deferred Pi admissions have no roots until preparation completes.
            // Block them here before enqueue/dispatch can create another job.
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            if agent.is_some() || bot.is_some() || job.local_project_task.is_some() {
                super::command_recovery::ensure_none(&mut store)?;
            }
            let jobs = store.active_jobs()?;
            if let Some(run_id) = job.session_run_id()
                && let Some(active) = jobs.iter().find(|existing| {
                    !existing.terminal() && existing.session_run_id() == Some(run_id)
                })
            {
                return Err(YssError::new(
                    ErrorCode::Locked,
                    "此会话已有准备或运行中的轮次或本机任务",
                )
                .context("jobId", &active.id));
            }
            check_roots(&jobs, &job.roots, None)?;
            super::agent::ensure_roots_available(&mut store, &job.roots)?;
            let admission = check(&mut store, &mut job)?;
            if let Some(run_id) = job.session_run_id()
                && let Some(handoff) = jobs.iter().find(|handoff| {
                    !handoff.terminal()
                        && handoff
                            .agent_handoff_source
                            .as_ref()
                            .is_some_and(|source| source.run_id == run_id)
                        && handoff.handoff_submitted.is_none()
                })
            {
                return Err(
                    YssError::new(ErrorCode::Locked, "来源会话仍有待提交的跨 CLI 交接")
                        .context("jobId", &handoff.id),
                );
            }
            if (agent.is_some() || bot.is_some())
                && job.agent_host == Some(AgentHost::Pi)
                && job.pi_phase.is_none()
            {
                job.pi_phase = Some(PiPhase::VerifyScope);
                job.pi_phase_at = Some(job.updated_at.clone());
            }
            let phase = job.pi_phase_payload();
            let fingerprint = if let Some(fingerprint) = fingerprint {
                Some(fingerprint.clone())
            } else if let Some(task) = &job.local_project_task {
                Some(super::api::job_fingerprint(
                    "agentLocalProjectTask",
                    &json!(task),
                )?)
            } else {
                None
            };
            if let Some(fingerprint) = fingerprint {
                let records = [
                    ("job", id.as_str(), serde_json::to_string(&job)),
                    (
                        "jobRequest",
                        job.request_id.as_str(),
                        serde_json::to_string(&fingerprint),
                    ),
                ]
                .into_iter()
                .map(|(kind, id, payload)| {
                    Ok(super::sqlite::RecordWrite {
                        kind: kind.into(),
                        id: id.into(),
                        payload: Some(
                            payload
                                .map_err(|_| YssError::new(ErrorCode::Io, "作业回执编码失败"))?,
                        ),
                    })
                })
                .collect::<Result<Vec<_>>>()?;
                let effects = super::sqlite::CommitEffects {
                    records,
                    blobs: Vec::new(),
                };
                if let Some(payload) = &phase {
                    store.write_extensions_with_event(
                        &effects,
                        EventWrite {
                            job_id: &id,
                            kind: "piPhase",
                            payload,
                        },
                    )?;
                } else {
                    store.write_extensions(&effects)?;
                }
            } else if let Some(payload) = &phase {
                job.persist_event(&mut store, "piPhase", payload)?;
            } else {
                store.put_record("job", &id, &job)?;
            }
            admission
        };
        let control = Arc::new(Control {
            cancel: Cancellation::new(),
            input: Mutex::new(InputState::default()),
            changed: Condvar::new(),
            saw_tool: AtomicBool::new(false),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            saw_text: AtomicBool::new(false),
            recovery_required: AtomicBool::new(false),
        });
        controls.insert(id.clone(), control.clone());
        drop(controls);
        let context = JobContext {
            id: id.clone(),
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            bot: bot.is_some(),
            store: self.store.clone(),
            cancel: control.cancel.clone(),
            control,
            started,
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            warm_sessions: Arc::downgrade(&self.warm_sessions),
            request_id: job.request_id.clone(),
        };
        if agent.is_some() {
            context.trace("admitted");
        }
        let manager = self.clone();
        let handle = std::thread::spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if agent.is_none() && bot.is_none() {
                    context.set_status("running")?;
                }
                work(context.clone(), admission)
            }))
            .unwrap_or_else(|_| {
                Err(YssError::new(ErrorCode::Io, "执行进程异常退出，请核对实际结果").into())
            });
            if let Some(job) = manager.finish_worker(&context, &result)
                && job.kind == "agent"
            {
                context.trace("jobFinished");
                if job
                    .result
                    .as_ref()
                    .is_some_and(|result| result["diffAvailable"] == true)
                {
                    context.trace("resultReady");
                }
            }
            if let Ok(mut controls) = manager.controls.lock() {
                controls.remove(&id);
            }
        });
        self.handles
            .lock()
            .map_err(|_| YssError::new(ErrorCode::Io, "作业句柄失效"))?
            .push(handle);
        Ok(job)
    }

    fn finish_worker(
        &self,
        context: &JobContext,
        result: &std::result::Result<Value, JobFailure>,
    ) -> Option<JobRecord> {
        for backoff in [Some(50), Some(150), None] {
            let mut store = lock_store(&context.store).ok()?;
            let outcome = (|| -> Result<Option<JobRecord>> {
                let Some(mut job) = store.record::<JobRecord>("job", &context.id)? else {
                    return Ok(None);
                };
                if job.terminal() {
                    return Ok(Some(job));
                }
                #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
                let pending_recovery = super::command_recovery::unresolved(&mut store)
                    .map(|records| records.iter().any(|record| record.job_id == context.id))
                    .unwrap_or(true);
                #[cfg(not(all(target_os = "windows", target_arch = "x86_64")))]
                let pending_recovery = false;
                match result {
                    Ok(value) => {
                        if context.control.recovery_required.load(Ordering::Relaxed) {
                            job.status = "recoveryRequired".into();
                        } else {
                            job.status = "completed".into();
                        }
                        job.result = Some(value.clone());
                    }
                    Err(JobFailure { error, result }) => {
                        job.status = match error.code {
                            ErrorCode::Cancelled => "canceled",
                            ErrorCode::RecoveryRequired => "recoveryRequired",
                            _ => "failed",
                        }
                        .into();
                        job.result = result.clone();
                        job.error = serde_json::to_value(error).ok();
                    }
                }
                if self.stopping.is_cancelled() && job.status == "canceled" {
                    job.status = "interrupted".into();
                }
                // A canceled, failed or panicked worker may still own durable
                // scratch; its unresolved registration outranks the exit status.
                if pending_recovery {
                    let prior_error = job.error.take();
                    job.status = "recoveryRequired".into();
                    job.error = Some(
                        json!({"code":"RECOVERY_REQUIRED", "message":"命令暂存待恢复，请保留现场并核对", "previousError":prior_error}),
                    );
                }
                let cleanup_pending = job
                    .agent_host
                    .is_some_and(AgentHost::requires_guarded_cleanup)
                    && store
                        .has_record(GROK_CLEANUP_LEASE, &context.id)
                        .unwrap_or(true);
                if !pending_recovery
                    && let Some(error) = if cleanup_pending {
                        Some(grok_cleanup_error())
                    } else if job.agent_dispatch_uncertain {
                        Some(agent_dispatch_error())
                    } else {
                        None
                    }
                {
                    // Protocol settlement and process cleanup can fail independently.
                    job.status = "recoveryRequired".into();
                    let prior = job.error.take();
                    job.error = serde_json::to_value(error).ok().map(|mut recovery| {
                        if let Some(prior) = prior {
                            recovery["previousError"] = prior;
                        }
                        recovery
                    });
                }
                job.updated_at = now();
                let payload = json!(job);
                let after = store.last_event_id(&job.id)?;
                match job.persist_event(&mut store, "finished", &payload) {
                    Err(error)
                        if error.code == ErrorCode::RecoveryRequired
                            && store
                                .confirmed_finished_event(&job.id, after, &payload)
                                .unwrap_or(false) =>
                    {
                        // This readback confirms this job, not the Store's ability to write.
                        store.notify_job_finalization(&job.id, false);
                    }
                    result => result?,
                }
                Ok(Some(job))
            })();
            match (outcome, backoff) {
                (Ok(job), _) => return job,
                (Err(error), Some(delay)) if error.code == ErrorCode::Locked => {
                    drop(store);
                    std::thread::sleep(Duration::from_millis(delay));
                }
                (Err(_), _) => {
                    store.notify_job_finalization(&context.id, true);
                    return None;
                }
            }
        }
        None
    }

    pub fn cancel(&self, id: &str) -> Result<JobRecord> {
        if let Some(control) = self
            .controls
            .lock()
            .map_err(|_| YssError::new(ErrorCode::Io, "作业调度器失效"))?
            .get(id)
        {
            control.cancel.cancel();
            control.changed.notify_all();
            let mut store = lock_store(&self.store)?;
            if let Some(mut job) = store.record::<JobRecord>("job", id)?
                && matches!(job.kind.as_str(), "agent" | "bot")
                && !job.terminal()
                && job.status != "stopping"
            {
                job.status = "stopping".into();
                job.updated_at = now();
                job.persist_event(&mut store, "status", &json!({"status":"stopping"}))?;
                return Ok(job);
            }
        }
        self.get(id)
    }

    pub fn input(&self, id: &str, request_id: &str, value: Value) -> Result<()> {
        let controls = self
            .controls
            .lock()
            .map_err(|_| YssError::new(ErrorCode::Io, "作业调度器失效"))?;
        let control = controls
            .get(id)
            .ok_or_else(|| YssError::new(ErrorCode::Conflict, "执行已结束或已中断，请重新核对"))?;
        control.cancel.check()?;
        let mut input = control
            .input
            .lock()
            .map_err(|_| YssError::new(ErrorCode::Io, "输入队列失效"))?;
        let pending = input.pending.get(request_id);
        if pending.is_none() || input.answers.contains_key(request_id) {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "该输入请求已处理或已失效",
            ));
        }
        if let Some(request) =
            pending.filter(|request| request["protocolMethod"] == "bot/askQuestion")
        {
            let answer = super::bots::input_value(request, &value)?;
            lock_store(&self.store)?.append_event(
                id,
                "botQuestionResult",
                &json!({"requestId":request_id,"answer":answer}),
            )?;
            input.answers.insert(request_id.into(), json!(answer));
            control.changed.notify_all();
            return Ok(());
        }
        input.answers.insert(request_id.into(), value);
        control.changed.notify_all();
        Ok(())
    }

    pub fn shutdown(&self) {
        self.stopping.cancel();
        if let Ok(controls) = self.controls.lock() {
            for control in controls.values() {
                control.cancel.cancel();
                control.changed.notify_all();
            }
        }
        if let Ok(mut handles) = self.handles.lock() {
            for handle in handles.drain(..) {
                let _ = handle.join();
            }
        }
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        self.warm_sessions.shutdown();
    }
}
