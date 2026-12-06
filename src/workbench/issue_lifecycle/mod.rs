//! Remote work items own the shared lifecycle of explicitly bound Spec rounds.
mod adopted;
mod automatic;
pub(super) use automatic::{agent_call, authorize_agent};
mod creation;
mod journal;
mod plan;
mod successor;

use super::{
    checkout, issues, jobs,
    merge_requests::{
        Repository, SourceCache,
        repositories::{discover_issues, lifecycle_labels},
    },
    model::{Action, MutationRequest, MutationResult, Snapshot, Stage, Status},
    progress::{
        ConfirmationDecision, ConfirmationInput, DecisionOrigin, Evidence, EvidenceKind,
        EvidenceOutcome, Progress, ProgressCompletion, ProgressSummary, Validity,
    },
    service, sources,
    sqlite::{CommitEffects, ExtensionRecords, RecordWrite},
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    model::{RelPath, Sha256},
};
use issues::provider::lifecycle::{Connection, Issue, IssueKey, IssueState};
use journal::{
    Decision, Event, EvidenceReference, Journal, Outcome, Proposal, Scope, Source, StageFact,
    State, StepFact,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeSet,
    path::Path,
    sync::{Arc, Mutex},
};

pub(super) const BINDINGS: &str = "issueLifecycleBinding";
const OPERATIONS: &str = "issueLifecycleOperation";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    issue: IssueKey,
    round: String,
    url: String,
    state: Option<State>,
    read_at: Option<String>,
    #[serde(default)]
    version: Option<String>,
    pending: bool,
}

