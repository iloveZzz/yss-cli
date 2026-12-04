use super::{
    agent::{self, AgentHost, AgentRun, AgentStartRequest, ProjectAccess, ProjectMode},
    agent_protocol::PiModel,
    jobs::{self, JobContext, JobManager, JobRecord},
    model::{Action, ContentStatus, MutationRequest, Snapshot, Stage, Status},
    progress::{
        self, AcceptanceRule, AcceptanceStatus, BeginGoalInput, ConfirmationDecision,
        DeliveryTargetKind, EvidenceOutcome, GoalRecord, ProgressReportInput, ProjectVersion,
        ReviewState,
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
    sync::Arc,
    time::Duration,
};

const GRANT: &str = "localQualityDelegation";
const PROJECT_LIMIT: &str = "localQualityBudget";
const DEFAULT_LIMIT: usize = 3;
pub(super) const GROK_PROGRESS_PATH: &str = ".yss-local-verification.json";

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
            backup.edit && backup.share_spec_context && &fingerprint(backup) == backup_identity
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
                if !matches!(tool.host, AgentHost::Grok | AgentHost::Dsh)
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
                    super::integrations::verify_grok_edit(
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

fn original_model(store: &mut Store, origin: &JobRecord) -> Result<Option<PiModel>> {
    let archived = store.record::<AgentRun>("agentRound", &origin.id)?;
    let run = match (archived, &origin.agent_run_id) {
        (Some(run), _) => Some(run),
        (None, Some(id)) => store.record::<AgentRun>("agentRun", id)?,
        _ => None,
    };
    Ok(run
        .filter(|run| run.job_id == origin.id)
        .and_then(|run| agent::recorded_model(&run).ok()))
}

struct Candidate {
    issue: Issue,
    report: ProgressReportInput,
    project_id: String,
    evidence: String,
    basis: String,
    observation: String,
    dependents: BTreeSet<String>,
    backup: bool,
    resumed_from: Option<String>,
}

fn dependents(goal: &GoalRecord, reference: &str) -> BTreeSet<String> {
    let mut affected: BTreeSet<_> = goal
        .goal
        .steps
        .iter()
        .filter(|step| step.acceptance_refs.iter().any(|value| value == reference))
        .map(|step| step.id.as_str())
        .collect();
    let initial = affected.clone();
    for _ in 0..goal.goal.steps.len() {
        let count = affected.len();
        for step in &goal.goal.steps {
            if step
                .depends_on
                .iter()
                .any(|id| affected.contains(id.as_str()))
            {
                affected.insert(&step.id);
            }
        }
        if count == affected.len() {
            break;
        }
    }
    goal.goal
        .steps
        .iter()
        .filter(|step| affected.contains(step.id.as_str()) && !initial.contains(step.id.as_str()))
        .flat_map(|step| &step.acceptance_refs)
        .filter(|value| value.as_str() != reference)
        .cloned()
        .collect()
}

fn select(
    snapshot: &Snapshot,
    goal: &GoalRecord,
    grant: &Delegation,
    room: bool,
) -> Option<Candidate> {
    let summary = snapshot.progress.get(&grant.spec_id)?;
    let spec = snapshot.specs.first()?;
    if summary.remote_issue.is_some()
        || summary.material_review
        || matches!(summary.status, Status::Done | Status::Canceled)
        || summary.stages.iter().any(|stage| {
            stage.confirmation.as_ref().is_some_and(|decision| {
                decision.confirmation.decision == ConfirmationDecision::Reject
            })
        })
    {
        return None;
    }
    let acceptance = summary.acceptance.as_ref();
    let blocked_references: BTreeSet<_> = acceptance
        .into_iter()
        .flat_map(|coverage| &coverage.items)
        .filter(|item| {
            matches!(
                item.status,
                AcceptanceStatus::Rejected | AcceptanceStatus::PendingReview
            )
        })
        .flat_map(|item| dependents(goal, &item.reference))
        .collect();
    let choices = summary
        .targeted_reviews
        .iter()
        .filter_map(|review| {
            let review = &review.review;
            match review.state {
                ReviewState::Pending => Some(Issue::Review(review.id.clone())),
                ReviewState::Regression if room => Some(Issue::Regression(review.id.clone())),
                _ => None,
            }
        })
        .chain(
            acceptance
                .into_iter()
                .flat_map(|coverage| &coverage.items)
                .filter(|item| {
                    room && item.status == AcceptanceStatus::Failed
                        && !blocked_references.contains(&item.reference)
                })
                .map(|item| Issue::Acceptance(item.reference.clone())),
        );
    let mut entries = Vec::new();
    for issue in choices {
        if !allows_issue(grant, goal, &issue) {
            continue;
        }
        let report_id = match &issue {
            Issue::Acceptance(reference) => acceptance
                .and_then(|coverage| {
                    coverage
                        .items
                        .iter()
                        .find(|item| item.reference == *reference)
                })
                .and_then(|item| item.report_id.as_deref()),
            _ => summary
                .targeted_reviews
                .iter()
                .find(|item| item.review.id == issue.name())
                .map(|item| item.report_id.as_str()),
        };
        let Some(report) = report_id
            .and_then(|id| {
                snapshot
                    .progress_records
                    .reports
                    .iter()
                    .find(|record| record.report.id == id)
            })
            .map(|record| &record.report)
        else {
            continue;
        };
        let project = report
            .project_id
            .as_deref()
            .unwrap_or(&spec.record.project_id);
        if grant.revoked.contains(project)
            || !grant.project_access.iter().any(|entry| {
                entry.project_id == project && (!issue.repair() || entry.mode != ProjectMode::Read)
            })
        {
            continue;
        }
        if report.versions.is_empty()
            || !report.versions.iter().all(|observed| {
                summary.current_versions.iter().any(|actual| {
                    actual.project_id == observed.project_id
                        && progress::versions_match(observed, actual)
                })
            })
        {
            continue;
        }
        let mut evidence = match &issue {
            Issue::Acceptance(reference) => report
                .evidence
                .iter()
                .filter(|item| {
                    item.outcome == Some(EvidenceOutcome::Failed)
                        && (&item.reference == reference
                            || item.acceptance_refs.contains(reference))
                })
                .map(|item| {
                    format!(
                        "{} · {} · {}",
                        item.reference,
                        item.replay.as_deref().unwrap_or_default(),
                        item.label
                    )
                })
                .collect::<Vec<_>>()
                .join("\n"),
            Issue::Review(_) | Issue::Regression(_) => {
                let Some(review) = &report.targeted_review else {
                    continue;
                };
                if review.state
                    != (if issue.repair() {
                        ReviewState::Regression
                    } else {
                        ReviewState::Pending
                    })
                {
                    continue;
                }
                let Some(observation) = review
                    .observation
                    .as_deref()
                    .filter(|text| !text.trim().is_empty())
                else {
                    continue;
                };
                format!("{} · {observation}", review.entries.join("、"))
            }
        };
        if evidence.is_empty() {
            continue;
        }
        let previous = grant.attempts.iter().rev().find(|attempt| {
            attempt.issue == issue
                && (attempt.state != AttemptState::NotDispatched || attempt.problem.is_some())
        });
        let checks: Vec<_> = report
            .evidence
            .iter()
            .filter(|item| {
                item.outcome == Some(EvidenceOutcome::Observed)
                    && item
                        .replay
                        .as_ref()
                        .is_some_and(|replay| !replay.trim().is_empty())
                    && (item.reference == issue.name()
                        || item
                            .acceptance_refs
                            .iter()
                            .any(|reference| reference == issue.name()))
            })
            .collect();
        let observation = fingerprint((&evidence, &checks));
        for check in checks {
            evidence.push_str(&format!(
                "\n{} · {}",
                check.replay.as_deref().unwrap_or_default(),
                check.label
            ));
        }
        let evidence_basis =
            fingerprint((&issue, project, &observation, report.next_action.trim()));
        let basis = if issue.repair() {
            evidence_basis
        } else {
            fingerprint((evidence_basis, &report.versions))
        };
        let backup = issue.repair()
            && grant
                .backup
                .as_ref()
                .is_some_and(|tool| tool.edit && tool.project_id == project)
            && previous.is_some_and(|attempt| {
                !attempt.backup
                    && attempt.tool_unavailable
                    && (attempt.state == AttemptState::NotDispatched
                        || attempt.state == AttemptState::Dispatched
                            && attempt.report_id != report.id
                            && attempt.observation != observation
                            && !report.next_action.trim().is_empty())
            });
        if !backup
            && previous.is_some_and(|attempt| {
                attempt.basis == basis
                    || issue.repair()
                        && (report.next_action.trim().is_empty()
                            || attempt.observation == observation)
            })
        {
            continue;
        }
        entries.push(Candidate {
            dependents: dependents(goal, issue.name()),
            issue,
            report: report.clone(),
            project_id: project.into(),
            evidence,
            basis,
            observation,
            backup,
            resumed_from: previous
                .filter(|_| backup)
                .and_then(|attempt| attempt.job_id.clone()),
        });
    }
    entries.sort_by_key(|candidate| {
        (
            candidate.issue.repair(),
            grant
                .priority
                .iter()
                .position(|reference| reference == candidate.issue.name())
                .unwrap_or(usize::MAX),
            std::cmp::Reverse(candidate.dependents.len()),
        )
    });
    entries.into_iter().next()
}

fn dispatch(manager: &Arc<JobManager>, id: &str, cancel: &Cancellation) -> Result<()> {
    let (request, work) = {
        let mut store = jobs::lock_store(&manager.store)?;
        super::server::desktop::check_admission(manager)?;
        let Some(mut grant) = store.record::<Delegation>(GRANT, id)? else {
            return Ok(());
        };
        if grant.paused {
            return Ok(());
        }
        let before = fingerprint(&grant);
        let waiting = refresh_jobs(&mut store, &mut grant)?;
        if fingerprint(&grant) != before {
            store.put_record(GRANT, id, &grant)?;
        }
        if waiting
            || store
                .active_jobs()?
                .iter()
                .any(|job| job.agent_spec_id.as_ref() == Some(&grant.spec_id))
        {
            return Ok(());
        }
        let Some(origin) = store
            .record::<JobRecord>("job", &grant.source_job_id)?
            .filter(|job| {
                job.terminal() && !job.agent_dispatch_uncertain && job.agent_started_at.is_some()
            })
        else {
            return Ok(());
        };
        let model = original_model(&mut store, &origin)?;
        let Some((model, runtime)) = model.zip(grant.runtime_identity.as_deref()) else {
            set_problem(
                &mut store,
                id,
                &mut grant,
                "等待原 Pi 工具的可核对模型或运行配置",
            )?;
            return Ok(());
        };
        let goal = match verify_open(&mut store, &grant) {
            Ok(goal) => goal,
            Err(_) => return Ok(()),
        };
        let (limit, _) = budget(&mut store, &grant)?;
        let (used, held) = usage(&grant);
        let snapshot = service::snapshot_for_spec(&mut store, &grant.spec_id, cancel)?;
        let Some(chosen) = select(&snapshot, &goal, &grant, used + held < limit) else {
            let available = used + held < limit;
            let summary = &snapshot.progress[&grant.spec_id];
            let has_failure = summary.acceptance.as_ref().is_some_and(|coverage| {
                coverage
                    .items
                    .iter()
                    .any(|item| item.status == AcceptanceStatus::Failed)
            }) || summary
                .targeted_reviews
                .iter()
                .any(|review| review.review.state == ReviewState::Regression);
            if has_failure {
                set_problem(
                    &mut store,
                    id,
                    &mut grant,
                    if available {
                        "等待可核对的新修复依据、实际候选或已授权工程"
                    } else {
                        "本轮自动修复额度已用完，失败项仍保留"
                    },
                )?;
            }
            return Ok(());
        };
        let backup = grant.backup.as_ref().filter(|_| chosen.backup);
        let summary = &snapshot.progress[&grant.spec_id];
        let request_id = format!("quality-loop-{}", crate::fs::unique_id()?);
        let work = Work {
            key: id.into(),
            request_id: request_id.clone(),
            project_id: chosen.project_id.clone(),
            goal_version: goal.goal_version.clone(),
            candidate: summary
                .current_versions
                .iter()
                .filter(|actual| {
                    chosen
                        .report
                        .versions
                        .iter()
                        .any(|reported| reported.project_id == actual.project_id)
                })
                .cloned()
                .collect(),
            issue: chosen.issue.clone(),
            backup_identity: backup.map(fingerprint),
        };
        let mut access = grant.project_access.clone();
        if backup.is_some() {
            access.retain(|project| project.project_id == chosen.project_id);
        }
        let mut allow_commands = false;
        for project in &mut access {
            let version = summary
                .current_versions
                .iter()
                .find(|version| version.project_id == project.project_id)
                .and_then(|version| version.commit.clone())
                .ok_or_else(|| sources::invalid("参与工程的当前候选未知"))?;
            project.expected_head = Some(version);
            if work.issue.repair() && project.project_id == chosen.project_id {
                allow_commands = backup.is_none()
                    && cfg!(target_os = "macos")
                    && grant.allow_verification
                    && project.mode == ProjectMode::Execute;
                project.mode = if allow_commands {
                    ProjectMode::Execute
                } else {
                    ProjectMode::Edit
                };
            } else {
                project.mode = ProjectMode::Read;
            }
        }
        let action = if chosen.issue.repair() {
            "定位并修复已记录的失败，沿原反例复验。用新的实测报告引用原失败记录，保留已通过且仍适用的依据。若无新可验证的办法，留下实际阻塞。"
        } else {
            "只审查以下互相关联的已有入口。用同一审查编号返回实际结果和对照依据。"
        };
        let prompt = format!(
            "{action}\n本轮事项：{}\n原报告：{}\n已知依据：{}\n下一步依据：{}\n使用 local_spec_progress 读取候选和保存实际结果。项目的写入范围由工作台授权。",
            work.issue.name(),
            chosen.report.id,
            chosen.evidence,
            chosen.report.next_action
        );
        let mut input = json!({
            "specId":grant.spec_id, "prompt":prompt, "host":AgentHost::Pi,
            "expectedRuntimeIdentity":runtime, "selectedModel":model, "expectedModel":model,
            "projectAccess":access, "requestId":request_id,
            "readOnly":!work.issue.repair(), "allowCommands":allow_commands,
            "lifecycleStage":"verification", "expectedGoalVersion":goal.goal_version,
        });
        if let Some(tool) = backup {
            let origin = sources::read_source(store.state(), &grant.spec_id)?;
            let exchange = if tool.host == AgentHost::Grok {
                format!(
                    "用工作台文件工具读取会话虚拟文件 {GROK_PROGRESS_PATH}。将请求 JSON 写给此虚拟文件，再读同一文件取得回执。"
                )
            } else {
                "用 `mcp__yss__local_spec_progress`，参数 `payload` 为请求 JSON。".into()
            };
            input["prompt"] = json!(format!(
                "{action}\n本轮事项：{}\n原报告：{}\n已知依据：{}\n下一步依据：{}\n核对已写改动并处理剩余部分。\n主 Spec 来源：{}\n版本：{}\n{exchange}\n先发送 {{\"kind\":\"read\"}} 核对候选。显示 canReplay 时可发送 {{\"kind\":\"replay\",\"command\":\"实际复验命令\"}}，返回实际退出码、候选和输出。在 {{\"kind\":\"report\",\"input\":{{...}}}} 保存结果。input 包含本轮 specId、goalVersion、specDigest、stage=verification、role、projectId、稳定 id、progress、summary、scopeRefs、versions 和 evidence。复验沿用原操作，证据给出 outcome、replay、实际结果，并以 resolvesFailures 关联原失败。工具未授权或无法复验时，保留待办。",
                work.issue.name(),
                chosen.report.id,
                chosen.evidence,
                chosen.report.next_action,
                origin.source_path,
                goal.goal.spec_digest
            ));
            input["host"] = json!(tool.host);
            input["expectedRuntimeIdentity"] = json!(tool.runtime_identity);
            input["selectedModel"] = json!(tool.model);
            input["expectedModel"] = json!(tool.model);
            input["expectedGoalVersion"] = Value::Null;
            input["lifecycleStage"] = Value::Null;
            input["expectedRepositoryKeys"] =
                json!(BTreeMap::from([(&tool.project_id, &tool.repository_key)]));
            let grant_key = if tool.host == AgentHost::Grok {
                "grokEditGrant"
            } else {
                "dshEditGrant"
            };
            input[grant_key] = json!({"checkout": tool.checkout, "useDefault":false});
        }
        let request = serde_json::from_value::<AgentStartRequest>(input)
            .map_err(|error| sources::invalid(&format!("自动续办参数无效，{error}")))?;
        let explanation = if grant
            .priority
            .iter()
            .any(|reference| reference == work.issue.name())
        {
            "按用户指定的修复顺序派发".into()
        } else if !chosen.dependents.is_empty() {
            format!(
                "优先解除 {} 的验收依赖",
                chosen.dependents.into_iter().collect::<Vec<_>>().join("、")
            )
        } else {
            "沿当前已核实的发现接续".into()
        };
        grant.problem = None;
        grant.attempts.push(Attempt {
            request_id,
            issue: work.issue.clone(),
            report_id: chosen.report.id,
            project_id: work.project_id.clone(),
            goal_version: work.goal_version.clone(),
            candidate: work.candidate.clone(),
            basis: chosen.basis,
            observation: chosen.observation,
            explanation,
            state: AttemptState::Reserved,
            job_id: None,
            problem: None,
            backup: chosen.backup,
            resumed_from: chosen.resumed_from,
            tool_unavailable: false,
        });
        store.put_record(GRANT, id, &grant)?;
        (request, work)
    };
    let receipt = agent::start_quality(manager.clone(), request, work.clone());
    let mut store = jobs::lock_store(&manager.store)?;
    let Some(mut grant) = store.record::<Delegation>(GRANT, id)? else {
        return Ok(());
    };
    if let Some(attempt) = grant
        .attempts
        .iter_mut()
        .find(|attempt| attempt.request_id == work.request_id)
    {
        match receipt {
            Ok(job) => attempt.job_id = Some(job.id),
            Err(error)
                if store.job_by_request(&work.request_id)?.is_none()
                    && !store.has_record("jobRequest", &work.request_id)? =>
            {
                attempt.state = AttemptState::NotDispatched;
                attempt.tool_unavailable = error.code == ErrorCode::NotReady;
                attempt.problem = Some(error.message);
            }
            Err(_) => {}
        }
    }
    store.put_record(GRANT, id, &grant)
}

fn set_problem(store: &mut Store, id: &str, grant: &mut Delegation, problem: &str) -> Result<()> {
    if grant.problem.as_deref() != Some(problem) {
        grant.problem = Some(problem.into());
        store.put_record(GRANT, id, grant)?;
    }
    Ok(())
}

pub(super) fn start(
    manager: Arc<JobManager>,
    stopping: Cancellation,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        if let Ok(mut store) = jobs::lock_store(&manager.store) {
            let _ = recover_unsent(&mut store);
        }
        while !stopping.is_cancelled() {
            if let Ok(keys) = jobs::lock_store(&manager.store).and_then(|mut store| {
                store
                    .record_entries::<Delegation>(GRANT)
                    .map(|entries| entries.into_iter().map(|(key, _)| key).collect::<Vec<_>>())
            }) {
                for key in keys {
                    if stopping.is_cancelled() {
                        break;
                    }
                    let _ = dispatch(&manager, &key, &stopping);
                }
            }
            std::thread::sleep(Duration::from_millis(800));
        }
    })
}
