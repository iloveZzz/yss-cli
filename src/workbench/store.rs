use super::{
    model::{MAX_STATE, WorkbenchState},
    sqlite::{CommitEffects, Database, EventWrite, ExtensionChange, ExtensionRecords, RecordWrite},
    storage_migration::{self, DATABASE_NAME, StorageState},
};
use crate::{
    codec::{self, Limits},
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root, RootLock},
    model::RelPath,
};
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
use std::time::{Duration, Instant};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{Arc, Weak},
};
use tokio::sync::Notify;

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
const DELTA_WINDOW: Duration = Duration::from_millis(32);
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
const DELTA_BYTES: usize = 16 * 1024;

#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
struct BufferedDelta {
    kind: &'static str,
    item_id: String,
    text: String,
    deadline: Instant,
}

pub struct Store {
    database: Database,
    state: WorkbenchState,
    marker: FileSnapshot,
    uncertain: bool,
    projection_generation: u64,
    projection_changed: Arc<Notify>,
    activity_changed: Arc<Notify>,
    job_event_subscribers: BTreeMap<String, Weak<Notify>>,
    pending_finalizations: BTreeSet<String>,
    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    job_deltas: BTreeMap<String, BufferedDelta>,
    // Keep the directory locked until the SQLite connection has closed.
    lock: RootLock,
}

fn state_limits() -> Limits {
    Limits {
        bytes: MAX_STATE,
        ..Limits::manifest()
    }
}

fn state_path() -> Result<RelPath> {
    RelPath::new("state.json")
}
fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::UnsupportedFormat, message)
}

pub fn resolve_data_dir(override_dir: Option<&Path>) -> Result<PathBuf> {
    let path = match override_dir {
        Some(path) if path.is_absolute() => path.to_path_buf(),
        Some(_) => {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "数据目录必须是绝对路径",
            ));
        }
        None => directories::ProjectDirs::from("com", "ysstech", "yss-workbench")
            .ok_or_else(|| YssError::new(ErrorCode::Io, "无法确定个人数据目录"))?
            .data_local_dir()
            .to_path_buf(),
    };
    fs::absolute(&path)
}

pub(crate) fn reject_git(path: &Path) -> Result<()> {
    if path.ancestors().any(|p| {
        p.join(".git").symlink_metadata().is_ok()
            || p.join(".gitmodules").symlink_metadata().is_ok()
    }) {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "工作台数据目录不能位于 Git 工作树内",
        ));
    }
    Ok(())
}

pub(super) fn prepare_dir(path: &Path) -> Result<PathBuf> {
    let path = resolve_data_dir(Some(path))?;
    reject_git(&path)?;
    let mut parent = path.as_path();
    let mut missing = Vec::new();
    while !parent.try_exists()? {
        missing.push(
            parent
                .file_name()
                .ok_or_else(|| invalid("数据目录不合法"))?
                .to_owned(),
        );
        parent = parent
            .parent()
            .ok_or_else(|| invalid("数据目录没有父目录"))?;
    }
    let mut actual = std::fs::canonicalize(parent)?;
    reject_git(&actual)?;
    for name in missing.into_iter().rev() {
        let root = Root::open(&actual)?;
        let rel = RelPath::new(name.to_str().ok_or_else(|| invalid("数据目录不是 UTF-8"))?)?;
        match root.inspect(&rel)? {
            FileSnapshot::Missing => {
                root.create_dir(&rel)?;
            }
            FileSnapshot::Directory { .. } => {}
            _ => {
                return Err(YssError::new(
                    ErrorCode::UnsafePath,
                    "数据目录包含不安全对象",
                ));
            }
        }
        actual.push(name);
    }
    Root::open(&actual)?;
    reject_git(&actual)?;
    Ok(actual)
}

pub(crate) fn validate_state(state: &WorkbenchState) -> Result<()> {
    validate_state_roots(state, |path| Path::new(path).is_absolute())
}

pub(crate) fn validate_archived_state(state: &WorkbenchState) -> Result<()> {
    // Source paths are display data until mapped to directories on this host.
    validate_state_roots(state, |path| {
        let bytes = path.as_bytes();
        !path.chars().any(char::is_control)
            && (path.starts_with('/')
                || path.starts_with("\\\\")
                || (bytes.len() >= 3
                    && bytes[0].is_ascii_alphabetic()
                    && bytes[1] == b':'
                    && matches!(bytes[2], b'/' | b'\\')))
    })
}

