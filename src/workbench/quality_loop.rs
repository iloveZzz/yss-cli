use super::{
    agent::{AgentHost, AgentStartRequest, ProjectAccess, ProjectMode},
    agent_protocol::PiModel,
    jobs::{self, JobContext, JobManager, JobRecord},
    model::{Action, ContentStatus, MutationRequest, Stage, Status},
    progress::{
        self, AcceptanceRule, BeginGoalInput, ConfirmationDecision, DeliveryTargetKind, GoalRecord,
        ProgressReportInput, ProjectVersion, ReviewState,
    },
    service, sources,
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    model::{RelPath, Sha256},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

const GRANT: &str = "localQualityDelegation";
const PROJECT_LIMIT: &str = "localQualityBudget";
const DEFAULT_LIMIT: usize = 3;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Delegation {
    spec_id: String,
    round_id: String,
    goal_scope: String,
    adopted_spec: String,
    #[serde(default)]
    authorized_acceptance: BTreeMap<String, AcceptanceRule>,
    source_job_id: String,
    runtime_identity: Option<String>,
    project_access: Vec<ProjectAccess>,
    allow_verification: bool,
    authorized_at: String,
    paused: bool,
    #[serde(default)]
    revoked: BTreeSet<String>,
    #[serde(default)]
    priority: Vec<String>,
    #[serde(default)]
    backup: Option<BackupTool>,
    limit: Option<usize>,
    #[serde(default)]
    attempts: Vec<Attempt>,
    problem: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum AttemptState {
    Reserved,
    Dispatched,
    NotDispatched,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "reference")]
enum Issue {
    Acceptance(String),
    Regression(String),
    Review(String),
}

impl Issue {
    fn repair(&self) -> bool {
        !matches!(self, Self::Review(_))
    }

    fn name(&self) -> &str {
        match self {
            Self::Acceptance(value) | Self::Regression(value) | Self::Review(value) => value,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    request_id: String,
    issue: Issue,
    report_id: String,
    project_id: String,
    goal_version: String,
    candidate: Vec<ProjectVersion>,
    basis: String,
    #[serde(default)]
    observation: String,
    explanation: String,
    state: AttemptState,
    job_id: Option<String>,
    problem: Option<String>,
    #[serde(default)]
    backup: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resumed_from: Option<String>,
    #[serde(default)]
    tool_unavailable: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Work {
    key: String,
    request_id: String,
    project_id: String,
    goal_version: String,
    candidate: Vec<ProjectVersion>,
    issue: Issue,
    #[serde(default)]
    backup_identity: Option<String>,
}

impl Work {
    pub(super) fn goal_version(&self) -> &str {
        &self.goal_version
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub(super) fn is_backup(&self) -> bool {
        self.backup_identity.is_some()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BackupTool {
    host: AgentHost,
    model: PiModel,
    runtime_identity: String,
    project_id: String,
    repository_key: Option<Sha256>,
    checkout: Option<Sha256>,
    share_spec_context: bool,
    edit: bool,
}

fn key(spec: &str, round: &str) -> String {
    format!("{spec}:{round}")
}

fn fingerprint(value: impl Serialize) -> String {
    Sha256::of(&serde_json::to_vec(&value).expect("quality record serializable"))
        .as_str()
        .into()
}

fn scope(goal: &GoalRecord) -> String {
    let goal = &goal.goal;
    let participants: BTreeSet<_> = goal
        .participants
        .iter()
        .map(|p| (&p.project_id, p.role))
        .collect();
    fingerprint((
        &goal.scope,
        goal.target.kind,
        &goal.target.reference,
        participants,
    ))
}

pub(super) fn begin(
    store: &mut Store,
    request: &mut AgentStartRequest,
    digest: String,
    origin: &str,
    cancel: &Cancellation,
) -> Result<()> {
    let snapshot = service::snapshot_for_spec(store, &request.spec_id, cancel)?;
    let spec = snapshot
        .specs
        .first()
        .ok_or_else(|| sources::missing("Spec 未登记"))?;
    if spec.content.confirmed_version.as_ref().is_none()
        || spec.content.artifact_digest.as_deref() != Some(&digest)
        || spec.content.status != ContentStatus::Confirmed
    {
        return Err(sources::invalid("自动续修需要当前版本的业务规格已确认"));
    }
    let result = service::mutate(
        store,
        MutationRequest {
            expected_revision: store.state().revision,
            request_id: Some(format!("quality-origin-{origin}")),
            expected_target: None,
            action: Action::BeginLifecycleGoal {
                input: BeginGoalInput {
                    spec_id: request.spec_id.clone(),
                    spec_digest: digest,
                    stage: Stage::Implementation,
                    local_acceptance: true,
                },
            },
        },
    )?;
    request.bind_local_acceptance(
        result
            .goal_version
            .ok_or_else(|| sources::invalid("未能读取本轮目标"))?,
    );
    Ok(())
}

pub(super) fn remember_origin(
    store: &mut Store,
    spec_id: &str,
    version: &str,
    job_id: &str,
    runtime: Option<String>,
    access: Vec<ProjectAccess>,
    sandbox_commands: bool,
) -> Result<()> {
    let records = progress::load(store)?;
    let goal = progress::goal(&records, spec_id)
        .filter(|goal| {
            goal.goal_version == version && goal.goal.target.kind == DeliveryTargetKind::Local
        })
        .ok_or_else(|| sources::invalid("本地验收目标变化，请核对授权后继续"))?;
    let round_id = progress::goal_round_id(&records, goal);
    let id = key(spec_id, &round_id);
    let previous = store.record::<Delegation>(GRANT, &id)?;
    if previous
        .as_ref()
        .is_some_and(|grant| grant.source_job_id == job_id)
    {
        return Ok(());
    }
    let mut authorized_acceptance = match &goal.adopted_acceptance {
        Some(rules) => rules.clone(),
        None => {
            let snapshot = service::snapshot_for_spec(store, spec_id, &Cancellation::new())?;
            let spec = snapshot
                .specs
                .into_iter()
                .find(|spec| {
                    spec.record.id == spec_id
                        && spec.content.status == ContentStatus::Confirmed
                        && spec.content.artifact_digest.as_deref()
                            == Some(goal.goal.spec_digest.as_str())
                })
                .ok_or_else(|| sources::invalid("旧目标的采用版本已变化，请先核对本轮授权"))?;
            spec.source_acceptance_rules
        }
    };
    authorized_acceptance.retain(|reference, _| {
        !goal
            .goal
            .acceptance_exclusions
            .iter()
            .any(|item| item.reference == *reference)
    });
    let grant = Delegation {
        spec_id: spec_id.into(),
        round_id,
        goal_scope: scope(goal),
        adopted_spec: goal.goal.spec_digest.clone(),
        authorized_acceptance,
        source_job_id: job_id.into(),
        runtime_identity: runtime,
        project_access: access,
        allow_verification: sandbox_commands,
        authorized_at: sources::now(),
        paused: false,
        revoked: BTreeSet::new(),
        priority: previous
            .as_ref()
            .map_or_else(Vec::new, |grant| grant.priority.clone()),
        backup: previous.as_ref().and_then(|grant| grant.backup.clone()),
        limit: previous.as_ref().and_then(|grant| grant.limit),
        attempts: previous.map_or_else(Vec::new, |grant| grant.attempts),
        problem: None,
    };
    store.put_record(GRANT, &id, &grant)
}

fn delivery_recorded(
    records: &progress::ProgressRecords,
    goal: &GoalRecord,
    grant: &Delegation,
) -> bool {
    records.decisions.iter().any(|item| {
        item.confirmation.spec_id == grant.spec_id
            && item.confirmation.stage == Stage::Delivery
            && item.confirmation.decision == ConfirmationDecision::Confirm
            && progress::ordered_time(&item.recorded_at)
                >= progress::ordered_time(&grant.authorized_at)
            && records.goals.iter().any(|entry| {
                entry.goal.spec_id == grant.spec_id
                    && entry.goal_version == item.confirmation.goal_version
                    && progress::goal_round_id(records, entry)
                        == progress::goal_round_id(records, goal)
            })
    })
}

fn current_goal<'a>(
    records: &'a progress::ProgressRecords,
    grant: &Delegation,
) -> Result<&'a GoalRecord> {
    let goal = progress::goal(records, &grant.spec_id)
        .filter(|goal| progress::goal_round_id(records, goal) == grant.round_id)
        .ok_or_else(|| sources::invalid("当前轮已变化，原委托保持历史"))?;
    if scope(goal) != grant.goal_scope
        || progress::is_goal_canceled(records, &grant.spec_id, &goal.goal_version)
    {
        return Err(sources::invalid("采用范围、终点或轮次状态已变化"));
    }
    Ok(goal)
}

fn verify_open(store: &mut Store, grant: &Delegation) -> Result<GoalRecord> {
    if grant.paused {
        return Err(sources::invalid("本轮已暂停自动接续"));
    }
    verify_adopted_goal(store, grant)
}

fn verify_adopted_goal(store: &mut Store, grant: &Delegation) -> Result<GoalRecord> {
    let spec = super::tasks::active_spec(store.state(), &grant.spec_id)?.clone();
    let records = progress::load(store)?;
    let goal = current_goal(&records, grant)?;
    if delivery_recorded(&records, goal, grant) {
        return Err(sources::invalid("本轮已结案，恢复补修需要用户明确决定"));
    }
    let materials = super::materials::Records::load(store)?;
    let current = service::snapshot(
        store.state(),
        &materials,
        Some(&spec.id),
        &Cancellation::new(),
    )?;
    let source = current
        .specs
        .first()
        .ok_or_else(|| sources::missing("Spec 未登记"))?;
    if source.content.artifact_digest.as_deref() != Some(goal.goal.spec_digest.as_str())
        || source.content.status != ContentStatus::Confirmed
        || source.content.material_review()
    {
        return Err(sources::invalid("采用的规格或关联材料已变化"));
    }
    Ok(goal.clone())
}

fn grant_for_work(store: &mut Store, work: &Work) -> Result<Delegation> {
    let grant = store
        .record::<Delegation>(GRANT, &work.key)?
        .filter(|grant| {
            grant.attempts.iter().any(|attempt| {
                attempt.request_id == work.request_id
                    && attempt.goal_version == work.goal_version
                    && attempt.project_id == work.project_id
                    && attempt.state != AttemptState::NotDispatched
            })
        })
        .ok_or_else(|| sources::invalid("自动续修作业缺少有效的原轮委托"))?;
    let goal = verify_open(store, &grant)?;
    if goal.goal_version != work.goal_version || !allows_issue(&grant, &goal, &work.issue) {
        return Err(sources::invalid("作业所采用的目标版本已经更新"));
    }
    if grant.revoked.contains(&work.project_id) {
        return Err(sources::invalid("此工程的自动续修权限已撤销"));
    }
    if let Some(backup_identity) = &work.backup_identity
        && !grant.backup.as_ref().is_some_and(|backup| {
            backup.host == AgentHost::Dsh
                && backup.edit
                && backup.share_spec_context
                && &fingerprint(backup) == backup_identity
        })
    {
        return Err(sources::invalid("备用工具的共享或写入授权已撤销"));
    }
    for access in &grant.project_access {
        let project = sources::project(store.state(), &access.project_id)?;
        if !project.active
            || access.expected_root_path.as_deref() != Some(project.root_path.as_str())
        {
            return Err(sources::invalid("本轮授权的工程路径已变化"));
        }
    }
    Ok(grant)
}

fn allows_issue(grant: &Delegation, goal: &GoalRecord, issue: &Issue) -> bool {
    let Issue::Acceptance(reference) = issue else {
        return goal.goal.spec_digest == grant.adopted_spec;
    };
    if goal
        .goal
        .acceptance_exclusions
        .iter()
        .any(|item| item.reference == *reference)
    {
        return false;
    }
    let Some(rules) = &goal.adopted_acceptance else {
        // An older goal may only have the document digest from its original delegation.
        return goal.goal.spec_digest == grant.adopted_spec;
    };
    rules
        .get(reference)
        .is_some_and(|rule| grant.authorized_acceptance.get(reference) == Some(rule))
}

pub(super) fn verify_dispatch(store: &mut Store, work: &Work, cancel: &Cancellation) -> Result<()> {
    let grant = grant_for_work(store, work)?;
    let ids = work
        .candidate
        .iter()
        .map(|version| version.project_id.clone())
        .collect();
    if grant
        .project_access
        .iter()
        .all(|project| project.project_id != work.project_id)
        || progress::current_versions_with_cancel(store.state(), &ids, cancel) != work.candidate
    {
        return Err(sources::invalid("待处理的受测候选已更新，请先补报实际结果"));
    }
    Ok(())
}

pub(super) fn write_file<T>(
    context: &JobContext,
    work: &Work,
    project: &str,
    path: &Path,
    write: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let mut store = jobs::lock_store(&context.store)?;
    let grant = grant_for_work(&mut store, work)?;
    if !work.issue.repair()
        || project != work.project_id
        || !grant
            .project_access
            .iter()
            .any(|entry| entry.project_id == project && entry.mode != ProjectMode::Read)
    {
        return Err(sources::invalid("此工程不在本次自动修复的写入范围"));
    }
    let spec = sources::spec(store.state(), &grant.spec_id)?;
    let root = sources::project(store.state(), &spec.project_id)?;
    let source_path = Path::new(&root.root_path).join(RelPath::new(&spec.source_path)?.as_str());
    if path == source_path
        || path
            .canonicalize()
            .ok()
            .zip(source_path.canonicalize().ok())
            .is_some_and(|(a, b)| a == b)
    {
        return Err(sources::invalid("自动修复不得改写已采用的主 Spec"));
    }
    context.cancel.check()?;
    // Keep the same lock through the atomic file operation. A revocation may
    // finish after this write, and all later writes will see it.
    write()
}

pub(super) fn job_scope(context: &JobContext) -> Result<(Option<Work>, bool)> {
    let mut store = jobs::lock_store(&context.store)?;
    let Some(job) = store.record::<JobRecord>("job", &context.id)? else {
        return Ok((None, false));
    };
    if job.quality_work.is_some() {
        return Ok((job.quality_work, true));
    }
    let Some(spec) = &job.agent_spec_id else {
        return Ok((None, false));
    };
    Ok((
        None,
        read_grant(&mut store, spec)?.is_some_and(|(_, grant)| grant.source_job_id == job.id),
    ))
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn write_with_host_guard<T>(
    context: &JobContext,
    project: &str,
    path: &Path,
    write: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let job = jobs::lock_store(&context.store)?.record::<JobRecord>("job", &context.id)?;
    if let Some(work) = job.and_then(|job| job.quality_work) {
        return write_file(context, &work, project, path, write);
    }
    write()
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn acknowledge_backup_callback(context: &JobContext) -> Result<()> {
    let acknowledge = jobs::lock_store(&context.store)?
        .record::<JobRecord>("job", &context.id)?
        .is_some_and(|job| {
            !job.terminal()
                && job.agent_started_at.is_none()
                && job.agent_dispatch_uncertain
                && job.quality_work.is_some_and(|work| work.is_backup())
        });
    if acknowledge {
        context.mark_agent_dispatched(None)?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum AgentReport {
    Read,
    Report { input: Box<ProgressReportInput> },
    Replay { command: String },
}

pub(super) fn report(context: &JobContext, request: AgentReport) -> Result<Value> {
    let mut store = jobs::lock_store(&context.store)?;
    let job = store
        .record::<JobRecord>("job", &context.id)?
        .filter(|job| job.agent_started_at.is_some())
        .ok_or_else(|| sources::invalid("此作业尚未开始"))?;
    let spec = job
        .agent_spec_id
        .as_deref()
        .ok_or_else(|| sources::invalid("作业缺少 Spec"))?;
    if let AgentReport::Report { input } = &request {
        let request_id = format!("quality-report-{}", fingerprint((&job.id, &input.id)));
        let action = Action::ReportProgress {
            input: *input.clone(),
        };
        let digest = service::mutation_digest(&action, &None)?;
        if let Some(receipt) = service::existing_mutation_receipt(&mut store, &request_id, &digest)?
        {
            return Ok(json!({ "receipt":receipt }));
        }
    }
    context.cancel.check()?;
    if job.terminal() {
        return Err(sources::invalid("此作业已经结束"));
    }
    let (goal, grant) =
        read_grant(&mut store, spec)?.ok_or_else(|| sources::invalid("作业缺少本轮本地委托"))?;
    if let Some(work) = &job.quality_work {
        grant_for_work(&mut store, work)?;
    } else if job.id != grant.source_job_id {
        return Err(sources::invalid("本地进展工具仅用于委托对应的作业"));
    }
    match request {
        AgentReport::Read => {
            let snapshot = service::snapshot_for_spec(&mut store, spec, &context.cancel)?;
            let work = job.quality_work.as_ref();
            if let Some(work) = work.filter(|work| work.backup_identity.is_some()) {
                let progress = &snapshot.progress[spec];
                let versions: Vec<_> = progress
                    .current_versions
                    .iter()
                    .filter(|version| version.project_id == work.project_id)
                    .collect();
                let failure_reports = progress
                    .acceptance
                    .as_ref()
                    .and_then(|coverage| {
                        coverage
                            .items
                            .iter()
                            .find(|item| item.reference == work.issue.name())
                    })
                    .map(|item| {
                        snapshot
                            .progress_records
                            .reports
                            .iter()
                            .filter(|record| {
                                item.failure_report_ids.contains(&record.report.id)
                                    && record
                                        .report
                                        .project_id
                                        .as_deref()
                                        .unwrap_or(&work.project_id)
                                        == work.project_id
                                    && record
                                        .report
                                        .versions
                                        .iter()
                                        .all(|version| version.project_id == work.project_id)
                            })
                            .map(|record| &record.report.id)
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                return Ok(
                    json!({ "specId":spec, "projectId":work.project_id, "issue":work.issue,
                    "progress":{"goalVersion":goal.goal_version,
                    "goal":{"specDigest":goal.goal.spec_digest}, "currentVersions":versions},
                    "failureReportIds":failure_reports, "canReplay":backup_can_replay(&grant, work) }),
                );
            }
            Ok(
                json!({ "progress":snapshot.progress.get(spec), "issue":work.map(|work| &work.issue) }),
            )
        }
        AgentReport::Report { input } => {
            let input = *input;
            if input.spec_id != spec
                || input.goal_version != goal.goal_version
                || input.spec_digest != goal.goal.spec_digest
                || !matches!(input.stage, Stage::Implementation | Stage::Verification)
            {
                return Err(sources::invalid(
                    "报告须引用当前委托的 Spec、版本和适用阶段",
                ));
            }
            if let Some(work) = &job.quality_work {
                let project = sources::spec(store.state(), spec)?.project_id.as_str();
                let in_scope = input.project_id.as_deref().unwrap_or(project) == work.project_id
                    && (work.backup_identity.is_none()
                        || input
                            .versions
                            .iter()
                            .all(|version| version.project_id == work.project_id)
                            && input
                                .input_paths
                                .iter()
                                .all(|paths| paths.project_id == work.project_id));
                let issue_matches = match &work.issue {
                    Issue::Review(id) | Issue::Regression(id) => {
                        input.targeted_review.as_ref().is_some_and(|review| {
                            review.id == *id && review.state != ReviewState::Pending
                        })
                    }
                    Issue::Acceptance(reference) => {
                        input.targeted_review.is_none()
                            && input.evidence.iter().any(|item| {
                                item.reference == *reference
                                    || item.acceptance_refs.contains(reference)
                            })
                    }
                };
                if !in_scope || !issue_matches {
                    return Err(sources::invalid("本次回报需要对应派发的工程与原发现"));
                }
            }
            let revision = store.state().revision;
            let request_id = format!("quality-report-{}", fingerprint((&job.id, &input.id)));
            let result = service::mutate(
                &mut store,
                MutationRequest {
                    expected_revision: revision,
                    request_id: Some(request_id),
                    expected_target: None,
                    action: Action::ReportProgress { input },
                },
            )?;
            Ok(json!({ "receipt":result }))
        }
        AgentReport::Replay { command } => {
            let _ = command;
            Err(sources::invalid("请使用本轮工具提供的受控复验入口"))
        }
    }
}

fn backup_can_replay(grant: &Delegation, work: &Work) -> bool {
    work.backup_identity.is_some()
        && grant.allow_verification
        && grant.project_access.iter().any(|project| {
            project.project_id == work.project_id && project.mode == ProjectMode::Execute
        })
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn backup_exchange(
    context: &JobContext,
    projects: &crate::workbench::agent_protocol::pi::workspace::Projects,
    profile: &Path,
    excluded: &[std::path::PathBuf],
    request: AgentReport,
) -> Result<Value> {
    let AgentReport::Replay { command } = request else {
        return report(context, request);
    };
    if command.trim().is_empty() || command.len() > 8192 {
        return Err(sources::invalid(
            "复验命令须为 1 至 8192 字节的实际检查命令",
        ));
    }
    let (work, root, before) = {
        let mut store = jobs::lock_store(&context.store)?;
        let work = store
            .record::<JobRecord>("job", &context.id)?
            .filter(|job| !job.terminal() && job.agent_started_at.is_some())
            .and_then(|job| job.quality_work)
            .ok_or_else(|| sources::invalid("本轮没有已受理的备用复验作业"))?;
        let grant = grant_for_work(&mut store, &work)?;
        if !backup_can_replay(&grant, &work) {
            return Err(sources::invalid("原委托未授权此工程执行本机复验命令"));
        }
        let root = sources::project(store.state(), &work.project_id)?
            .root_path
            .clone();
        let before = project_candidate(&store, &work, &context.cancel)?;
        (work, root, before)
    };
    let root = Path::new(&root);
    let (exit, stdout, stderr) = super::agent_protocol::pi::backup_check(
        projects,
        root,
        profile,
        excluded,
        &command,
        &context.cancel,
    )?;
    let after = {
        let mut store = jobs::lock_store(&context.store)?;
        grant_for_work(&mut store, &work)?;
        project_candidate(&store, &work, &context.cancel)?
    };
    if before != after {
        return Err(sources::invalid("复验期间工程候选发生变化，需重新检查"));
    }
    let excerpt =
        |bytes: &[u8]| String::from_utf8_lossy(&bytes[..bytes.len().min(32 * 1024)]).into_owned();
    let evidence = json!({"command":command, "projectVersion":after, "exitCode":exit.code(),
        "stdout":excerpt(&stdout), "stderr":excerpt(&stderr), "truncated":stdout.len().max(stderr.len())>32*1024});
    let evidence_id = context.emit_with_id("agentLocalVerification", evidence.clone())?;
    context.emit("item/completed", json!({"item":{
        "id":format!("local-verification-{evidence_id}"), "type":"commandExecution", "command":command,
        "cwd":root, "projectId":work.project_id, "commandExecution":"sandbox",
        "aggregatedOutput":format!("{}{}",excerpt(&stdout),excerpt(&stderr)), "exitCode":exit.code(),
        "status":if exit.success() { "completed" } else { "failed" }
    }}))?;
    Ok(json!({"evidenceId":evidence_id, "result":evidence}))
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn project_candidate(store: &Store, work: &Work, cancel: &Cancellation) -> Result<ProjectVersion> {
    progress::current_versions_with_cancel(
        store.state(),
        &BTreeSet::from([work.project_id.clone()]),
        cancel,
    )
    .into_iter()
    .find(|version| version.commit.is_some() && version.working_tree_digest.is_some())
    .ok_or_else(|| sources::invalid("无法核对实际复验候选"))
}

fn read_grant(store: &mut Store, spec_id: &str) -> Result<Option<(GoalRecord, Delegation)>> {
    let records = progress::load(store)?;
    let Some(goal) = progress::goal(&records, spec_id) else {
        return Ok(None);
    };
    let id = key(spec_id, &progress::goal_round_id(&records, goal));
    Ok(store.record(GRANT, &id)?.map(|grant| (goal.clone(), grant)))
}

fn budget(store: &mut Store, grant: &Delegation) -> Result<(usize, &'static str)> {
    if let Some(limit) = grant.limit {
        return Ok((limit, "round"));
    }
    let project = sources::spec(store.state(), &grant.spec_id)?
        .project_id
        .clone();
    Ok(match store.record(PROJECT_LIMIT, &project)? {
        Some(limit) => (limit, "project"),
        None => (DEFAULT_LIMIT, "workbench"),
    })
}

fn usage(grant: &Delegation) -> (usize, usize) {
    grant
        .attempts
        .iter()
        .filter(|attempt| attempt.issue.repair())
        .fold((0, 0), |(used, held), attempt| match attempt.state {
            AttemptState::Dispatched => (used + 1, held),
            AttemptState::Reserved => (used, held + 1),
            AttemptState::NotDispatched => (used, held),
        })
}

fn refresh_jobs(store: &mut Store, grant: &mut Delegation) -> Result<bool> {
    let mut waiting = false;
    for attempt in &mut grant.attempts {
        if attempt.state == AttemptState::NotDispatched {
            continue;
        }
        let Some(job) = store.job_by_request(&attempt.request_id)? else {
            waiting |= attempt.state == AttemptState::Reserved;
            continue;
        };
        attempt.job_id = Some(job.id.clone());
        if job.agent_started_at.is_some() {
            attempt.state = AttemptState::Dispatched;
        } else if job.terminal() && !job.agent_dispatch_uncertain {
            attempt.state = AttemptState::NotDispatched;
            attempt.problem = job
                .error
                .as_ref()
                .and_then(|error| error["message"].as_str())
                .map(str::to_owned);
        }
        waiting |= !job.terminal() || job.agent_dispatch_uncertain;
        if job.terminal() && !job.agent_dispatch_uncertain {
            attempt.tool_unavailable = job.error.as_ref().is_some_and(|error| {
                error["code"] == "NOT_READY" || error["context"]["piIssue"].is_string()
            });
        }
    }
    Ok(waiting)
}

fn recover_unsent(store: &mut Store) -> Result<()> {
    for (id, mut grant) in store.record_entries::<Delegation>(GRANT)? {
        let mut updated = false;
        for attempt in &mut grant.attempts {
            if attempt.state == AttemptState::Reserved
                && store.job_by_request(&attempt.request_id)?.is_none()
                && !store.has_record("jobRequest", &attempt.request_id)?
                && !store.has_record(jobs::DELETED_REQUEST, &attempt.request_id)?
            {
                // Native dispatch happens only after the job and request ID are
                // durable in the same commit. The previous server no longer owns the store.
                attempt.state = AttemptState::NotDispatched;
                updated = true;
            }
        }
        if updated {
            store.put_record(GRANT, &id, &grant)?;
        }
    }
    Ok(())
}

fn display(store: &mut Store, mut grant: Delegation) -> Result<Value> {
    let waiting = refresh_jobs(store, &mut grant)?;
    let (limit, source) = budget(store, &grant)?;
    let (used, reserved) = usage(&grant);
    let records = progress::load(store)?;
    let pending_authorization = current_goal(&records, &grant)
        .ok()
        .and_then(|goal| {
            Some(
                goal.adopted_acceptance
                    .as_ref()?
                    .keys()
                    .filter(|reference| {
                        !allows_issue(&grant, goal, &Issue::Acceptance((*reference).clone()))
                            && !goal
                                .goal
                                .acceptance_exclusions
                                .iter()
                                .any(|item| item.reference == **reference)
                    })
                    .cloned()
                    .collect::<Vec<_>>(),
            )
        })
        .unwrap_or_default();
    let problem = (|| -> Result<()> {
        let goal = current_goal(&records, &grant)?;
        if delivery_recorded(&records, goal, &grant) {
            return Err(sources::invalid("本轮已结案，纠正后的写入须明确恢复"));
        }
        Ok(())
    })()
    .err()
    .map(|error| error.message)
    .or_else(|| {
        grant
            .attempts
            .last()
            .and_then(|attempt| attempt.problem.clone())
    })
    .or(grant.problem.clone());
    Ok(json!({
        "roundId":grant.round_id, "sourceJobId":grant.source_job_id,
        "paused":grant.paused, "revokedProjects":grant.revoked,
        "projects":grant.project_access.iter().filter(|project| project.mode != ProjectMode::Read)
            .map(|project| &project.project_id).collect::<Vec<_>>(),
        "budget":{"limit":limit,"source":source,"used":used,"reserved":reserved,
            "available":limit.saturating_sub(used + reserved)},
        "waiting":waiting,"problem":problem, "attempts":grant.attempts,"priority":grant.priority,
        "pendingAuthorization":pending_authorization,
        "backup":grant.backup.as_ref().map(|tool| json!({"host":tool.host,"projectId":tool.project_id,"edit":tool.edit})),
    }))
}

pub(crate) fn read(store: &mut Store, spec_id: &str) -> Result<Value> {
    sources::spec(store.state(), spec_id)?;
    read_grant(store, spec_id)?.map_or(Ok(Value::Null), |(_, grant)| display(store, grant))
}

#[derive(Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Control {
    Pause,
    Resume,
    Revoke { project_id: String },
    AuthorizeAcceptance { references: Vec<String> },
    SetRoundLimit { limit: Option<usize> },
    SetProjectLimit { limit: Option<usize> },
    SetPriority { references: Vec<String> },
    SetBackup { backup: Option<BackupTool> },
}

pub(crate) fn control(
    store: &mut Store,
    spec_id: &str,
    goal_version: &str,
    operation: Control,
) -> Result<Value> {
    let (goal, mut grant) = read_grant(store, spec_id)?
        .filter(|(goal, _)| goal.goal_version == goal_version)
        .ok_or_else(|| {
            YssError::new(
                ErrorCode::ConcurrentChange,
                "当前轮或委托已变化，请重新核对",
            )
        })?;
    let id = key(spec_id, &grant.round_id);
    let was_waiting = refresh_jobs(store, &mut grant)?;
    match operation {
        Control::Pause => grant.paused = true,
        Control::Resume => {
            super::tasks::active_spec(store.state(), spec_id)?;
            let records = progress::load(store)?;
            current_goal(&records, &grant)?;
            let corrected = delivery_recorded(&records, &goal, &grant);
            if corrected
                && service::snapshot_for_spec(store, spec_id, &Cancellation::new())?
                    .progress
                    .get(spec_id)
                    .is_some_and(|progress| progress.status == Status::Done)
            {
                return Err(sources::invalid("本轮仍为已完成"));
            }
            if corrected {
                grant.authorized_at = sources::now();
            }
            grant.paused = false;
            grant.problem = None;
            if !was_waiting {
                // Unsent preparation can be retried with a new request ID.
                for attempt in &mut grant.attempts {
                    if attempt.state == AttemptState::NotDispatched {
                        attempt.problem = None;
                    }
                }
            }
        }
        Control::Revoke { project_id } => {
            if !grant
                .project_access
                .iter()
                .any(|entry| entry.project_id == project_id && entry.mode != ProjectMode::Read)
            {
                return Err(sources::invalid("原委托没有该工程写权"));
            }
            grant.revoked.insert(project_id);
        }
        Control::AuthorizeAcceptance { references } => {
            let adopted = verify_adopted_goal(store, &grant)?;
            let rules = adopted
                .adopted_acceptance
                .as_ref()
                .ok_or_else(|| sources::invalid("请先核对本轮采用的验收条款"))?;
            if !grant.project_access.iter().any(|project| {
                project.mode != ProjectMode::Read && !grant.revoked.contains(&project.project_id)
            }) {
                return Err(sources::invalid("本轮原委托没有有效的工程写权"));
            }
            if references.is_empty()
                || references.iter().collect::<BTreeSet<_>>().len() != references.len()
                || references.iter().any(|reference| {
                    !rules.contains_key(reference)
                        || adopted
                            .goal
                            .acceptance_exclusions
                            .iter()
                            .any(|item| &item.reference == reference)
                })
            {
                return Err(sources::invalid("只能授权本轮已采用且适用的验收项"));
            }
            grant
                .authorized_acceptance
                .extend(references.into_iter().map(|reference| {
                    let rule = rules[&reference].clone();
                    (reference, rule)
                }));
        }
        Control::SetRoundLimit { limit } => grant.limit = limit,
        Control::SetProjectLimit { limit } => {
            let project = sources::spec(store.state(), spec_id)?.project_id.clone();
            if let Some(limit) = limit {
                store.put_record(PROJECT_LIMIT, &project, &limit)?;
            } else {
                store.delete_record(PROJECT_LIMIT, &project)?;
            }
        }
        Control::SetPriority { references } => {
            if references.len() > 128
                || references
                    .iter()
                    .any(|value| value.trim().is_empty() || value.len() > 200)
                || references.iter().collect::<BTreeSet<_>>().len() != references.len()
            {
                return Err(sources::invalid("修复顺序需要唯一且有效的验收或发现编号"));
            }
            grant.priority = references;
        }
        Control::SetBackup { backup } => {
            if let Some(tool) = &backup {
                let spec = super::tasks::active_spec(store.state(), spec_id)?.clone();
                let within_scope = tool.project_id == spec.project_id
                    && !grant.revoked.contains(&tool.project_id)
                    && grant.project_access.iter().any(|project| {
                        project.project_id == tool.project_id
                            && (!tool.edit || project.mode != ProjectMode::Read)
                    });
                if tool.host != AgentHost::Dsh
                    || !tool.share_spec_context
                    || !within_scope
                    || PiModel::new(&tool.model.provider, &tool.model.id).is_none()
                    || tool.runtime_identity.len() != 64
                    || !tool
                        .runtime_identity
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit())
                {
                    return Err(sources::invalid(
                        "备用工具须核对模型、规格共享授权和原主工程范围",
                    ));
                }
                if tool.edit {
                    let project = sources::project(store.state(), &tool.project_id)?.clone();
                    let checkout = tool
                        .checkout
                        .as_ref()
                        .ok_or_else(|| sources::invalid("备用工具写入前需要实际检出标识"))?;
                    super::integrations::verify_primary_edit(
                        store,
                        &project,
                        tool.repository_key.as_ref(),
                        checkout,
                        false,
                    )?;
                }
            }
            grant.backup = backup;
        }
    }
    store.put_record(GRANT, &id, &grant)?;
    display(store, grant)
}

pub(super) fn preserve_retired(manager: &JobManager) -> Result<()> {
    let mut store = jobs::lock_store(&manager.store)?;
    recover_unsent(&mut store)?;
    for (key, mut grant) in store.record_entries::<Delegation>(GRANT)? {
        if !grant.paused {
            grant.paused = true;
            store.put_record(GRANT, &key, &grant)?;
        }
    }
    Ok(())
}