impl Summary {
    pub(super) fn is_canceled(&self) -> bool {
        self.state == Some(State::Canceled)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateReceipt {
    pub summary: Option<Summary>,
    pub problem: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    spec_id: String,
    local_round: String,
    repository: Repository,
    scope: Scope,
    summary: Summary,
    observed: Option<IssueState>,
    outcome: Option<Outcome>,
    head: Option<u64>,
    legacy: Option<Value>,
    in_flight: Option<String>,
    #[serde(default)]
    disputed: Option<String>,
    #[serde(default)]
    next_in_flight: Option<String>,
    #[serde(default)]
    evidence_problem: Option<String>,
    problem: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct OperationInput {
    request_digest: String,
    proposal: Proposal,
    #[serde(default)]
    no_change: bool,
}

pub(super) fn delete_local_history(
    store: &mut Store,
    specs: &BTreeSet<String>,
    effects: &mut CommitEffects,
) -> Result<()> {
    if specs.is_empty() {
        return Ok(());
    }
    let mut remove = |kind: &str, id: String| {
        effects.records.push(RecordWrite {
            kind: kind.into(),
            id,
            payload: None,
        });
    };
    let mut removed_rounds = BTreeSet::new();
    let mut retained_rounds = BTreeSet::new();
    for (id, binding) in store.record_entries::<Binding>(BINDINGS)? {
        if specs.contains(&binding.spec_id) {
            remove(BINDINGS, id);
            remove(
                adopted::ADOPTED,
                hash(&(&binding.spec_id, &binding.scope.adopted))?,
            );
            removed_rounds.insert(binding.scope.round);
        } else {
            retained_rounds.insert(binding.scope.round);
        }
    }
    for (id, operation) in store.record_entries::<OperationInput>(OPERATIONS)? {
        let round = &operation.proposal.scope.round;
        if removed_rounds.contains(round) && !retained_rounds.contains(round) {
            remove(OPERATIONS, id);
        }
    }
    for (id, receipt) in store.record_entries::<Value>("issueLifecycleStartReceipt")? {
        let owned = match receipt.pointer("/goal/specId").and_then(Value::as_str) {
            Some(spec) => specs.contains(spec),
            None => receipt["round"].as_str().is_some_and(|round| {
                removed_rounds.contains(round) && !retained_rounds.contains(round)
            }),
        };
        if owned {
            remove("issueLifecycleStartReceipt", id);
        }
    }
    for (id, operation) in store.record_entries::<Value>("issueLifecycleSuccessor")? {
        if operation["spec"]
            .as_str()
            .is_some_and(|spec| specs.contains(spec))
        {
            remove("issueLifecycleSuccessor", id);
        }
    }
    for id in specs {
        remove("issueLifecycleStart", id.clone());
        if let Some(creation) = store.record::<Value>("issueLifecycleCreation", id)? {
            if let Some(request) = creation["requestId"].as_str() {
                remove("issueLifecycleCreateRejection", request.into());
            }
            remove("issueLifecycleCreation", id.clone());
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    bound: bool,
    adopted_locally: bool,
    summary: Option<Summary>,
    title: Option<String>,
    observed: Option<IssueState>,
    managed_labels: Vec<String>,
    version: Option<String>,
    issue_version: Option<String>,
    can_write: bool,
    scope: Option<Scope>,
    outcome: Option<Outcome>,
    problem: Option<String>,
    history: Vec<Event>,
    rounds: Vec<Summary>,
    can_retry: bool,
    external_change: bool,
    requirement_changed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    issue: Issue,
    scope: Scope,
    outcome: Outcome,
    token: String,
    can_write: bool,
    already_bound: bool,
}

struct BindingReview {
    preview: Preview,
    repository: Repository,
    local_round: String,
    actor: u64,
}

#[derive(Clone, Copy, Serialize)]
struct Candidate<'a> {
    source_id: &'a str,
    number: u64,
    issue_as_requirement: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Lookup {
    source_id: String,
    number: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Match {
    scope: Option<Scope>,
    summary: Option<Summary>,
    outcome: Option<Outcome>,
    spec_id: Option<String>,
    adopted_available: bool,
    project_id: Option<String>,
    problem: Option<String>,
}

pub(super) fn lookup(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    request: Lookup,
    cancel: &Cancellation,
) -> Result<Match> {
    let inventory = discover_issues(store, cache, cancel)?;
    let picked = inventory
        .sources
        .into_iter()
        .find(|source| source.id == request.source_id)
        .ok_or_else(|| sources::missing("工单来源已变化，请重新选择仓库"))?;
    let connection = Connection::open(&picked.repository, cancel)?;
    let issue = connection.issue(request.number, cancel)?;
    let journal = journal::read(&connection, &issue, cancel)?;
    let mut value = Match {
        scope: None,
        summary: None,
        outcome: None,
        spec_id: None,
        adopted_available: false,
        project_id: Some(picked.project_id.clone()),
        problem: problem(&issue, &journal),
    };
    let Some(event) = journal.current() else {
        return Ok(value);
    };
    let scope = &event.proposal.scope;
    value.scope = Some(scope.clone());
    value.outcome = Some(event.proposal.outcome.clone());
    value.summary = Some(Summary {
        issue: issue.key.clone(),
        url: issue.url,
        round: scope.round.clone(),
        state: Some(event.proposal.outcome.state),
        read_at: Some(sources::now()),
        version: journal.version().map(|version| version.to_string()),
        pending: value.problem.is_some(),
    });
    let (specs, projects, attached) = {
        let mut store = jobs::lock_store(store)?;
        let attached = store.records::<Binding>(BINDINGS)?;
        (
            store.state().specs.clone(),
            store.state().projects.clone(),
            attached,
        )
    };
    let mut matched = Vec::new();
    let mut path_only = false;
    for spec in &specs {
        if let Some(project) = projects
            .iter()
            .find(|project| project.id == spec.project_id)
            && let Ok((repository, path)) =
                stable_location(Path::new(&project.root_path), &spec.source_path, cancel)
            && repository == scope.source.repository
            && path == scope.source.path
        {
            let attached = attached.iter().any(|binding| {
                binding.spec_id == spec.id
                    && binding.summary.issue == issue.key
                    && binding.scope == *scope
            });
            let exact_text = scope.source.file_digest.as_ref().is_some_and(|expected| {
                let root = crate::fs::Root::open(Path::new(&project.root_path));
                root.and_then(|root| sources::text(&root, &spec.source_path))
                    .is_ok_and(|text| Sha256::of(text.as_bytes()).as_str() == expected)
            });
            if attached || exact_text {
                matched.push(spec);
            } else {
                path_only = true;
            }
        }
    }
    cancel.check()?;
    if matched.len() != 1 {
        value.problem = Some(
            if matched.is_empty() && path_only {
                "找到同路径的登记，但本机无法核对该轮采用版本，请到工程中核对原材料"
            } else if matched.is_empty() {
                "本机尚未登记该轮采用的 Spec，请到工程中核对源文件"
            } else {
                "有多项本机登记符合该来源，请先确认唯一的 Spec"
            }
            .into(),
        );
        return Ok(value);
    }
    let spec = matched[0];
    value.adopted_available =
        adopted::document(store, &spec.id, &scope.adopted, Some(&scope.round), cancel).is_ok();
    cancel.check()?;
    value.spec_id = Some(spec.id.clone());
    if !attached
        .iter()
        .any(|binding| binding.spec_id == spec.id && binding.summary.issue == issue.key)
    {
        value.problem.get_or_insert_with(|| {
            "已找到对应 Spec，可从工单查阅本轮。续办前请核对并关联已有工单".into()
        });
    }
    Ok(value)
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Sources,
    Start {
        #[serde(default)]
        goal: Option<super::progress::LifecycleGoalInput>,
        request_id: String,
    },
    SetTarget {
        version: String,
        request_id: String,
        target: super::progress::DeliveryTarget,
        #[serde(default)]
        round: Option<String>,
    },
    UpdatePlan {
        version: String,
        request_id: String,
        steps: Vec<super::progress::ExecutionStep>,
        #[serde(default)]
        round: Option<String>,
    },
    Preview {
        source_id: String,
        number: u64,
        #[serde(default)]
        issue_as_requirement: bool,
    },
    PreviewCreate {
        source_id: String,
        title: String,
    },
    PreviewNext {
        source_id: String,
        number: u64,
        #[serde(default)]
        goal: Option<super::progress::LifecycleGoalInput>,
    },
    Bind {
        source_id: String,
        number: u64,
        #[serde(default)]
        issue_as_requirement: bool,
        token: String,
        request_id: String,
    },
    Create {
        source_id: String,
        title: String,
        token: String,
        request_id: String,
    },
    OpenNext {
        source_id: String,
        number: u64,
        token: String,
        request_id: String,
        #[serde(default)]
        goal: Option<super::progress::LifecycleGoalInput>,
    },
    Verify {
        version: String,
        request_id: String,
        #[serde(default)]
        round: Option<String>,
    },
    Cancel {
        version: String,
        request_id: String,
        reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        round: Option<String>,
    },
    Confirm {
        version: String,
        request_id: String,
        input: ConfirmationInput,
        reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        round: Option<String>,
    },
    Restore {
        version: String,
        issue_version: String,
        request_id: String,
        reason: String,
        #[serde(default)]
        round: Option<String>,
    },
    Retry {
        request_id: String,
        #[serde(default)]
        round: Option<String>,
    },
    ResumePending {
        #[serde(default)]
        round: Option<String>,
    },
}

pub(super) fn conflict(message: &str) -> YssError {
    YssError::new(ErrorCode::Conflict, message)
}

fn changed(message: &str) -> YssError {
    YssError::new(ErrorCode::ConcurrentChange, message).context("httpStatus", 409)
}

fn hash(value: &impl Serialize) -> Result<String> {
    let value = serde_json::to_vec(value).map_err(|_| sources::invalid("无法编码轮次记录"))?;
    Ok(Sha256::of(&value).as_str().into())
}

fn encode(value: impl Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(|_| sources::invalid("无法编码轮次视图"))
}

fn operation_id(spec: &str, round: &str, request: &str) -> Result<String> {
    if request.is_empty() || request.len() > 128 || request.chars().any(char::is_control) {
        return Err(sources::invalid("工单操作标识无效"));
    }
    hash(&(spec, round, request))
}

fn start_operation(store: &Arc<Mutex<Store>>, spec: &str) -> Result<super::sync::Operation> {
    let path = jobs::lock_store(store)?.data_dir().to_owned();
    super::sync::Operation::start(&path, spec)
}

impl Binding {
    fn key(&self) -> Result<String> {
        hash(&(&self.spec_id, &self.local_round))
    }

    fn save(&self, store: &mut Store) -> Result<()> {
        store.put_record(BINDINGS, &self.key()?, self)
    }

    fn apply(&mut self, issue: &Issue, journal: &Journal) -> Result<()> {
        if let Some(head) = self.head
            && !journal
                .confirmed
                .iter()
                .any(|event| event.version == Some(head))
        {
            return Err(conflict("工单活动缺少先前核对的记录，请到原站核对历史"));
        }
        let latest = journal.current();
        if let Some(event) = latest.or(journal.pending.as_ref())
            && (!event.proposal.scope.same_round(&self.scope)
                || self.head.is_none() && event.proposal.scope != self.scope)
        {
            return Err(conflict("工单已关联到其他轮次，请核对原工单"));
        }
        self.head = journal.version();
        self.summary.version = self.head.map(|version| version.to_string());
        self.summary.url.clone_from(&issue.url);
        self.summary.read_at = Some(sources::now());
        if let Some(event) = latest {
            self.scope.clone_from(&event.proposal.scope);
        }
        self.observed = Some(issue.state.clone());
        self.outcome = latest.map(|event| event.proposal.outcome.clone());
        self.summary.state = self.outcome.as_ref().map(|value| value.state);
        self.problem = problem(issue, journal);
        if let Some(op) = &self.in_flight
            && journal.settled(op)
        {
            self.in_flight = None;
        }
        if self.disputed.as_ref().is_some_and(|op| journal.settled(op)) {
            self.disputed = None;
        }
        self.summary.pending = self.in_flight.is_some()
            || self.problem.is_some()
            || self.next_in_flight.is_some()
            || self.evidence_problem.is_some();
        Ok(())
    }
}

fn problem(issue: &Issue, journal: &Journal) -> Option<String> {
    if journal.pending.is_some() {
        let pending = "工单上有操作待回读，请核对该次操作结果";
        return Some(native_difference(issue, journal).map_or_else(
            || pending.into(),
            |difference| format!("{difference}。{pending}"),
        ));
    }
    native_difference(issue, journal)
}

fn native_difference(issue: &Issue, journal: &Journal) -> Option<String> {
    let event = journal.current()?;
    let proposal = &event.proposal;
    let state_differs = issue.state != proposal.outcome.state.native(issue.key.platform);
    let labels_differ =
        proposal.scope.observed_labels(issue) != proposal.scope.expected_labels(&proposal.outcome);
    match (state_differs, labels_differ) {
        (true, true) => Some("平台开关和阶段标签与已核对结果有差异".into()),
        (true, false) => Some("平台开关与已核对的轮次状态有差异，请比较原工单后处理".into()),
        (false, true) => Some("平台阶段标签与已核对结果有差异，请比较原工单后处理".into()),
        _ => None,
    }
}

fn bindings(store: &mut Store, spec_id: &str) -> Result<Vec<Binding>> {
    Ok(store
        .records::<Binding>(BINDINGS)?
        .into_iter()
        .filter(|binding| binding.spec_id == spec_id)
        .collect())
}

fn current_binding(
    store: &mut Store,
    spec_id: &str,
    round: Option<&str>,
) -> Result<Option<Binding>> {
    let records = super::progress::load(store)?;
    let current = super::progress::goal(&records, spec_id)
        .map(|goal| super::progress::goal_round_id(&records, goal));
    let all = bindings(store, spec_id)?;
    Ok(all.into_iter().find(|binding| {
        if let Some(round) = round {
            binding.summary.round == round
        } else {
            Some(binding.local_round.as_str()) == current.as_deref()
        }
    }))
}

pub(super) fn uses_issue(store: &mut Store, spec_id: &str) -> Result<bool> {
    Ok(current_binding(store, spec_id, None)?.is_some() || creation::is_pending(store, spec_id)?)
}

pub(super) fn canceled(store: &mut Store, spec_id: &str, version: &str) -> Result<bool> {
    let bindings = bindings(store, spec_id)?;
    if !bindings.iter().any(|binding| binding.summary.is_canceled()) {
        return Ok(false);
    }
    let records = super::progress::load(store)?;
    let target = records
        .goals
        .iter()
        .find(|goal| goal.goal.spec_id == spec_id && goal.goal_version == version);
    Ok(target.is_some_and(|goal| {
        let round = super::progress::goal_round_id(&records, goal);
        bindings
            .iter()
            .any(|binding| binding.local_round == round && binding.summary.is_canceled())
    }))
}

pub(super) fn archived_git(
    store: &mut Store,
    spec_id: &str,
    round: Option<&str>,
) -> Result<Option<Value>> {
    let Some(binding) = current_binding(store, spec_id, round)? else {
        return Ok(None);
    };
    if let Some(archive) = binding.legacy {
        return Ok(Some(archive));
    }
    let spec = sources::spec(store.state(), spec_id)?;
    let project = sources::project(store.state(), &spec.project_id)?;
    Ok(Some(serde_json::json!({
        "configured": false, "path": spec.source_path, "project": project.name, "rootPath": project.root_path,
        "remote": "", "branch": "",
    })))
}

fn current_project(store: &Arc<Mutex<Store>>, spec_id: &str) -> Result<String> {
    let store = jobs::lock_store(store)?;
    let spec = store
        .state()
        .specs
        .iter()
        .find(|item| item.id == spec_id)
        .ok_or_else(|| sources::missing("Spec 不存在"))?;
    Ok(spec.project_id.clone())
}

fn repository(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec_id: &str,
    source: &str,
    cancel: &Cancellation,
) -> Result<Repository> {
    let project_id = current_project(store, spec_id)?;
    let inventory = discover_issues(store, cache, cancel)?;
    inventory
        .sources
        .into_iter()
        .find(|item| item.id == source && item.project_id == project_id)
        .map(|item| item.repository)
        .ok_or_else(|| sources::invalid("该工单来源与本 Spec 登记的项目不匹配，请核对项目 tracker"))
}

fn stable_location(
    root: &Path,
    source_path: &str,
    cancel: &Cancellation,
) -> Result<(String, String)> {
    let git = checkout::repository(root, "origin", cancel)
        .or_else(|| {
            let names = checkout::git_text(root, &["remote"], cancel).ok()?;
            let mut names = names.lines().filter(|name| !name.is_empty());
            let name = names.next()?;
            if names.next().is_some() {
                return None;
            }
            checkout::repository(root, name, cancel)
        })
        .ok_or_else(|| sources::invalid("无法核对 Spec 源文件所在的远程 Git 仓库"))?;
    let path = if git.subpath.is_empty() {
        source_path.into()
    } else {
        format!("{}/{source_path}", git.subpath)
    };
    RelPath::new(&path).map_err(|_| sources::invalid("无法核对 Spec 的仓库相对路径"))?;
    Ok((git.identity, path))
}

fn shareable_code(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 96
        && !value.contains("..")
        && !value.starts_with('/')
        && !value.ends_with('/')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_./-".contains(&byte))
}

fn scope_of(
    snapshot: &Snapshot,
    spec_id: &str,
    progress: &ProgressSummary,
    cancel: &Cancellation,
) -> Result<Scope> {
    let spec = snapshot
        .specs
        .iter()
        .find(|spec| spec.record.id == spec_id)
        .ok_or_else(|| sources::missing("Spec 不存在"))?;
    let project = snapshot
        .projects
        .iter()
        .find(|project| project.record.id == spec.record.project_id)
        .filter(|project| project.record.active && spec.record.active)
        .ok_or_else(|| sources::invalid("请先启用该项目和 Spec"))?;
    let goal = progress
        .goal
        .as_ref()
        .ok_or_else(|| sources::invalid("请先设置本轮目标"))?;
    let digest = &goal.goal.spec_digest;
    if spec.content.artifact_digest.as_ref() != Some(digest) {
        return Err(changed("本轮采用的 Spec 版本与当前可核对材料有差异"));
    }
    let (repository, path) = stable_location(
        Path::new(&project.record.root_path),
        &spec.record.source_path,
        cancel,
    )?;
    let root = Path::new(&project.record.root_path);
    let source = sources::text(&crate::fs::Root::open(root)?, &spec.record.source_path)?;
    let file_digest = Sha256::of(source.as_bytes()).as_str().to_owned();
    let commit = checkout::head(root, cancel)
        .filter(|head| adopted::read_git(root, head, &path, &file_digest, cancel).is_ok());
    let mut participants = Vec::new();
    for participant in &goal.goal.participants {
        let project = snapshot
            .projects
            .iter()
            .find(|item| item.record.id == participant.project_id)
            .ok_or_else(|| sources::invalid("缺少本轮参与工程"))?;
        let participant_repo =
            checkout::repository(Path::new(&project.record.root_path), "origin", cancel)
                .map(|repo| repo.identity)
                .unwrap_or_else(|| participant.label.clone());
        participants.push((participant.role, participant_repo));
    }
    participants.sort();
    let goal_fingerprint = hash(&(
        &goal.goal.scope,
        &goal.goal.target,
        &goal.goal.stages,
        &goal.goal.acceptance_refs,
        &participants,
        digest,
    ))?;
    let round = hash(&(&repository, &path, &goal_fingerprint, &goal.created_at))?;
    Ok(Scope {
        source: Source {
            repository,
            path,
            digest: digest.clone(),
            file_digest: Some(file_digest),
            commit,
        },
        adopted: digest.clone(),
        round,
        goal: goal_fingerprint,
        target: goal.goal.target.kind,
        target_reference: goal
            .goal
            .target
            .reference
            .as_deref()
            .filter(|value| shareable_code(value))
            .map(str::to_owned),
        acceptance: goal
            .goal
            .acceptance_refs
            .iter()
            .filter(|value| value.starts_with("AC-") && shareable_code(value))
            .take(64)
            .cloned()
            .collect(),
        previous: None,
        plan: plan::Plan::share(snapshot, &goal.goal, cancel)?,
        requirement_version: None,
        labels: lifecycle_labels(Path::new(&project.record.root_path))?,
    })
}

fn shared_evidence(
    evidence: &Evidence,
    scope: &Scope,
    same_repository: bool,
) -> Option<EvidenceReference> {
    if !matches!(
        evidence.kind,
        EvidenceKind::Document
            | EvidenceKind::Artifact
            | EvidenceKind::Test
            | EvidenceKind::Merge
            | EvidenceKind::Environment
            | EvidenceKind::Acceptance
            | EvidenceKind::Handoff
    ) {
        return None;
    }
    let reference = &evidence.reference;
    let fingerprint = hash(&(evidence.kind, reference)).ok()?;
    let is_approved_ac = scope.acceptance.contains(reference);
    let url = reqwest::Url::parse(reference).ok().filter(|url| {
        if !same_repository {
            return false;
        }
        let Some((host, repository)) = scope.source.repository.split_once('/') else {
            return false;
        };
        let maybe_path = url.path().strip_prefix(&format!("/{repository}/"));
        let authority = url.host_str().map(|name| {
            url.port()
                .map_or_else(|| name.to_owned(), |port| format!("{name}:{port}"))
        });
        url.scheme() == "https"
            && authority.as_deref() == Some(host)
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && maybe_path.is_some_and(|path| {
                let Some((group, id)) = path.rsplit_once('/') else {
                    return false;
                };
                matches!(
                    group,
                    "issues"
                        | "pull"
                        | "-/issues"
                        | "-/work_items"
                        | "-/merge_requests"
                        | "-/pipelines"
                        | "-/jobs"
                ) && !id.is_empty()
                    && id.bytes().all(|byte| byte.is_ascii_digit())
            })
    });
    Some(EvidenceReference {
        kind: evidence.kind,
        fingerprint,
        outcome: evidence.outcome,
        reference: (is_approved_ac || url.is_some()).then(|| reference.clone()),
    })
}

fn project_outcome(progress: &ProgressSummary, scope: &Scope, tracker: &Repository) -> Outcome {
    let same_repository = tracker
        .origin
        .strip_prefix("https://")
        .is_some_and(|host| format!("{host}/{}", tracker.slug) == scope.source.repository);
    let stages: Vec<_> = progress
        .stages
        .iter()
        .map(|stage| StageFact {
            stage: stage.stage,
            applicable: stage.applicable,
            progress: stage.progress,
            validity: stage.validity,
            verified_at: stage.last_verified_at.clone(),
            verified: Some(super::progress::stage_completed(stage)),
            evidence: if stage.validity == Validity::Current {
                stage
                    .evidence
                    .iter()
                    .filter_map(|item| shared_evidence(item, scope, same_repository))
                    .take(6)
                    .collect()
            } else {
                Vec::new()
            },
        })
        .collect();
    let completed = stages
        .iter()
        .filter(|stage| stage.applicable && stage.verified == Some(true))
        .count();
    let total = stages.iter().filter(|stage| stage.applicable).count();
    let ongoing = progress.stages.iter().any(|stage| {
        stage.applicable
            && (stage.progress == Progress::Doing
                || stage
                    .participants
                    .iter()
                    .any(|p| p.progress == Progress::Doing))
    });
    let awaiting = stages.iter().any(|stage| {
        stage.stage == Stage::Implementation
            && stage.applicable
            && stage.progress == Progress::Done
            && stage.validity == Validity::Current
    }) && stages
        .iter()
        .filter(|stage| stage.applicable && stage.stage < Stage::Verification)
        .all(|stage| stage.verified == Some(true));
    let state = match progress.status {
        Status::Done => State::Done,
        Status::Canceled => State::Canceled,
        _ if ongoing => State::Doing,
        _ if awaiting && scope.target != super::progress::DeliveryTargetKind::Pending => {
            State::AwaitingAcceptance
        }
        Status::Doing | Status::Blocked => State::Doing,
        _ => State::Todo,
    };
    Outcome {
        state,
        evidence: progress.evidence_digest.clone(),
        primary_stage: progress.primary_stage,
        completion: ProgressCompletion { completed, total },
        stages,
        steps: progress
            .steps
            .iter()
            .map(|step| StepFact {
                id: step.id.clone(),
                blocker: shareable_note(&step.blocker),
                next_action: shareable_note(&step.next_action),
                prerequisites_pending: step.prerequisites_pending,
                progress: step.progress,
                validity: step.validity,
                evidence: step
                    .evidence
                    .iter()
                    .filter_map(|item| shared_evidence(item, scope, same_repository))
                    .take(2)
                    .collect(),
            })
            .collect(),
        verified_at: progress.last_verified_at.clone(),
        rejected: progress
            .stages
            .iter()
            .filter_map(|stage| {
                stage
                    .confirmation
                    .as_ref()
                    .filter(|decision| {
                        decision.confirmation.decision
                            == super::progress::ConfirmationDecision::Reject
                    })
                    .map(|_| stage.stage)
            })
            .collect(),
        automatic_close: state == State::Done
            && progress
                .last_delivery
                .as_ref()
                .is_some_and(|decision| decision.origin == DecisionOrigin::Automatic),
    }
}

fn check_bound(connection: &Connection, binding: &Binding, cancel: &Cancellation) -> Result<Issue> {
    let issue = connection.issue(binding.summary.issue.number, cancel)?;
    if issue.key != binding.summary.issue {
        return Err(conflict("原工单身份已变化，请核对仓库、实例及工单链接"));
    }
    Ok(issue)
}

fn view(
    all: &[Binding],
    binding: Option<&Binding>,
    live: Option<(&Issue, &Journal, bool)>,
) -> View {
    View {
        bound: binding.is_some_and(|item| item.head.is_some()),
        adopted_locally: binding.is_some_and(|item| !item.local_round.is_empty()),
        summary: binding.map(|item| item.summary.clone()),
        title: live.map(|(issue, _, _)| issue.title.clone()),
        observed: live.map(|(issue, _, _)| issue.state.clone()),
        managed_labels: live
            .and_then(|(issue, journal, _)| {
                journal
                    .current()
                    .or(journal.pending.as_ref())
                    .map(|event| event.proposal.scope.observed_labels(issue))
            })
            .unwrap_or_default(),
        issue_version: live.map(|(issue, _, _)| issue.version.clone()),
        version: live
            .and_then(|(_, journal, _)| journal.version().map(|version| version.to_string())),
        can_write: live.is_some_and(|(_, _, can_write)| can_write),
        scope: binding.map(|item| item.scope.clone()),
        outcome: binding.and_then(|item| item.outcome.clone()),
        problem: binding.and_then(|item| match (&item.problem, &item.evidence_problem) {
            (Some(remote), Some(evidence)) => Some(format!("{remote}。{evidence}")),
            (remote, evidence) => remote.clone().or_else(|| evidence.clone()),
        }),
        history: live
            .map(|(_, journal, _)| journal.confirmed.clone())
            .unwrap_or_default(),
        rounds: all.iter().map(|binding| binding.summary.clone()).collect(),
        can_retry: binding
            .is_some_and(|item| item.in_flight.is_some() || item.next_in_flight.is_some()),
        external_change: live
            .is_some_and(|(issue, journal, _)| native_difference(issue, journal).is_some()),
        requirement_changed: live.zip(binding).is_some_and(|((issue, _, _), item)| {
            item.scope
                .requirement_version
                .as_ref()
                .is_some_and(|version| *version != issue.material_version)
        }),
    }
}

pub(super) fn status(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    round: Option<&str>,
    cancel: &Cancellation,
) -> Result<View> {
    let (all, selected) = {
        let mut store = jobs::lock_store(store)?;
        if !store.state().specs.iter().any(|item| item.id == spec) {
            return Err(sources::missing("Spec 不存在"));
        }
        (
            bindings(&mut store, spec)?,
            current_binding(&mut store, spec, round)?,
        )
    };
    let Some(mut binding) = selected else {
        let mut empty = view(&all, None, None);
        if round.is_none() {
            match automatic::observe(store, spec, cancel) {
                Ok(Some(mut observed)) => {
                    observed.can_retry |= automatic::pending_request(store, spec)?.is_some();
                    return Ok(observed);
                }
                Ok(None) => {}
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(error) => empty.problem = Some(error.message),
            }
            if automatic::pending_request(store, spec)?.is_some() {
                empty.can_retry = true;
            }
        }
        if round.is_none() && creation::is_pending(&mut *jobs::lock_store(store)?, spec)? {
            empty.can_retry = true;
            empty.problem = Some("正在核对建票结果，本机材料与进展仍可保存".into());
        }
        return Ok(empty);
    };
    let read = (|| {
        let connection = Connection::open(&binding.repository, cancel)?;
        let issue = check_bound(&connection, &binding, cancel)?;
        let journal = journal::read(&connection, &issue, cancel)?;
        Ok::<_, YssError>((issue, journal, connection.writable))
    })();
    let pending_start = automatic::pending_request(store, spec)?.is_some();
    match read {
        Ok((issue, journal, writable)) => {
            if round.is_none()
                && let Some(successor) = journal
                    .current()
                    .and_then(|event| event.proposal.successor.clone())
            {
                match automatic::observe_successor(store, &binding, successor, cancel) {
                    Ok(Some(mut observed)) if observed.bound => {
                        observed
                            .rounds
                            .extend(all.iter().map(|round| round.summary.clone()));
                        return Ok(observed);
                    }
                    Ok(_) => {}
                    Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                    Err(error) => binding.evidence_problem = Some(error.message),
                }
            }
            let mut store = jobs::lock_store(store)?;
            // A read that raced a local write may display its result, but must
            // not overwrite that write's local observation.
            let mut actual = store
                .record::<Binding>(BINDINGS, &binding.key()?)?
                .ok_or_else(|| changed("轮次绑定已变化，请刷新"))?;
            match actual.apply(&issue, &journal) {
                Ok(()) => {
                    actual.save(&mut store)?;
                    if let Err(error) = sync_plan(&mut store, &actual, cancel) {
                        if error.code == ErrorCode::Cancelled {
                            return Err(error);
                        }
                        actual.summary.pending = true;
                        actual.evidence_problem = Some(error.message);
                    }
                    let mut observed =
                        view(&all, Some(&actual), Some((&issue, &journal, writable)));
                    observed.can_retry |= pending_start;
                    Ok(observed)
                }
                Err(error) => {
                    actual.summary.pending = true;
                    actual.problem = Some(error.message);
                    Ok(view(&all, Some(&actual), None))
                }
            }
        }
        Err(error) if error.code == ErrorCode::Cancelled => Err(error),
        Err(error) => {
            let mut store = jobs::lock_store(store)?;
            if let Some(mut latest) = store.record::<Binding>(BINDINGS, &binding.key()?)?
                && latest.head == binding.head
                && latest.summary.read_at == binding.summary.read_at
            {
                if !latest.summary.pending || latest.problem.as_deref() != Some(&error.message) {
                    latest.summary.pending = true;
                    latest.problem = Some(error.message);
                    latest.save(&mut store)?;
                }
                binding = latest;
            }
            Ok(view(&all, Some(&binding), None))
        }
    }
}

pub fn read(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    round: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    encode(status(store, spec, round, cancel)?)
}

fn sync_plan(store: &mut Store, binding: &Binding, cancel: &Cancellation) -> Result<()> {
    let Some(definition) = &binding.scope.plan else {
        return Ok(());
    };
    if current_binding(store, &binding.spec_id, None)?
        .is_none_or(|current| current.local_round != binding.local_round)
        || binding.summary.is_canceled()
    {
        return Ok(());
    }
    let snapshot = service::snapshot_for_spec(store, &binding.spec_id, cancel)?;
    let spec = sources::spec(store.state(), &binding.spec_id)?.clone();
    if snapshot
        .specs
        .first()
        .and_then(|view| view.content.artifact_digest.as_deref())
        != Some(binding.scope.adopted.as_str())
    {
        return Ok(());
    }
    let goal = definition.goal(&binding.scope, &snapshot, &spec, cancel)?;
    plan::use_goal(store, &snapshot, goal, true)?;
    Ok(())
}

fn save_observation(
    store: &Arc<Mutex<Store>>,
    binding: &mut Binding,
    issue: &Issue,
    journal: &Journal,
    cancel: &Cancellation,
) -> Result<()> {
    binding.apply(issue, journal)?;
    let mut store = jobs::lock_store(store)?;
    // Save the remote head first so a later read can recover a local update interrupted here.
    binding.save(&mut store)?;
    sync_plan(&mut store, binding, cancel)
}

fn preview(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    target: Candidate<'_>,
    cancel: &Cancellation,
) -> Result<BindingReview> {
    let repository = repository(store, cache, spec, target.source_id, cancel)?;
    let snapshot = service::snapshot_for_spec(&mut *jobs::lock_store(store)?, spec, cancel)?;
    let progress = snapshot
        .progress
        .get(spec)
        .ok_or_else(|| sources::missing("Spec 不存在"))?;
    let mut scope = scope_of(&snapshot, spec, progress, cancel)?;
    let local_round = progress
        .round_id
        .as_ref()
        .ok_or_else(|| sources::invalid("请先设置本轮目标"))?;
    let connection = Connection::open(&repository, cancel)?;
    let issue = connection.issue(target.number, cancel)?;
    let attached = bindings(&mut *jobs::lock_store(store)?, spec)?;
    if attached
        .iter()
        .any(|binding| binding.summary.issue == issue.key && binding.local_round != *local_round)
    {
        return Err(conflict("此工单已属于旧轮次，请为本轮选择另一条工单"));
    }
    let journal = journal::read(&connection, &issue, cancel)?;
    let bound = journal.current().or(journal.pending.as_ref());
    if let Some(event) = bound {
        let existing = &event.proposal.scope;
        if existing.source.repository != scope.source.repository
            || existing.source.path != scope.source.path
            || existing.adopted != scope.adopted
            || existing.goal != scope.goal
            || existing
                .source
                .file_digest
                .as_ref()
                .is_some_and(|digest| Some(digest) != scope.source.file_digest.as_ref())
        {
            return Err(conflict("所选工单已用于其他 Spec 或轮次"));
        }
        scope = existing.clone();
    } else if !issue.state.open && !matches!(progress.status, Status::Done | Status::Canceled) {
        return Err(conflict("所选工单已关闭，请选择适合本轮目标的开放工单"));
    } else if target.issue_as_requirement {
        scope.requirement_version = Some(issue.material_version.clone());
    }
    let outcome = project_outcome(progress, &scope, &repository);
    let token = hash(&(
        &issue.key,
        &issue.version,
        &scope,
        &outcome,
        journal.version(),
        &connection.actor.id,
    ))?;
    let can_write = connection.writable;
    let actor = connection.actor.id;
    Ok(BindingReview {
        preview: Preview {
            issue,
            scope,
            outcome,
            token,
            can_write,
            already_bound: bound.is_some(),
        },
        repository,
        local_round: local_round.clone(),
        actor,
    })
}

fn advance(
    connection: &Connection,
    issue: &Issue,
    proposal: &Proposal,
    mut journal: Journal,
    cancel: &Cancellation,
) -> Result<(Issue, Journal)> {
    let mut fresh = connection.issue(issue.key.number, cancel)?;
    if fresh.key != issue.key {
        return Err(changed("工单身份已变化，请重新核对"));
    }
    if journal.matching(proposal)?.is_none() {
        if journal.pending.as_ref().map(|event| event.id) != proposal.replaces
            || proposal.parent != journal.version()
            || fresh.state != proposal.before
            || proposal.scope.observed_labels(&fresh) != proposal.before_labels
            || proposal
                .reviewed_material
                .as_ref()
                .is_some_and(|expected| expected != &fresh.material_version)
        {
            return Err(changed("工单在提交前已有更新，请重新核对")
                .context("issueLifecycleSuperseded", true));
        }
        let posted = journal::propose(connection, &fresh, proposal, cancel);
        journal = journal::read(connection, &fresh, cancel)?;
        if journal.matching(proposal)?.is_none() {
            posted?;
            return Err(conflict("暂时无法从工单读回提交，请保留输入并核对"));
        }
        fresh = connection.issue(issue.key.number, cancel)?;
        if fresh.key != issue.key {
            return Err(changed("工单身份已变化，请重新核对"));
        }
        if journal
            .matching(proposal)?
            .is_some_and(|event| event.version.is_none())
            && (fresh.state != proposal.before
                || proposal.scope.observed_labels(&fresh) != proposal.before_labels)
        {
            return Err(
                changed("提交期间发现平台工单或阶段标签发生变化，请核对原工单")
                    .context("issueLifecycleDrift", true),
            );
        }
    }
    let event = journal.matching(proposal)?.expect("proposal was found");
    if event.version.is_some() {
        return Ok((fresh, journal));
    }
    let expected = event.proposal.outcome.state.native(issue.key.platform);
    let scope = &event.proposal.scope;
    let expected_labels = scope.expected_labels(&event.proposal.outcome);
    if (fresh.state != expected && fresh.state != proposal.before)
        || proposal
            .reviewed_material
            .as_ref()
            .is_some_and(|expected| expected != &fresh.material_version)
    {
        return Err(changed("平台工单已被直接修改，请核对原工单"));
    }
    let observed_labels = scope.observed_labels(&fresh);
    if observed_labels != expected_labels {
        if observed_labels.iter().any(|label| {
            !proposal.before_labels.contains(label) && !expected_labels.contains(label)
        }) {
            return Err(changed("平台阶段标签已被直接修改，请核对原工单"));
        }
        let updated = connection.set_labels(&fresh, &observed_labels, &expected_labels, cancel);
        fresh = connection.issue(issue.key.number, cancel)?;
        if fresh.key != issue.key || scope.observed_labels(&fresh) != expected_labels {
            updated?;
            return Err(conflict("尚未读回平台阶段标签，请核对该操作"));
        }
    }
    if fresh.state != expected {
        if fresh.state != proposal.before {
            return Err(changed("平台工单已被直接修改，请核对原工单"));
        }
        let updated = connection.set_state(&fresh, &expected, cancel);
        fresh = connection.issue(issue.key.number, cancel)?;
        if fresh.key != issue.key
            || fresh.state != expected
            || scope.observed_labels(&fresh) != expected_labels
        {
            updated?;
            return Err(conflict("尚未读回工单开关操作，请核对该操作"));
        }
    }
    // An explicitly reviewed restore can replace a disputed proposal while it
    // is pending. Recheck ownership before appending its confirmation.
    let observed = journal::read(connection, &fresh, cancel)?;
    let pending = observed.matching(proposal)?;
    fresh = connection.issue(issue.key.number, cancel)?;
    if fresh.key != issue.key {
        return Err(changed("工单身份在确认时发生变化"));
    }
    if pending.is_some_and(|event| event.version.is_some()) {
        return Ok((fresh, observed));
    }
    if pending.is_none() {
        return Err(changed("工单待核对记录已变化，请重新读取"));
    }
    if fresh.state != expected || scope.observed_labels(&fresh) != expected_labels {
        return Err(
            changed("确认前发现平台工单或阶段标签发生变化，请核对原工单")
                .context("issueLifecycleDrift", true),
        );
    }
    let confirmed = journal::confirm(connection, &fresh, event, cancel);
    journal = journal::read(connection, &fresh, cancel)?;
    let verified = journal
        .matching(proposal)?
        .is_some_and(|event| event.version.is_some());
    if !verified {
        confirmed?;
        return Err(conflict("尚未读回工单操作的确认记录，请重试同一次操作"));
    }
    let readback = connection.issue(issue.key.number, cancel)?;
    if readback.key != issue.key {
        return Err(changed("工单身份在读回时发生变化"));
    }
    Ok((readback, journal))
}

fn dispatch(
    store: &Arc<Mutex<Store>>,
    binding: &mut Binding,
    connection: &Connection,
    issue: &Issue,
    journal: Journal,
    operation: OperationInput,
    cancel: &Cancellation,
) -> Result<View> {
    let previous = jobs::lock_store(store)?
        .record::<OperationInput>(OPERATIONS, &operation.proposal.operation)?;
    if previous
        .as_ref()
        .is_some_and(|original| original.request_digest != operation.request_digest)
    {
        return Err(conflict("该操作标识已用于不同的输入"));
    }
    let operation = previous.unwrap_or(operation);
    let id = &operation.proposal.operation;
    if operation.no_change
        || journal
            .matching(&operation.proposal)?
            .is_some_and(|event| event.version.is_some())
    {
        save_observation(store, binding, issue, &journal, cancel)?;
        let rounds = bindings(&mut *jobs::lock_store(store)?, &binding.spec_id)?;
        return Ok(view(
            &rounds,
            Some(binding),
            Some((issue, &journal, connection.writable)),
        ));
    }
    if binding.disputed.as_ref() == Some(id)
        && (issue.state != operation.proposal.before
            || operation.proposal.scope.observed_labels(issue) != operation.proposal.before_labels)
    {
        return Err(conflict("上次提交发现平台差异，请先核对并处理该差异")
            .context("issueLifecyclePending", true));
    }
    let previous_pending = binding.in_flight.clone();
    {
        let mut store = jobs::lock_store(store)?;
        if binding
            .in_flight
            .as_ref()
            .is_some_and(|pending| pending != id)
            && !journal.pending.as_ref().is_some_and(|pending| {
                operation.proposal.replaces == Some(pending.id)
                    && binding.in_flight.as_ref() == Some(&pending.proposal.operation)
            })
        {
            return Err(conflict("本轮已有待核对操作，请先恢复该次操作"));
        }
        if !store.has_record(OPERATIONS, id)? {
            store.put_record(OPERATIONS, id, &operation)?;
        }
        binding.in_flight = Some(id.clone());
        binding.summary.pending = true;
        binding.save(&mut store)?;
    }
    match advance(connection, issue, &operation.proposal, journal, cancel) {
        Ok((issue, journal)) => {
            save_observation(store, binding, &issue, &journal, cancel)?;
            let rounds = bindings(&mut *jobs::lock_store(store)?, &binding.spec_id)?;
            Ok(view(
                &rounds,
                Some(binding),
                Some((&issue, &journal, connection.writable)),
            ))
        }
        Err(error) => {
            let mut store = jobs::lock_store(store)?;
            if let Some(latest) = store.record::<Binding>(BINDINGS, &binding.key()?)? {
                *binding = latest;
            }
            if error.context.contains_key("issueLifecycleSuperseded") {
                if binding.head.is_none() {
                    store.delete_record(BINDINGS, &binding.key()?)?;
                } else {
                    binding.in_flight = previous_pending.filter(|previous| previous != id);
                    binding.summary.pending = true;
                    binding.problem = Some(error.message.clone());
                    binding.save(&mut store)?;
                }
                return Err(error);
            }
            if error.context.contains_key("issueLifecycleDrift") {
                binding.disputed = Some(id.clone());
            }
            binding.problem = Some(error.message.clone());
            binding.save(&mut store)?;
            Err(error.context("issueLifecyclePending", true))
        }
    }
}

fn shareable_note(note: &str) -> String {
    explicit_reason(note)
        .ok()
        .filter(|line| line.chars().count() <= 100)
        .unwrap_or_default()
}

fn explicit_reason(reason: &str) -> Result<String> {
    let reason = reason.trim();
    if reason.is_empty()
        || reason.chars().count() > 400
        || reason.chars().any(char::is_control)
        || reason.contains("://")
        || reason.contains('\\')
        || reason.split_whitespace().any(|word| word.starts_with('/'))
    {
        return Err(sources::invalid(
            "请填写 1 到 400 字的共享原因，使用单行文字",
        ));
    }
    Ok(reason.into())
}

fn bind(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    target: Candidate<'_>,
    token: &str,
    request_id: &str,
    cancel: &Cancellation,
) -> Result<View> {
    let existing = current_binding(&mut *jobs::lock_store(store)?, spec, None)?;
    if let Some(mut binding) = existing {
        let operation = operation_id(spec, &binding.local_round, request_id)?;
        let fingerprint = hash(&("bind", target, token))?;
        let previous = jobs::lock_store(store)?.record::<OperationInput>(OPERATIONS, &operation)?;
        if let Some(previous) = previous {
            if previous.request_digest != fingerprint {
                return Err(conflict("该操作标识已用于不同的绑定输入"));
            }
            return resume(store, &mut binding, previous, cancel);
        }
        return Err(conflict("本轮已有关联或待核对工单，请先核对原工单"));
    }
    let review = preview(store, cache, spec, target, cancel)?;
    if review.preview.token != token {
        return Err(changed(
            "工单、登录身份或本轮材料已变化，请重新预览绑定范围",
        ));
    }
    complete_binding(
        store,
        spec,
        review,
        request_id,
        hash(&("bind", target, token))?,
        cancel,
    )
}

fn complete_binding(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    review: BindingReview,
    request_id: &str,
    request_digest: String,
    cancel: &Cancellation,
) -> Result<View> {
    let BindingReview {
        preview,
        repository,
        local_round,
        actor,
    } = review;
    let legacy = Some(super::sync::status(store, spec, cancel)?);
    let mut binding = Binding {
        spec_id: spec.into(),
        local_round,
        repository: repository.clone(),
        scope: preview.scope.clone(),
        summary: Summary {
            issue: preview.issue.key.clone(),
            round: preview.scope.round.clone(),
            url: preview.issue.url.clone(),
            pending: false,
            state: None,
            read_at: None,
            version: None,
        },
        head: None,
        outcome: None,
        problem: None,
        observed: None,
        legacy,
        in_flight: None,
        disputed: None,
        next_in_flight: None,
        evidence_problem: None,
    };
    let connection = Connection::open(&repository, cancel)?;
    if connection.actor.id != actor {
        return Err(changed("工单登录身份已变化，请重新预览绑定范围"));
    }
    let issue = check_bound(&connection, &binding, cancel)?;
    if issue.version != preview.issue.version {
        return Err(changed("工单已变化，请重新预览绑定范围"));
    }
    let journal = journal::read(&connection, &issue, cancel)?;
    if preview.already_bound {
        if journal.current().is_none() {
            return Err(conflict("工单绑定尚待回读，请从原操作恢复"));
        }
        adopted::remember(&mut *jobs::lock_store(store)?, spec, &preview.scope)?;
        save_observation(store, &mut binding, &issue, &journal, cancel)?;
        let rounds = bindings(&mut *jobs::lock_store(store)?, spec)?;
        return Ok(view(
            &rounds,
            Some(&binding),
            Some((&issue, &journal, connection.writable)),
        ));
    }
    if journal.current().is_some() || journal.pending.is_some() {
        return Err(changed("所选工单已有新绑定，请重新预览并比较实际轮次"));
    }
    connection.require_write(cancel)?;
    adopted::remember(&mut *jobs::lock_store(store)?, spec, &preview.scope)?;
    let proposal = Proposal {
        operation: operation_id(spec, &binding.local_round, request_id)?,
        parent: None,
        issue: issue.key.clone(),
        author: connection.actor.id,
        before: issue.state.clone(),
        before_labels: preview.scope.observed_labels(&issue),
        reviewed_material: Some(issue.material_version.clone()),
        scope: preview.scope,
        outcome: preview.outcome,
        decision: Decision::Bind,
        reason: None,
        successor: None,
        replaces: None,
    };
    let operation = OperationInput {
        request_digest,
        proposal,
        no_change: false,
    };
    dispatch(
        store,
        &mut binding,
        &connection,
        &issue,
        journal,
        operation,
        cancel,
    )
}

pub(super) use adopted::document as adopted_document;

fn resume(
    store: &Arc<Mutex<Store>>,
    binding: &mut Binding,
    previous: OperationInput,
    cancel: &Cancellation,
) -> Result<View> {
    let repository = binding.repository.clone();
    let connection = Connection::open(&repository, cancel)?;
    if connection.actor.id != previous.proposal.author {
        return Err(conflict("请使用发起该操作的平台身份核对原回执"));
    }
    let issue = check_bound(&connection, binding, cancel)?;
    let journal = journal::read(&connection, &issue, cancel)?;
    dispatch(
        store,
        binding,
        &connection,
        &issue,
        journal,
        previous,
        cancel,
    )
}

fn verification(
    store: &Arc<Mutex<Store>>,
    binding: &Binding,
    current: &Outcome,
    cancel: &Cancellation,
) -> Result<Outcome> {
    if current.state == State::Canceled {
        return Ok(current.clone());
    }
    let snapshot =
        service::snapshot_for_spec(&mut *jobs::lock_store(store)?, &binding.spec_id, cancel)?;
    let progress =
        super::progress::project_round(&snapshot, &binding.spec_id, &binding.local_round)
            .ok_or_else(|| sources::missing("本机缺少原轮采用目标"))?;
    if scope_of(&snapshot, &binding.spec_id, &progress, cancel)?.goal != binding.scope.goal {
        return Err(changed("当前检出无法核对该轮采用的版本，请切回采用版本"));
    }
    let mut next = project_outcome(&progress, &binding.scope, &binding.repository);
    if let Some(plan) = &binding.scope.plan {
        retain_portable_progress(plan, current, &mut next);
    }
    let verified_failure = current.stages.iter().any(|previous| {
        stage_fact(&next, previous.stage).is_some_and(|observed| invalidates(previous, observed))
    });
    if missing_verified_stage(current, &next, None)
        || (next.state.open_progress() < current.state.open_progress() && !verified_failure)
    {
        return Err(conflict(
            "本机缺少工单已核实的阶段依据，请核对原证据后再推进",
        ));
    }
    next.rejected.clone_from(&current.rejected);
    apply_rejections(&mut next);
    if !next.rejected.is_empty() && next.state == State::Done {
        next.state = State::AwaitingAcceptance;
        next.automatic_close = false;
    }
    if current.state == State::Done && next.state != State::Done {
        if !current.automatic_close || !verified_failure {
            return Err(conflict(
                "暂未取得足以纠正原验收结果的证据，保留上次核对状态",
            ));
        }
        next.state = State::AwaitingAcceptance;
        next.automatic_close = false;
    } else if current.state == State::Done {
        next.automatic_close = current.automatic_close;
    }
    Ok(next)
}

// A new device may have the Spec but lack another participant's private report.
// The accepted remote facts still describe that work. A fresh final acceptance
// or correction must apply to the same adopted round and scope.
fn retain_portable_progress(plan: &plan::Plan, previous: &Outcome, observed: &mut Outcome) {
    for step in &mut observed.steps {
        if step.progress == Progress::Todo
            && step.validity == Validity::Unverified
            && let Some(known) = previous.steps.iter().find(|known| known.id == step.id)
        {
            step.clone_from(known);
        }
        if step.prerequisites_pending {
            step.validity = Validity::Current;
            step.prerequisites_pending = false;
        }
    }

    let mut ready = std::collections::BTreeSet::new();
    loop {
        let before = ready.len();
        for step in &plan.steps {
            if step.depends_on.iter().all(|id| ready.contains(id.as_str()))
                && observed.steps.iter().any(|fact| {
                    fact.id == step.id
                        && fact.progress == Progress::Done
                        && fact.validity == Validity::Current
                })
            {
                ready.insert(step.id.as_str());
            }
        }
        if ready.len() == before {
            break;
        }
    }
    for fact in &mut observed.steps {
        if fact.progress == Progress::Done
            && fact.validity == Validity::Current
            && !ready.contains(fact.id.as_str())
        {
            fact.validity = Validity::NeedsReview;
            fact.prerequisites_pending = true;
        }
    }

    if previous.state == State::Done || observed.state == State::Done {
        return;
    }
    for stage in &mut observed.stages {
        if stage.stage == Stage::Delivery {
            continue;
        }
        if let Some(known) = stage_fact(previous, stage.stage)
            && known.verified == Some(true)
            && stage.verified != Some(true)
            && !invalidates(known, stage)
            && plan.steps.iter().any(|step| step.stage == stage.stage)
        {
            stage.clone_from(known);
        }
    }
    observed.completion.completed = observed
        .stages
        .iter()
        .filter(|stage| stage.applicable && stage.verified == Some(true))
        .count();
    if observed.state.open_progress() < previous.state.open_progress()
        && !observed.stages.iter().any(|stage| {
            stage_fact(previous, stage.stage).is_some_and(|known| invalidates(known, stage))
        })
    {
        observed.state = previous.state;
    }
}

fn revise_plan(
    store: &Arc<Mutex<Store>>,
    binding: &Binding,
    target: Option<super::progress::DeliveryTarget>,
    steps: Option<Vec<super::progress::ExecutionStep>>,
    cancel: &Cancellation,
) -> Result<Scope> {
    let definition = binding
        .scope
        .plan
        .as_ref()
        .ok_or_else(|| conflict("本轮还没有共享执行计划"))?;
    let mut store = jobs::lock_store(store)?;
    let snapshot = service::snapshot_for_spec(&mut store, &binding.spec_id, cancel)?;
    let spec = sources::spec(store.state(), &binding.spec_id)?.clone();
    let mut goal = definition.goal(&binding.scope, &snapshot, &spec, cancel)?;
    if let Some(target) = target {
        goal.target = target;
    }
    if let Some(steps) = steps {
        if steps.iter().any(|step| {
            goal.steps
                .iter()
                .any(|prior| prior.id == step.id && prior != step)
        }) {
            return Err(sources::invalid(
                "修改步骤的验收或依赖时使用新步骤标识，以保留历史依据",
            ));
        }
        goal.steps = steps;
    }
    super::progress::validate_goal_input(&snapshot, &goal)?;
    let mut summary = snapshot
        .progress
        .get(&binding.spec_id)
        .cloned()
        .ok_or_else(|| sources::missing("缺少本轮进度"))?;
    let adopted = summary
        .goal
        .as_mut()
        .ok_or_else(|| sources::missing("请先接手共享工单"))?;
    adopted.goal = goal;
    let refreshed = scope_of(&snapshot, &binding.spec_id, &summary, cancel)?;
    if refreshed.source.file_digest != binding.scope.source.file_digest
        || refreshed.adopted != binding.scope.adopted
    {
        return Err(changed("采用材料已变化，请先核对本轮版本"));
    }
    let mut next = binding.scope.clone();
    next.goal = refreshed.goal;
    next.target = refreshed.target;
    next.target_reference = refreshed.target_reference;
    next.plan = refreshed.plan;
    Ok(next)
}

fn stage_fact(outcome: &Outcome, stage: Stage) -> Option<&StageFact> {
    outcome.stages.iter().find(|fact| fact.stage == stage)
}

fn invalidates(previous: &StageFact, observed: &StageFact) -> bool {
    observed.validity == Validity::Current
        && previous.evidence.iter().any(|adopted| {
            adopted.outcome == Some(EvidenceOutcome::Passed)
                && observed.evidence.iter().any(|current| {
                    current.fingerprint == adopted.fingerprint
                        && current.outcome == Some(EvidenceOutcome::Failed)
                })
        })
}

fn missing_verified_stage(
    current: &Outcome,
    next: &Outcome,
    deciding_stage: Option<Stage>,
) -> bool {
    current.stages.iter().any(|previous| {
        if Some(previous.stage) == deciding_stage
            || (!previous.applicable && previous.verified != Some(true))
            || previous.validity != Validity::Current
        {
            return false;
        }
        let Some(observed) = stage_fact(next, previous.stage) else {
            return true;
        };
        if previous == observed || invalidates(previous, observed) {
            return false;
        }
        let parse_time = |value: &Option<String>| {
            time::OffsetDateTime::parse(
                value.as_deref()?,
                &time::format_description::well_known::Rfc3339,
            )
            .ok()
        };
        let has_current_progress = observed.validity == Validity::Current
            && matches!(
                observed.progress,
                Progress::Doing | Progress::Blocked | Progress::Done | Progress::Skipped
            );
        let was_complete = matches!(previous.progress, Progress::Done | Progress::Skipped);
        let is_complete = matches!(observed.progress, Progress::Done | Progress::Skipped);
        let verified_at = parse_time(&observed.verified_at);
        let previous_at = parse_time(&previous.verified_at);
        !has_current_progress
            || was_complete && !is_complete
            || previous.verified == Some(true) && observed.verified == Some(false)
            || verified_at < previous_at
    })
}

fn apply_rejections(outcome: &mut Outcome) {
    for stage in &mut outcome.stages {
        if outcome.rejected.contains(&stage.stage)
            && stage.applicable
            && stage.verified == Some(true)
        {
            stage.verified = Some(false);
            outcome.completion.completed -= 1;
        }
    }
}

fn decided_outcome(
    store: &Arc<Mutex<Store>>,
    binding: &Binding,
    current: &Outcome,
    input: &ConfirmationInput,
    cancel: &Cancellation,
) -> Result<Outcome> {
    if !input.acceptance_refs.is_empty() {
        return Err(sources::invalid(
            "共享工单当前按阶段记录决定，逐项决定适用于本机轮次",
        ));
    }
    if current.state == State::Canceled || input.spec_id != binding.spec_id {
        return Err(conflict("该人工决定无法应用到当前远程轮次"));
    }
    let snapshot =
        service::snapshot_for_spec(&mut *jobs::lock_store(store)?, &binding.spec_id, cancel)?;
    let progress = snapshot
        .progress
        .get(&binding.spec_id)
        .ok_or_else(|| sources::missing("Spec 不存在"))?;
    if progress.goal_version.as_deref() != Some(input.goal_version.as_str())
        || scope_of(&snapshot, &binding.spec_id, progress, cancel)?.goal != binding.scope.goal
    {
        return Err(changed("请核对当前轮次和采用版本后重新提交人工决定"));
    }
    let mut records = snapshot.progress_records.clone();
    let effects =
        super::progress::prepare_confirmation(&snapshot, &records, input.clone(), &sources::now())?;
    super::progress::include_pending(&mut records, &effects)?;
    let projected = super::progress::project(&snapshot, &records);
    let mut next = project_outcome(
        projected
            .get(&binding.spec_id)
            .ok_or_else(|| sources::missing("Spec 不存在"))?,
        &binding.scope,
        &binding.repository,
    );
    if missing_verified_stage(current, &next, Some(input.stage)) {
        return Err(conflict("本机缺少工单已核实的其他阶段依据，请先核对原证据"));
    }
    next.rejected.clone_from(&current.rejected);
    next.rejected.retain(|stage| stage != &input.stage);
    if input.decision == ConfirmationDecision::Reject {
        next.rejected.push(input.stage);
        next.rejected.sort_unstable();
    }
    apply_rejections(&mut next);
    if !next.rejected.is_empty()
        && (next.state == State::Done
            || matches!(current.state, State::Done | State::AwaitingAcceptance))
    {
        next.state = State::AwaitingAcceptance;
        next.automatic_close = false;
    } else if next.state.open_progress() < current.state.open_progress() {
        return Err(conflict(
            "当前证据不足以核对这项决定，请保留工单的已核实结果",
        ));
    }
    Ok(next)
}

fn has_verification_request(
    store: &Arc<Mutex<Store>>,
    binding: &Binding,
    request_id: &str,
) -> Result<bool> {
    let id = operation_id(&binding.spec_id, &binding.local_round, request_id)?;
    let previous = jobs::lock_store(store)?.record::<OperationInput>(OPERATIONS, &id)?;
    if previous.as_ref().is_some_and(|original| {
        !matches!(
            original.proposal.decision,
            Decision::Verify | Decision::Correct
        )
    }) {
        return Err(conflict("该操作标识已用于其他工单操作"));
    }
    Ok(previous.is_some())
}

fn receipt(value: Result<Value>) -> UpdateReceipt {
    match value {
        Ok(value) => UpdateReceipt {
            summary: serde_json::from_value(value["summary"].clone()).ok(),
            problem: value["problem"].as_str().map(str::to_owned),
        },
        Err(error) => UpdateReceipt {
            summary: None,
            problem: Some(error.message),
        },
    }
}

pub(super) fn reconcile_authorized(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    goal_version: Option<&str>,
    request_id: &str,
    cancel: &Cancellation,
) -> Result<Option<UpdateReceipt>> {
    let binding = {
        let mut store = jobs::lock_store(store)?;
        if goal_version.is_some()
            && super::progress::load_goal_version(&mut store, spec)?.as_deref() != goal_version
        {
            return Ok(None);
        }
        current_binding(&mut store, spec, None)?
    };
    let Some(binding) = binding else {
        return Ok(None);
    };
    let round = Some(binding.summary.round.clone());
    let view = status(store, spec, round.as_deref(), cancel)?;
    if view.summary.as_ref().and_then(|summary| summary.state) == Some(State::Canceled) {
        return Ok(Some(UpdateReceipt {
            summary: view.summary,
            problem: view.problem,
        }));
    }
    let retry = match has_verification_request(store, &binding, request_id) {
        Ok(retry) => retry,
        Err(error) => return Ok(Some(receipt(Err(error)))),
    };
    if retry {
        return Ok(Some(receipt(execute(
            store,
            spec,
            Request::Retry {
                request_id: request_id.into(),
                round,
            },
            cancel,
        ))));
    }
    let version = view.version;
    let Some(version) = version else {
        return Ok(Some(UpdateReceipt {
            summary: view.summary,
            problem: view
                .problem
                .or_else(|| Some("远程工单结果待读取，本机事实已保留".into())),
        }));
    };
    let result = execute(
        store,
        spec,
        Request::Verify {
            version,
            request_id: request_id.into(),
            round,
        },
        cancel,
    );
    Ok(Some(receipt(result)))
}

pub fn mutate_authorized(
    store: &Arc<Mutex<Store>>,
    request: MutationRequest,
    cancel: &Cancellation,
) -> Result<MutationResult> {
    let fact = match &request.action {
        Action::ReportProgress { input } => {
            Some((input.spec_id.clone(), Some(input.goal_version.clone())))
        }
        Action::ReconcileProgress { spec_id } => Some((spec_id.clone(), None)),
        _ => None,
    };
    let manual = match &request.action {
        Action::ConfirmProgress { input } => Some(input.spec_id.as_str()),
        Action::CancelLifecycleGoal { input } => Some(input.spec_id.as_str()),
        _ => None,
    };
    let request_id = request
        .request_id
        .clone()
        .map(Ok)
        .unwrap_or_else(crate::fs::unique_id)?;
    if let Some(spec) = manual {
        let guard = start_operation(store, spec)?;
        let binding = current_binding(&mut *jobs::lock_store(store)?, spec, None)?;
        if let Some(binding) = binding {
            if matches!(&request.action, Action::ConfirmProgress { input } if !input.acceptance_refs.is_empty())
            {
                return Err(sources::invalid("工单共享轮次当前仅支持共享阶段确认"));
            }
            drop(guard);
            let round = Some(binding.summary.round);
            let observed = match &request.action {
                Action::ConfirmProgress { input } => input.expected_remote_version.as_ref(),
                Action::CancelLifecycleGoal { input } => input.expected_remote_version.as_ref(),
                _ => unreachable!(),
            };
            let version = observed
                .cloned()
                .ok_or_else(|| conflict("请先读回本轮工单，并提交用户核对的远程版本"))?;
            let operation = match &request.action {
                Action::ConfirmProgress { input } => Request::Confirm {
                    version,
                    request_id,
                    input: input.clone(),
                    round,
                    reason: match (&input.shared_reason, input.decision) {
                        (Some(reason), _) => reason.clone(),
                        (None, ConfirmationDecision::Reject) => {
                            return Err(sources::invalid("人工退回需要工单共享原因"));
                        }
                        (None, ConfirmationDecision::Confirm) => "经 YSS 核对的人工决定".into(),
                    },
                },
                Action::CancelLifecycleGoal { input } => {
                    let current =
                        super::progress::load_goal_version(&mut *jobs::lock_store(store)?, spec)?;
                    if current.as_deref() != Some(input.goal_version.as_str()) {
                        return Err(changed("原目标已变化，请重新核对要取消的轮次"));
                    }
                    Request::Cancel {
                        version,
                        request_id,
                        reason: input.reason.clone(),
                        round,
                    }
                }
                _ => unreachable!(),
            };
            let remote = execute(store, spec, operation, cancel)?;
            let mut result = if matches!(request.action, Action::ConfirmProgress { .. }) {
                let local = service::mutate(&mut *jobs::lock_store(store)?, request.clone());
                match local {
                    Ok(result) => result,
                    // The shared decision was read back. The local basis may
                    // have changed while it was being posted.
                    Err(_) => remote_result(store, spec)?,
                }
            } else {
                remote_result(store, spec)?
            };
            result.remote_issue = Some(receipt(Ok(remote)));
            return Ok(result);
        }
        return service::mutate(&mut *jobs::lock_store(store)?, request);
    }
    let _goal_guard = match &request.action {
        Action::BeginLifecycleGoal { input } => Some(start_operation(store, &input.spec_id)?),
        Action::SetLifecycleGoal { input, .. } => Some(start_operation(store, &input.spec_id)?),
        Action::ReopenLifecycleGoal { input } => Some(start_operation(store, &input.spec_id)?),
        _ => None,
    };
    let mut result = service::mutate(&mut *jobs::lock_store(store)?, request)?;
    if let Some((spec, version)) = fact {
        result.remote_issue =
            reconcile_authorized(store, &spec, version.as_deref(), &request_id, cancel)
                .unwrap_or_else(|error| {
                    Some(UpdateReceipt {
                        summary: None,
                        problem: Some(error.message),
                    })
                });
    }
    Ok(result)
}

fn remote_result(store: &Arc<Mutex<Store>>, spec: &str) -> Result<MutationResult> {
    let store = jobs::lock_store(store)?;
    let project = sources::spec(store.state(), spec)?;
    Ok(MutationResult {
        confirmation: None,
        response_id: None,
        goal_version: None,
        revision: store.state().revision,
        project_id: Some(project.project_id.clone()),
        spec_id: Some(spec.into()),
        task_ids: Vec::new(),
        view_id: None,
        remote_issue: None,
    })
}

pub fn execute(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    request: Request,
    cancel: &Cancellation,
) -> Result<Value> {
    let cache = SourceCache::default();
    execute_cached(store, &cache, spec, request, cancel)
}

pub(super) fn execute_cached(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    request: Request,
    cancel: &Cancellation,
) -> Result<Value> {
    match &request {
        Request::Start { goal, request_id } => {
            return encode(automatic::start(
                store,
                spec,
                goal.clone(),
                request_id,
                cancel,
            )?);
        }
        Request::Sources => {
            let project = current_project(store, spec)?;
            let mut inventory = discover_issues(store, cache, cancel)?;
            inventory
                .sources
                .retain(|source| source.project_id == project);
            return encode(inventory);
        }
        Request::Preview {
            source_id,
            number,
            issue_as_requirement,
        } => {
            let target = Candidate {
                source_id,
                number: *number,
                issue_as_requirement: *issue_as_requirement,
            };
            return encode(preview(store, cache, spec, target, cancel)?.preview);
        }
        Request::PreviewCreate { source_id, title } => {
            return encode(creation::preview(
                store, cache, spec, source_id, title, cancel,
            )?);
        }
        Request::PreviewNext {
            source_id,
            number,
            goal,
        } => {
            return encode(successor::preview(
                store,
                cache,
                spec,
                source_id,
                *number,
                goal.clone(),
                cancel,
            )?);
        }
        Request::Bind {
            source_id,
            number,
            issue_as_requirement,
            token,
            request_id,
        } => {
            let _op = start_operation(store, spec)?;
            if creation::is_pending(&mut *jobs::lock_store(store)?, spec)? {
                return Err(conflict("本轮已有建票结果待核对，请先恢复上次提交"));
            }
            let target = Candidate {
                source_id,
                number: *number,
                issue_as_requirement: *issue_as_requirement,
            };
            return encode(bind(store, cache, spec, target, token, request_id, cancel)?);
        }
        Request::OpenNext {
            source_id,
            number,
            token,
            request_id,
            goal,
        } => {
            let _op = start_operation(store, spec)?;
            return encode(successor::open(
                store,
                cache,
                spec,
                successor::OpenInput {
                    source: source_id,
                    number: *number,
                    token,
                    request_id,
                    goal: goal.clone(),
                },
                cancel,
            )?);
        }
        Request::Create {
            source_id,
            title,
            token,
            request_id,
        } => {
            let _op = start_operation(store, spec)?;
            return encode(creation::create(
                store,
                cache,
                spec,
                creation::CreateInput {
                    source: source_id,
                    title,
                    token,
                    request_id,
                },
                cancel,
            )?);
        }
        _ => {}
    }
    if matches!(request, Request::ResumePending { round: None }) {
        let binding = current_binding(&mut *jobs::lock_store(store)?, spec, None)?;
        if binding
            .as_ref()
            .is_none_or(|round| round.in_flight.is_none() && round.next_in_flight.is_none())
            && let Some(id) = automatic::pending_request(store, spec)?
        {
            return encode(automatic::start(store, spec, None, &id, cancel)?);
        }
    }
    let _op = start_operation(store, spec)?;
    if let Request::ResumePending { round } = &request {
        if round.is_none() && creation::is_pending(&mut *jobs::lock_store(store)?, spec)? {
            return encode(creation::resume(store, cache, spec, cancel)?);
        }
        let binding = current_binding(&mut *jobs::lock_store(store)?, spec, round.as_deref())?
            .ok_or_else(|| sources::missing("未找到对应的工单轮次"))?;
        if let Some(pending) = &binding.next_in_flight {
            return encode(successor::resume(store, spec, pending, cancel)?);
        }
        let (mut binding, pending) = {
            let mut store = jobs::lock_store(store)?;
            let binding = current_binding(&mut store, spec, round.as_deref())?
                .ok_or_else(|| sources::missing("未找到对应的工单轮次"))?;
            let pending = binding
                .in_flight
                .as_ref()
                .ok_or_else(|| sources::missing("当前没有待核对的工单操作"))?;
            let operation = store
                .record::<OperationInput>(OPERATIONS, pending)?
                .ok_or_else(|| sources::missing("未找到待核对的工单操作"))?;
            (binding, operation)
        };
        return encode(resume(store, &mut binding, pending, cancel)?);
    }
    let (request_id, round) = match &request {
        Request::Verify {
            request_id, round, ..
        }
        | Request::SetTarget {
            request_id, round, ..
        }
        | Request::UpdatePlan {
            request_id, round, ..
        }
        | Request::Retry { request_id, round }
        | Request::Restore {
            request_id, round, ..
        }
        | Request::Cancel {
            request_id, round, ..
        }
        | Request::Confirm {
            request_id, round, ..
        } => (request_id, round.as_deref()),
        _ => unreachable!("binding handled above"),
    };
    let mut binding = current_binding(&mut *jobs::lock_store(store)?, spec, round)?
        .ok_or_else(|| sources::invalid("该轮尚未绑定远程工单"))?;
    let op = operation_id(spec, &binding.local_round, request_id)?;
    let request_digest = hash(&request)?;
    let previous = jobs::lock_store(store)?.record::<OperationInput>(OPERATIONS, &op)?;
    if let Some(previous) = previous {
        if !matches!(request, Request::Retry { .. }) && previous.request_digest != request_digest {
            return Err(conflict("该操作标识已用于不同的输入"));
        }
        return encode(resume(store, &mut binding, previous, cancel)?);
    }
    if matches!(request, Request::Retry { .. }) {
        return Err(sources::missing("未找到该次工单操作的本机记录"));
    }
    if binding.next_in_flight.is_some()
        || binding.in_flight.is_some() && !matches!(request, Request::Restore { .. })
    {
        return Err(conflict("本轮已有待核对操作，请先恢复上次提交"));
    }
    let repo = binding.repository.clone();
    let connection = Connection::open(&repo, cancel)?;
    connection.require_write(cancel)?;
    let issue = check_bound(&connection, &binding, cancel)?;
    let journal = journal::read(&connection, &issue, cancel)?;
    save_observation(store, &mut binding, &issue, &journal, cancel)?;
    let current = journal
        .current()
        .ok_or_else(|| conflict("工单绑定尚待核对"))?;
    let version = match &request {
        Request::Verify { version, .. }
        | Request::SetTarget { version, .. }
        | Request::UpdatePlan { version, .. }
        | Request::Cancel { version, .. }
        | Request::Confirm { version, .. }
        | Request::Restore { version, .. } => version,
        _ => unreachable!("retry and binding handled above"),
    };
    if journal.version().map(|id| id.to_string()).as_ref() != Some(version) {
        return Err(changed("轮次已有更新的决定，请核对新结果后重新提交"));
    }
    if matches!(
        request,
        Request::Cancel { .. }
            | Request::Confirm { .. }
            | Request::SetTarget { .. }
            | Request::UpdatePlan { .. }
    ) && current_binding(&mut *jobs::lock_store(store)?, spec, None)?
        .is_none_or(|active| active.local_round != binding.local_round)
    {
        return Err(changed("本机当前轮次已变化，请刷新后重新发起操作"));
    }
    let outcome = &current.proposal.outcome;
    let mut scope = binding.scope.clone();
    let (decision, reason, next) = match request {
        Request::SetTarget { target, .. } => {
            if matches!(outcome.state, State::Done | State::Canceled)
                || scope.target != super::progress::DeliveryTargetKind::Pending
                || target.kind == super::progress::DeliveryTargetKind::Pending
            {
                return Err(conflict("只能为完成终点待明确的开放轮次补充实际终点"));
            }
            scope = revise_plan(store, &binding, Some(target), None, cancel)?;
            (Decision::Target, None, outcome.clone())
        }
        Request::UpdatePlan { steps, .. } => {
            if matches!(outcome.state, State::Done | State::Canceled) || steps.is_empty() {
                return Err(conflict("只能更新开放轮次的有效执行步骤"));
            }
            scope = revise_plan(store, &binding, None, Some(steps), cancel)?;
            let mut next = outcome.clone();
            let plan = scope.plan.as_ref().expect("revised plan");
            next.steps
                .retain(|fact| plan.steps.iter().any(|step| step.id == fact.id));
            for step in &plan.steps {
                if !next.steps.iter().any(|fact| fact.id == step.id) {
                    next.steps.push(StepFact {
                        id: step.id.clone(),
                        progress: Progress::Todo,
                        validity: Validity::Unverified,
                        evidence: Vec::new(),
                        blocker: String::new(),
                        next_action: String::new(),
                        prerequisites_pending: false,
                    });
                }
            }
            (Decision::Plan, None, next)
        }
        Request::Verify { .. } => {
            let next = match verification(store, &binding, outcome, cancel) {
                Ok(next) => {
                    binding.evidence_problem = None;
                    next
                }
                Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
                Err(error) => {
                    binding.evidence_problem = Some(error.message.clone());
                    binding.summary.pending = true;
                    binding.save(&mut *jobs::lock_store(store)?)?;
                    return Err(error);
                }
            };
            let decision = if outcome.state == State::Done && next.state != State::Done {
                Decision::Correct
            } else {
                Decision::Verify
            };
            (decision, None, next)
        }
        Request::Cancel { reason, .. } => {
            if matches!(outcome.state, State::Done | State::Canceled) {
                return Err(conflict("本轮已结束，请查阅原工单及已核对结果"));
            }
            let mut next = outcome.clone();
            next.state = State::Canceled;
            (Decision::Cancel, Some(explicit_reason(&reason)?), next)
        }
        Request::Confirm { input, reason, .. } => {
            let next = decided_outcome(store, &binding, outcome, &input, cancel)?;
            let decision = if input.decision == ConfirmationDecision::Confirm {
                Decision::Accept
            } else {
                Decision::Reject
            };
            (decision, Some(explicit_reason(&reason)?), next)
        }
        Request::Restore {
            issue_version,
            reason,
            ..
        } => {
            if issue_version != issue.version || native_difference(&issue, &journal).is_none() {
                return Err(changed("平台差异已变化，请先刷新并核对当前工单"));
            }
            (
                Decision::Restore,
                Some(explicit_reason(&reason)?),
                outcome.clone(),
            )
        }
        _ => unreachable!("retry and binding handled above"),
    };
    if binding.problem.is_some() && decision != Decision::Restore {
        return Err(conflict("轮次存在待核对的工单操作或外部变化，请先核对"));
    }
    let no_change = &next == outcome && decision == Decision::Verify;
    let proposal = Proposal {
        operation: op,
        parent: journal.version(),
        issue: issue.key.clone(),
        author: connection.actor.id,
        before: issue.state.clone(),
        before_labels: binding.scope.observed_labels(&issue),
        reviewed_material: (decision == Decision::Restore).then(|| issue.material_version.clone()),
        scope,
        outcome: next,
        decision,
        reason,
        successor: current.proposal.successor.clone(),
        replaces: journal.pending.as_ref().map(|event| event.id),
    };
    let operation = OperationInput {
        request_digest,
        proposal,
        no_change,
    };
    if no_change {
        jobs::lock_store(store)?.put_record(
            OPERATIONS,
            &operation.proposal.operation,
            &operation,
        )?;
    }
    encode(dispatch(
        store,
        &mut binding,
        &connection,
        &issue,
        journal,
        operation,
        cancel,
    )?)
}

pub(super) fn apply_projection(snapshot: &mut Snapshot, raw: &ExtensionRecords) -> Result<()> {
    let Some(records) = raw.get(BINDINGS) else {
        return Ok(());
    };
    for (_, payload) in records {
        let binding: Binding =
            serde_json::from_str(payload).map_err(|_| sources::invalid("工单绑定缓存格式无效"))?;
        let Some(progress) = snapshot.progress.get_mut(&binding.spec_id) else {
            continue;
        };
        if progress.round_id.as_deref() != Some(binding.local_round.as_str()) {
            continue;
        }
        progress.remote_issue = Some(binding.summary);
        if let Some(outcome) = binding.outcome {
            progress.status = outcome.state.local();
            progress.primary_stage = outcome.primary_stage;
            progress.completion = (binding.scope.target
                != super::progress::DeliveryTargetKind::Pending)
                .then_some(outcome.completion);
            progress.last_verified_at = outcome.verified_at;
        }
        if let Some(spec) = snapshot
            .specs
            .iter_mut()
            .find(|spec| spec.record.id == binding.spec_id)
        {
            spec.progress = Some(progress.clone());
        }
    }
    Ok(())
}