fn validate_state_roots(state: &WorkbenchState, valid_root: impl Fn(&str) -> bool) -> Result<()> {
    if state.schema_version != 3 {
        return Err(invalid("不支持的工作台数据版本；原文件已保留"));
    }
    if state.revision > 9_007_199_254_740_991 {
        return Err(invalid("工作台 revision 超出可表示范围"));
    }
    let mut ids = BTreeSet::new();
    let mut roots = BTreeSet::new();
    let valid_id = |id: &str| {
        id.len() == 32
            && id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    };
    for project in &state.projects {
        if !valid_id(&project.id)
            || !ids.insert(&project.id)
            || project.name.trim().is_empty()
            || (project.active && !project.disposition.is_registered())
            || !valid_root(&project.root_path)
            || !roots.insert(fs::alias_key(&project.root_path))
        {
            return Err(invalid("项目记录无效"));
        }
    }
    let mut paths = BTreeSet::new();
    for spec in &state.specs {
        if !valid_id(&spec.id)
            || !ids.insert(&spec.id)
            || !state.projects.iter().any(|p| p.id == spec.project_id)
            || spec.title.trim().is_empty()
            || !paths.insert((&spec.project_id, fs::alias_key(&spec.source_path)))
        {
            return Err(invalid("Spec 记录无效"));
        }
        super::sources::markdown_path(&spec.source_path)
            .map_err(|_| invalid("Spec 主规格路径无效"))?;
        if spec.status == super::model::Status::Blocked && spec.blocker.trim().is_empty() {
            return Err(invalid("阻塞 Spec 缺少说明"));
        }
        super::service::validate_resources(&spec.resources)
            .map_err(|_| invalid("Spec 资源无效"))?;
        super::service::validate_resources(&spec.inferred_resources)
            .map_err(|_| invalid("Spec 推断资源无效"))?;
    }
    for response in &state.question_responses {
        if !valid_id(&response.id)
            || !ids.insert(&response.id)
            || !state.specs.iter().any(|s| s.id == response.spec_id)
            || response.question_id.trim().is_empty()
            || response.question_digest.len() != 64
        {
            return Err(invalid("问题回复记录无效"));
        }
        super::content::validate_response(response)?;
    }
    for confirmation in &state.confirmations {
        if !valid_id(&confirmation.id)
            || !ids.insert(&confirmation.id)
            || !state.specs.iter().any(|s| s.id == confirmation.spec_id)
            || confirmation.scope.trim().is_empty()
            || confirmation.artifact_digest.len() != 64
        {
            return Err(invalid("内容确认记录无效"));
        }
    }
    for task in &state.tasks {
        if !valid_id(&task.id)
            || !ids.insert(&task.id)
            || !state.specs.iter().any(|s| s.id == task.spec_id)
            || task.title.trim().is_empty()
            || (task.status == super::model::Status::Blocked && task.blocker.trim().is_empty())
        {
            return Err(invalid("任务记录无效"));
        }
        super::service::validate_resources(&task.resources)?;
    }
    let mut stages = BTreeSet::new();
    for record in &state.stage_records {
        if record.stage == super::model::Stage::Unmarked
            || !state.specs.iter().any(|s| s.id == record.spec_id)
            || !stages.insert((&record.spec_id, record.stage))
            || (matches!(
                record.progress,
                super::model::StageProgress::Blocked | super::model::StageProgress::Skipped
            ) && record.note.trim().is_empty())
        {
            return Err(invalid("阶段记录无效"));
        }
        super::service::validate_resources(&record.resources)?;
    }
    for view in &state.saved_views {
        if !valid_id(&view.id)
            || !ids.insert(&view.id)
            || view.name.trim().is_empty()
            || view.name.chars().count() > 80
        {
            return Err(invalid("保存视图无效"));
        }
    }
    Ok(())
}

pub(crate) fn validate_state_limits(state: &WorkbenchState) -> Result<()> {
    let bytes = codec::encode_json(state)?;
    if bytes.len() as u64 > MAX_STATE {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "工作台数据已达到 16 MiB 上限；原数据保持可读",
        )
        .context("httpStatus", 413));
    }
    let _: WorkbenchState = codec::decode_json(&bytes, state_limits()).map_err(|_| {
        YssError::new(
            ErrorCode::InvalidInput,
            "工作台数据已达到结构容量上限；原数据保持可读",
        )
        .context("httpStatus", 413)
    })?;
    Ok(())
}

fn load(root: &Root) -> Result<(WorkbenchState, FileSnapshot)> {
    let file = match root.read_checked(&state_path()?, MAX_STATE) {
        Ok(file) => file,
        Err(e) if e.context.get("kind").is_some_and(|k| k == "NotFound") => {
            return Ok((WorkbenchState::default(), FileSnapshot::Missing));
        }
        Err(e) => return Err(e),
    };
    let state = super::migration::decode_state(&file.bytes, state_limits())
        .map_err(|e| invalid("工作台数据损坏；原文件已保留").context("detail", e.message))?;
    validate_state(&state)?;
    Ok((state, file.snapshot))
}

pub fn read_state(data_dir: &Path) -> Result<WorkbenchState> {
    Ok(read_state_with_records(data_dir, &[])?.0)
}

pub(crate) fn read_state_with_records(
    data_dir: &Path,
    kinds: &[&str],
) -> Result<(WorkbenchState, ExtensionRecords)> {
    let (state, records, _) = read_state_with_identity(data_dir, kinds)?;
    Ok((state, records))
}

// The Node service owns writes. Reuse the Rust projection only against its
// validated, active SQLite location and keep the normal Rust writer gate intact.
pub(super) fn read_node_projection(
    data_dir: &Path,
    kinds: &[&str],
) -> Result<Option<(WorkbenchState, ExtensionRecords)>> {
    let path = match std::fs::canonicalize(resolve_data_dir(Some(data_dir))?) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    reject_git(&path)?;
    let root = Root::open(&path)?;
    let marker = state_path()?;
    let file = match root.read_checked(&marker, MAX_STATE) {
        Ok(file) => file,
        Err(error)
            if error
                .context
                .get("kind")
                .is_some_and(|kind| kind == "NotFound") =>
        {
            return Ok(None);
        }
        Err(error) => return Err(error),
    };
    let value: serde_json::Value = codec::decode_json(&file.bytes, state_limits())?;
    if value.get("format").and_then(serde_json::Value::as_str) != Some("yss.workbench.node") {
        return Ok(None);
    }
    let private = root.read_private_checked(&marker, 16 * 1024)?;
    let database_id = value.get("databaseId").and_then(serde_json::Value::as_str);
    if value.get("version").and_then(serde_json::Value::as_u64) != Some(1)
        || value.get("phase").and_then(serde_json::Value::as_str) != Some("active")
        || private.snapshot != file.snapshot
        || private.bytes != file.bytes
    {
        return Err(YssError::new(
            ErrorCode::RecoveryRequired,
            "Node 工作台存储标记尚未确认",
        ));
    }
    let mut database = Database::open_node_projection(&root, &RelPath::new(DATABASE_NAME)?)?;
    if Some(database.identity().id.as_str()) != database_id {
        return Err(YssError::new(
            ErrorCode::RecoveryRequired,
            "Node 工作台数据库与存储标记不匹配",
        ));
    }
    let result = database.load_state_with_records(&root, kinds)?;
    let after = root.read_private_checked(&marker, 16 * 1024)?;
    if after.snapshot != private.snapshot || after.bytes != private.bytes {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "读取期间 Node 工作台存储标记发生变化",
        ));
    }
    Ok(Some(result))
}

pub(super) fn read_state_with_identity(
    data_dir: &Path,
    kinds: &[&str],
) -> Result<(WorkbenchState, ExtensionRecords, Option<String>)> {
    let storage = storage_migration::probe(data_dir)?;
    if matches!(storage, StorageState::Empty) {
        return Ok((WorkbenchState::default(), ExtensionRecords::new(), None));
    }
    let path = std::fs::canonicalize(resolve_data_dir(Some(data_dir))?)?;
    reject_git(&path)?;
    let root = Root::open(&path)?;
    match storage {
        StorageState::Empty => Ok((WorkbenchState::default(), ExtensionRecords::new(), None)),
        StorageState::Legacy => Ok((load(&root)?.0, ExtensionRecords::new(), None)),
        StorageState::Preparing(_) => Err(YssError::new(
            ErrorCode::RecoveryRequired,
            "迁移未完成；请启动新版工作台继续迁移",
        )),
        StorageState::Active(marker) => {
            let mut database = Database::open_read_only(&root, &RelPath::new(DATABASE_NAME)?)?;
            if database.identity() != &marker.identity() {
                return Err(YssError::new(
                    ErrorCode::RecoveryRequired,
                    "数据库与存储标记不匹配",
                ));
            }
            let (state, records) = database.load_state_with_records(&root, kinds)?;
            Ok((state, records, Some(marker.database_id)))
        }
    }
}
pub(crate) fn read_spec_runs(
    data_dir: &Path,
    spec_id: &str,
    request_id: Option<&str>,
    dsh_session_id: Option<&str>,
    cancel: &crate::cancel::Cancellation,
) -> Result<serde_json::Value> {
    if dsh_session_id.is_some_and(|id| !super::spec_edit::valid_dsh_session_id(id, spec_id)) {
        return Err(super::sources::invalid("DSH 原生草稿会话与 Spec 不匹配"));
    }
    let StorageState::Active(marker) = storage_migration::probe(data_dir)? else {
        super::sources::spec(&read_state(data_dir)?, spec_id)?;
        return Ok(serde_json::json!({ "total": 0, "items": [] }));
    };
    let path = std::fs::canonicalize(resolve_data_dir(Some(data_dir))?)?;
    reject_git(&path)?;
    let root = Root::open(&path)?;
    let mut database = Database::open_read_only(&root, &RelPath::new(DATABASE_NAME)?)?;
    if database.identity() != &marker.identity() {
        return Err(YssError::new(
            ErrorCode::RecoveryRequired,
            "数据库与存储标记不匹配",
        ));
    }

    let kinds: &[_] = if request_id.is_some() || dsh_session_id.is_some() {
        &[
            super::spec_edit::RECORD,
            super::spec_edit::REVIEW_RECORD,
            super::spec_edit::proposal::RECORD,
        ]
    } else {
        &[
            "agentRun",
            "job",
            super::spec_edit::RECORD,
            super::spec_edit::REVIEW_RECORD,
            super::spec_edit::proposal::RECORD,
        ]
    };
    let (state, records) = database.load_state_with_records(&root, kinds)?;
    super::sources::spec(&state, spec_id)?;
    let mut proposals = Vec::new();
    for (key, payload) in records
        .get(super::spec_edit::proposal::RECORD)
        .into_iter()
        .flatten()
    {
        cancel.check()?;
        if request_id.is_some_and(|id| id != key) {
            continue;
        }
        let proposal: super::spec_edit::proposal::Proposal = serde_json::from_str(payload)
            .map_err(|_| super::sources::invalid("修改建议记录无效"))?;
        let written = records
            .get(super::spec_edit::RECORD)
            .is_some_and(|edits| edits.iter().any(|(id, _)| id == key));
        if !written && proposal.matches(spec_id, dsh_session_id) {
            proposals.push(proposal);
        }
    }
    let mut reviews = Vec::new();
    for (key, payload) in records
        .get(super::spec_edit::REVIEW_RECORD)
        .into_iter()
        .flatten()
    {
        cancel.check()?;
        if request_id.is_some_and(|id| key != id) {
            continue;
        }
        let receipt: super::spec_edit::ReviewReceipt =
            serde_json::from_str(payload).map_err(|_| super::sources::invalid("只读回执无效"))?;
        if receipt.spec_id == spec_id
            && dsh_session_id.is_none_or(|id| receipt.dsh_session_id.as_deref() == Some(id))
        {
            reviews.push(receipt);
        }
    }
    if let Some(id) = request_id {
        let edit = records
            .get(super::spec_edit::RECORD)
            .and_then(|records| records.iter().find(|(key, _)| key == id))
            .map(|(_, payload)| serde_json::from_str::<super::spec_edit::Receipt>(payload))
            .transpose()
            .map_err(|_| super::sources::invalid("本地编辑回执无效"))?;
        let items: Vec<_> = edit
            .into_iter()
            .filter(|receipt| receipt.spec_id == spec_id)
            .filter(|receipt| {
                dsh_session_id.is_none_or(|id| receipt.dsh_session_id.as_deref() == Some(id))
            })
            .map(|receipt| receipt.history())
            .chain(reviews.iter().map(super::spec_edit::ReviewReceipt::history))
            .chain(
                proposals
                    .iter()
                    .map(super::spec_edit::proposal::Proposal::history),
            )
            .collect();
        root.revalidate()?;
        return Ok(serde_json::json!({ "total": items.len(), "items": items }));
    }
    let mut jobs = Vec::new();
    for (_, payload) in records.get("job").into_iter().flatten() {
        cancel.check()?;
        let job: super::jobs::JobRecord =
            serde_json::from_str(payload).map_err(|_| super::sources::invalid("作业记录无效"))?;
        if job.kind == "agent" && job.agent_spec_id.as_deref() == Some(spec_id) {
            jobs.push(job);
        }
    }
    jobs.sort_unstable_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    let mut edits = Vec::new();
    for (_, payload) in records.get(super::spec_edit::RECORD).into_iter().flatten() {
        cancel.check()?;
        let receipt: super::spec_edit::Receipt = serde_json::from_str(payload)
            .map_err(|_| super::sources::invalid("本地编辑回执无效"))?;
        if receipt.spec_id == spec_id
            && dsh_session_id.is_none_or(|id| receipt.dsh_session_id.as_deref() == Some(id))
        {
            edits.push(receipt);
        }
    }
    let run_records = records.get("agentRun");
    let mut items = Vec::new();
    for job in jobs.iter().take(20) {
        cancel.check()?;
        let run: Option<super::agent::AgentRun> = job
            .agent_run_id
            .as_ref()
            .and_then(|id| run_records?.iter().find(|(key, _)| key == id))
            .map(|(_, payload)| serde_json::from_str(payload))
            .transpose()
            .map_err(|_| super::sources::invalid("执行历史无效"))?;
        let writes = database.confirmed_write_events(&job.id)?;
        items.push((
            job.created_at.clone(),
            serde_json::json!({
                "id": job.id,
                "runId": job.agent_run_id,
                "specDigest": run.as_ref()
                    .filter(|run| run.job_id == job.id)
                    .and_then(|run| run.spec_digest.as_ref()),
                "status": job.status,
                "host": job.agent_host,
                "updatedAt": job.updated_at,
                "writes": writes,
            }),
        ));
    }
    let total = jobs.len() + edits.len() + reviews.len() + proposals.len();
    items.extend(
        edits
            .into_iter()
            .map(|receipt| (receipt.created_at.clone(), receipt.history())),
    );
    items.extend(
        proposals
            .iter()
            .map(|proposal| (proposal.created_at().to_owned(), proposal.history())),
    );
    items.extend(
        reviews
            .into_iter()
            .map(|receipt| (receipt.created_at.clone(), receipt.history())),
    );
    items.sort_by(|a, b| b.0.cmp(&a.0));
    let items: Vec<_> = items.into_iter().take(20).map(|(_, item)| item).collect();
    root.revalidate()?;
    Ok(serde_json::json!({ "total": total, "items": items }))
}
impl Store {
    pub fn open(data_dir: &Path) -> Result<Self> {
        let path = prepare_dir(data_dir)?;
        let lock = fs::lock_file(Root::open(&path)?, &RelPath::new("lock")?).map_err(|e| {
            if e.code == ErrorCode::Locked {
                YssError::new(
                    ErrorCode::Locked,
                    "工作台已运行；迁移须先退出旧工作台，再重试",
                )
            } else {
                e
            }
        })?;
        let storage = storage_migration::ensure_sqlite(&lock)?;
        let marker = storage.active_snapshot(&lock.root)?;
        let mut database = Database::open_read_write(
            &lock.root,
            &RelPath::new(DATABASE_NAME)?,
            &storage.identity(),
            &marker,
        )?;
        let state = database.load_state(&lock.root)?;
        if state
            .projects
            .iter()
            .any(|p| path.starts_with(&p.root_path))
        {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "数据目录不能位于登记项目内",
            ));
        }
        database.upgrade_schema(&lock.root, &marker)?;
        Ok(Self {
            database,
            state,
            marker,
            uncertain: false,
            projection_generation: 0,
            projection_changed: Arc::new(Notify::new()),
            activity_changed: Arc::new(Notify::new()),
            job_event_subscribers: BTreeMap::new(),
            pending_finalizations: BTreeSet::new(),
            #[cfg(any(
                all(target_os = "macos", target_arch = "aarch64"),
                all(target_os = "windows", target_arch = "x86_64")
            ))]
            job_deltas: BTreeMap::new(),
            lock,
        })
    }
    pub fn state(&self) -> &WorkbenchState {
        &self.state
    }
    pub fn data_dir(&self) -> &Path {
        &self.lock.root.path
    }
    pub(super) fn projection_stamp(&self) -> (u64, u64) {
        (self.state.revision, self.projection_generation)
    }
    pub(super) fn projection_notification(&self) -> Arc<Notify> {
        self.projection_changed.clone()
    }
    pub(super) fn activity_notification(&self) -> Arc<Notify> {
        self.activity_changed.clone()
    }
    pub(super) fn capture_read_records(&mut self, kinds: &[&str]) -> Result<ExtensionRecords> {
        if self.uncertain {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "存储状态待核实，请重启工作台",
            ));
        }
        if self
            .lock
            .root
            .read_checked(&state_path()?, 16 * 1024)?
            .snapshot
            != self.marker
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "存储标记已改变，请重启核实",
            ));
        }
        self.database
            .read_records_at_revision(&self.lock.root, self.state.revision, kinds)
    }
    pub(super) fn verified_revision(&mut self) -> Result<u64> {
        self.capture_read_records(&[])?;
        Ok(self.state.revision)
    }

    fn notify_activity(&self, effects: &CommitEffects) {
        if effects.records.iter().any(|write| {
            matches!(
                write.kind.as_str(),
                "job"
                    | "agentRun"
                    | "agentRound"
                    | "agentReviewAttempt"
                    | "agentReviewReceipt"
                    | "agentAcceptance"
                    | "agentQueue"
                    | "externalLink"
            )
        }) {
            self.activity_changed.notify_one();
        }
    }
    pub fn commit(&mut self, expected_revision: u64, next: WorkbenchState) -> Result<u64> {
        self.commit_with_effects(expected_revision, next, &CommitEffects::default())
    }
    pub(crate) fn commit_with_effects(
        &mut self,
        expected_revision: u64,
        mut next: WorkbenchState,
        effects: &CommitEffects,
    ) -> Result<u64> {
        if self.uncertain {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "写入结果待确认；请重启工作台后核实",
            ));
        }
        if expected_revision != self.state.revision {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "内容已被其他窗口修改；请刷新后重新提交",
            )
            .context("revision", self.state.revision));
        }
        if self
            .lock
            .root
            .read_checked(&state_path()?, 16 * 1024)?
            .snapshot
            != self.marker
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "存储标记已被外部修改，请重启核实",
            ));
        }
        if next == self.state && effects.records.is_empty() && effects.blobs.is_empty() {
            return Ok(expected_revision);
        }
        next.revision = expected_revision
            .checked_add(1)
            .ok_or_else(|| invalid("revision 已溢出"))?;
        if let Err(error) = self.database.commit_delta(
            &self.lock.root,
            expected_revision,
            &self.state,
            &next,
            effects,
        ) {
            self.uncertain = error.code == ErrorCode::RecoveryRequired;
            return Err(error);
        }
        if !self
            .lock
            .root
            .read_checked(&state_path()?, 16 * 1024)
            .is_ok_and(|f| f.snapshot == self.marker)
        {
            self.uncertain = true;
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "提交后存储标记改变，请重启核实，勿重复提交",
            ));
        }
        self.state = next;
        self.projection_changed.notify_one();
        self.notify_activity(effects);
        for write in &effects.records {
            if write.kind == "job" && write.payload.is_none() {
                self.wake_job_stream(&write.id);
            }
        }
        Ok(self.state.revision)
    }
    pub fn record<T: serde::de::DeserializeOwned>(
        &mut self,
        kind: &str,
        id: &str,
    ) -> Result<Option<T>> {
        self.database
            .read_record(kind, id)?
            .map(|payload| serde_json::from_str(&payload).map_err(|_| invalid("扩展记录格式无效")))
            .transpose()
    }
    pub fn record_entries<T: serde::de::DeserializeOwned>(
        &mut self,
        kind: &str,
    ) -> Result<Vec<(String, T)>> {
        self.database
            .read_records(kind)?
            .into_iter()
            .map(|(id, payload)| {
                Ok((
                    id,
                    serde_json::from_str(&payload).map_err(|_| invalid("扩展记录格式无效"))?,
                ))
            })
            .collect()
    }
    pub(crate) fn has_record(&self, kind: &str, id: &str) -> Result<bool> {
        self.database.has_record(kind, id)
    }
    pub fn records<T: serde::de::DeserializeOwned>(&mut self, kind: &str) -> Result<Vec<T>> {
        self.record_payloads(kind)?
            .into_iter()
            .map(|(_, payload)| {
                serde_json::from_str(&payload).map_err(|_| invalid("扩展记录格式无效"))
            })
            .collect()
    }
    pub(super) fn record_payloads(&self, kind: &str) -> Result<Vec<(String, String)>> {
        self.database.read_records(kind)
    }
    pub(super) fn job_by_request(&self, id: &str) -> Result<Option<super::jobs::JobRecord>> {
        self.database
            .job_by_request(id)?
            .map(|payload| serde_json::from_str(&payload).map_err(|_| invalid("作业记录格式无效")))
            .transpose()
    }
    pub(super) fn active_jobs(&self) -> Result<Vec<super::jobs::JobRecord>> {
        self.database
            .active_jobs()?
            .into_iter()
            .map(|payload| serde_json::from_str(&payload).map_err(|_| invalid("作业记录格式无效")))
            .collect()
    }

    pub(super) fn has_active_job_for_session(&self, id: &str) -> Result<bool> {
        self.database.has_active_job_for_session(id)
    }
    pub fn put_record<T: serde::Serialize>(
        &mut self,
        kind: &str,
        id: &str,
        value: &T,
    ) -> Result<()> {
        self.put_record_with_event(kind, id, value, None)
    }
    pub(crate) fn put_record_with_event<T: serde::Serialize>(
        &mut self,
        kind: &str,
        id: &str,
        value: &T,
        event: Option<EventWrite<'_>>,
    ) -> Result<()> {
        let effects = CommitEffects {
            records: vec![RecordWrite {
                kind: kind.into(),
                id: id.into(),
                payload: Some(
                    serde_json::to_string(value).map_err(|_| invalid("扩展记录编码失败"))?,
                ),
            }],
            blobs: Vec::new(),
        };
        self.write_extensions_with(&effects, event.map(ExtensionChange::Event))
    }
    pub fn delete_record(&mut self, kind: &str, id: &str) -> Result<()> {
        self.write_extensions(&CommitEffects {
            records: vec![RecordWrite {
                kind: kind.into(),
                id: id.into(),
                payload: None,
            }],
            blobs: Vec::new(),
        })
    }
    pub(crate) fn write_extensions(&mut self, effects: &CommitEffects) -> Result<()> {
        self.write_extensions_with(effects, None)
    }

    /// Commit related extension records and a job event in one SQLite transaction.
    pub(super) fn write_extensions_with_event(
        &mut self,
        effects: &CommitEffects,
        event: EventWrite<'_>,
    ) -> Result<()> {
        self.write_extensions_with(effects, Some(ExtensionChange::Event(event)))
    }

    pub(super) fn delete_job_history(
        &mut self,
        agent_run_id: Option<&str>,
        job_ids: &BTreeSet<String>,
        records: Vec<RecordWrite>,
    ) -> Result<()> {
        self.write_extensions_with(
            &CommitEffects {
                records,
                blobs: Vec::new(),
            },
            Some(ExtensionChange::DeleteJobHistory {
                agent_run_id,
                job_ids,
            }),
        )
    }

    fn write_extensions_with(
        &mut self,
        effects: &CommitEffects,
        change: Option<ExtensionChange<'_>>,
    ) -> Result<()> {
        let event = match &change {
            Some(ExtensionChange::Event(event)) => Some((event.job_id, event.kind)),
            _ => None,
        };
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        if let Some((job_id, _)) = event {
            self.flush_job_delta(job_id)?;
        }
        if self.uncertain {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "写入结果待确认，请重启核实",
            ));
        }
        if self
            .lock
            .root
            .read_checked(&state_path()?, 16 * 1024)?
            .snapshot
            != self.marker
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "存储标记已改变，请重启核实",
            ));
        }
        let deleted_jobs = match &change {
            Some(ExtensionChange::DeleteJobHistory { job_ids, .. }) => Some(*job_ids),
            _ => None,
        };
        let result = self
            .database
            .write_records(&self.lock.root, effects, change);
        if result.is_ok() {
            if effects.records.iter().any(|write| {
                super::progress::RECORD_KINDS.contains(&write.kind.as_str())
                    || matches!(
                        write.kind.as_str(),
                        super::materials::SNAPSHOTS
                            | super::materials::REVIEWS
                            | super::issue_lifecycle::BINDINGS
                            | super::research_sources::KIND
                    )
            }) {
                self.projection_generation = self.projection_generation.wrapping_add(1);
                self.projection_changed.notify_one();
            }
            self.notify_activity(effects);
            if let Some((job_id, kind)) = event {
                self.notify_job_event(job_id, kind);
            }
            if let Some(job_ids) = deleted_jobs {
                self.activity_changed.notify_one();
                for job_id in job_ids {
                    #[cfg(any(
                        all(target_os = "macos", target_arch = "aarch64"),
                        all(target_os = "windows", target_arch = "x86_64")
                    ))]
                    self.job_deltas.remove(job_id);
                    self.pending_finalizations.remove(job_id);
                    self.wake_job_stream(job_id);
                }
            }
        }
        if result
            .as_ref()
            .is_err_and(|error| error.code == ErrorCode::RecoveryRequired)
        {
            self.uncertain = true;
        }
        result
    }

    pub(super) fn subscribe_job_events(&mut self, job_id: &str) -> Arc<Notify> {
        if let Some(notify) = self
            .job_event_subscribers
            .get(job_id)
            .and_then(Weak::upgrade)
        {
            return notify;
        }
        self.job_event_subscribers
            .retain(|_, notify| notify.strong_count() != 0);
        let notify = Arc::new(Notify::new());
        self.job_event_subscribers
            .insert(job_id.into(), Arc::downgrade(&notify));
        notify
    }

    pub(super) fn job_finalization_pending(&self, id: &str) -> bool {
        self.pending_finalizations.contains(id)
    }

    pub(super) fn notify_job_finalization(&mut self, id: &str, pending: bool) {
        if pending {
            self.pending_finalizations.insert(id.to_owned());
        } else {
            self.pending_finalizations.remove(id);
        }
        self.wake_job_stream(id);
        self.activity_changed.notify_one();
    }

    pub(super) fn confirmed_finished_event(
        &self,
        id: &str,
        after: u64,
        payload: &serde_json::Value,
    ) -> Result<bool> {
        let root = &self.lock.root;
        if root.read_checked(&state_path()?, 16 * 1024)?.snapshot != self.marker {
            return Ok(false);
        }
        self.database.revalidate(root)?;
        let database = Database::open_read_only(root, &RelPath::new(DATABASE_NAME)?)?;
        if database.identity() != self.database.identity() {
            return Ok(false);
        }
        let record = database
            .read_record("job", id)?
            .map(|value| serde_json::from_str::<super::jobs::JobRecord>(&value))
            .transpose()
            .map_err(|_| invalid("无法核对作业终态记录"))?;
        let matched = record
            .is_some_and(|job| serde_json::to_value(job).is_ok_and(|record| &record == payload))
            && database
                .events_through(id, after, i64::MAX as u64)?
                .iter()
                .any(|event| event.kind == "finished" && &event.payload == payload);
        self.database.revalidate(root)?;
        Ok(matched && root.read_checked(&state_path()?, 16 * 1024)?.snapshot == self.marker)
    }

    fn wake_job_stream(&self, job_id: &str) {
        if let Some(notify) = self
            .job_event_subscribers
            .get(job_id)
            .and_then(Weak::upgrade)
        {
            notify.notify_waiters();
        }
    }

    fn notify_job_event(&self, job_id: &str, kind: &str) {
        self.wake_job_stream(job_id);
        if matches!(
            kind,
            "inputRequested" | "inputResolved" | "piQuestionResult"
        ) {
            self.activity_changed.notify_one();
        }
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn append_pi_delta(
        &mut self,
        job_id: &str,
        kind: &'static str,
        item_id: &str,
        text: &str,
        immediate: bool,
    ) -> Result<Option<Instant>> {
        if immediate || text.len() >= DELTA_BYTES {
            self.append_event(
                job_id,
                kind,
                &serde_json::json!({"itemId":item_id,"delta":text}),
            )?;
            return Ok(None);
        }
        let now = Instant::now();
        if self.job_deltas.get(job_id).is_some_and(|batch| {
            batch.kind != kind
                || batch.item_id != item_id
                || now >= batch.deadline
                || batch.text.len() + text.len() > DELTA_BYTES
        }) {
            self.flush_job_delta(job_id)?;
        }
        let batch = self
            .job_deltas
            .entry(job_id.into())
            .or_insert_with(|| BufferedDelta {
                kind,
                item_id: item_id.into(),
                text: String::new(),
                deadline: now + DELTA_WINDOW,
            });
        batch.text.push_str(text);
        let deadline = batch.deadline;
        if batch.text.len() == DELTA_BYTES || Instant::now() >= deadline {
            self.flush_job_delta(job_id)?;
            return Ok(None);
        }
        Ok(Some(deadline))
    }

    #[cfg(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    ))]
    pub(super) fn flush_job_delta(&mut self, job_id: &str) -> Result<()> {
        let Some(batch) = self.job_deltas.remove(job_id) else {
            return Ok(());
        };
        let payload = serde_json::json!({"itemId":batch.item_id,"delta":batch.text});
        if let Err(error) = self.persist_event(job_id, batch.kind, &payload) {
            self.job_deltas.insert(job_id.into(), batch);
            return Err(error);
        }
        Ok(())
    }

    pub fn append_event(
        &mut self,
        job_id: &str,
        kind: &str,
        payload: &serde_json::Value,
    ) -> Result<u64> {
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        self.flush_job_delta(job_id)?;
        self.persist_event(job_id, kind, payload)
    }

    fn persist_event(
        &mut self,
        job_id: &str,
        kind: &str,
        payload: &serde_json::Value,
    ) -> Result<u64> {
        if self.uncertain {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "写入结果待核实，请重启工作台",
            ));
        }
        if self
            .lock
            .root
            .read_checked(&state_path()?, 16 * 1024)?
            .snapshot
            != self.marker
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "存储标记已改变，请重启核实",
            ));
        }
        let result = self.database.append_event(
            &self.lock.root,
            job_id,
            kind,
            &serde_json::to_string(payload).map_err(|_| invalid("作业事件编码失败"))?,
            &super::sources::now(),
        );
        if result.is_ok() {
            self.notify_job_event(job_id, kind);
        }
        if result
            .as_ref()
            .is_err_and(|error| error.code == ErrorCode::RecoveryRequired)
        {
            self.uncertain = true;
        }
        result
    }
    pub fn events(&mut self, job_id: &str, after: u64) -> Result<Vec<super::jobs::JobEvent>> {
        self.events_through(job_id, after, i64::MAX as u64)
    }
    pub(crate) fn events_through(
        &self,
        job_id: &str,
        after: u64,
        through: u64,
    ) -> Result<Vec<super::jobs::JobEvent>> {
        self.database.events_through(job_id, after, through)
    }

    pub(crate) fn bot_trace_events_through(
        &self,
        job_id: &str,
        after: u64,
        through: u64,
    ) -> Result<Vec<super::jobs::JobEvent>> {
        self.database
            .bot_trace_events_through(job_id, after, through)
    }

    pub(crate) fn file_activity_events(
        &self,
        job_id: &str,
    ) -> Result<Vec<(String, serde_json::Value)>> {
        self.database.file_activity_events(job_id)
    }

    pub(crate) fn last_event_id(&self, job_id: &str) -> Result<u64> {
        self.database.last_event_id(job_id)
    }

    /// Capture a stable event boundary while the caller holds the Store mutex.
    pub(crate) fn desktop_notification_baseline(&mut self) -> Result<serde_json::Value> {
        let cursor = self.database.desktop_notification_cursor()?;
        let event_count = self.database.desktop_notification_event_count(cursor)?;
        Ok(serde_json::json!({"cursor": cursor, "eventCount": event_count}))
    }

    pub(crate) fn desktop_notification_pending_page(
        &mut self,
        baseline: u64,
        event_count: u64,
        after: u64,
    ) -> Result<serde_json::Value> {
        if baseline > i64::MAX as u64 || after > baseline || event_count > i64::MAX as u64 {
            return Err(YssError::new(ErrorCode::InvalidInput, "作业通知基线无效"));
        }
        if self.database.desktop_notification_event_count(baseline)? != event_count {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "作业通知基线已变化，请重新读取",
            )
            .context("httpStatus", 409));
        }
        let (items, has_more) = self
            .database
            .desktop_notification_pending_page(baseline, after)?;
        let next_after = if has_more {
            items.last().map_or(after, |event| event.event_id)
        } else {
            baseline
        };
        Ok(serde_json::json!({"items": items, "nextAfter": next_after, "hasMore": has_more}))
    }

    pub(crate) fn desktop_notification_page(&mut self, after: u64) -> Result<serde_json::Value> {
        if after > i64::MAX as u64 {
            return Err(YssError::new(ErrorCode::InvalidInput, "作业事件游标无效"));
        }
        let (items, has_more) = self.database.desktop_notification_events(after)?;
        let next_after = if has_more {
            items.last().map_or(after, |event| event.id)
        } else {
            after.max(self.database.desktop_notification_cursor()?)
        };
        Ok(serde_json::json!({"items": items, "nextAfter": next_after, "hasMore": has_more}))
    }

    pub(crate) fn desktop_notification_pending(
        &mut self,
        job_id: &str,
    ) -> Result<serde_json::Value> {
        let job = self
            .record::<super::jobs::JobRecord>("job", job_id)?
            .ok_or_else(|| {
                YssError::new(ErrorCode::InvalidInput, "执行记录不存在").context("httpStatus", 404)
            })?;
        let pending = if job.terminal() {
            Vec::new()
        } else {
            self.database.desktop_notification_pending(job_id)?
        };
        let items = pending.into_iter().map(|(event_id, request_id)| {
            serde_json::json!({"eventId": event_id, "requestId": request_id})
        }).collect::<Vec<_>>();
        Ok(serde_json::json!({"items": items}))
    }
    pub(crate) fn run_event(&self, job_id: &str) -> Result<Option<serde_json::Value>> {
        self.database.run_event(job_id)
    }
    pub(super) fn ci_evidence(&self, job_id: &str) -> Result<Option<serde_json::Value>> {
        self.database.ci_evidence(job_id)
    }
    pub(super) fn continuation_tasks(
        &self,
        run_id: &str,
        job_id: &str,
        per_project_limit: usize,
    ) -> Result<Vec<serde_json::Value>> {
        self.database
            .continuation_tasks(run_id, job_id, per_project_limit)
    }
    pub(super) fn continuation_response_ids(
        &self,
        job_id: &str,
        limit: usize,
    ) -> Result<Vec<String>> {
        self.database.continuation_response_ids(job_id, limit)
    }
    pub(crate) fn agent_question_events(&self, job_id: &str) -> Result<Vec<super::jobs::JobEvent>> {
        self.database.agent_question_events(job_id)
    }
    pub fn has_events_after(&self, job_id: &str, after: u64) -> Result<bool> {
        self.database.has_events_after(job_id, after)
    }
    pub(crate) fn blob(&self, digest: &str) -> Result<Vec<u8>> {
        self.database.blob(digest)
    }
    pub fn get_blob(&self, digest: &str) -> Result<Vec<u8>> {
        self.database.blob(digest)
    }
    pub fn put_blob(&mut self, bytes: &[u8]) -> Result<String> {
        let digest = crate::model::Sha256::of(bytes).as_str().to_owned();
        self.write_extensions(&CommitEffects {
            records: Vec::new(),
            blobs: vec![(digest.clone(), bytes.to_vec())],
        })?;
        Ok(digest)
    }
    pub(super) fn has_pending_finalizations(&self) -> bool {
        !self.pending_finalizations.is_empty()
    }

    pub(super) fn has_storage_records(&self, kind: &str) -> Result<bool> {
        Ok(self.database.count_records(kind)? != 0)
    }

    pub(super) fn storage_preview(
        &mut self,
        scope: &super::storage_maintenance::Scope,
        cancel: &crate::cancel::Cancellation,
    ) -> Result<super::storage_maintenance::Preview> {
        self.verified_revision()?;
        self.database.maintenance_preview(
            &self.lock.root,
            &self.marker,
            self.state.revision,
            scope,
            cancel,
        )
    }

    pub(super) fn storage_archive_batch(
        &mut self,
        cutoff: &str,
        after: u64,
    ) -> Result<Vec<super::jobs::JobEvent>> {
        self.verified_revision()?;
        let events = self.database.maintenance_archive_batch(cutoff, after)?;
        self.verified_revision()?;
        Ok(events)
    }

    pub(super) fn storage_remove(
        &mut self,
        selection: super::storage_maintenance::Removal<'_>,
        cancel: &crate::cancel::Cancellation,
    ) -> Result<super::storage_maintenance::Preview> {
        self.verified_revision()?;
        let result = self.database.maintenance_remove(
            &self.lock.root,
            &self.marker,
            self.state.revision,
            selection,
            cancel,
        );
        if result
            .as_ref()
            .is_err_and(|error| error.code == ErrorCode::RecoveryRequired)
        {
            self.uncertain = true;
        }
        result
    }

    pub(super) fn storage_database_bytes(&self) -> Result<u64> {
        self.database.maintenance_database_bytes()
    }

    pub(super) fn compact_storage(&mut self) -> Result<u64> {
        self.verified_revision()?;
        let result =
            self.database
                .maintenance_compact(&self.lock.root, &self.marker, self.state.revision);
        if result
            .as_ref()
            .is_err_and(|error| error.code == ErrorCode::RecoveryRequired)
        {
            self.uncertain = true;
        }
        result
    }

    pub fn storage_usage(&self) -> Result<serde_json::Value> {
        self.database.storage_usage()
    }
}
