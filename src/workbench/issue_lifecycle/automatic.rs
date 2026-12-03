use super::*;
use crate::workbench::{
    agent_protocol::pi::workspace::Projects,
    merge_requests::repositories::read_tracker,
    model::SpecRecord,
    progress::{self, LifecycleGoalInput},
};

const ATTEMPTS: &str = "issueLifecycleStart";
const STARTED: &str = "issueLifecycleStartReceipt";

#[derive(Serialize, Deserialize)]
struct StartReceipt {
    round: String,
    goal: Option<LifecycleGoalInput>,
    #[serde(default)]
    superseded: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    issue_repository: u64,
    actor: u64,
    label: String,
    owner: String,
    request_id: String,
    goal: LifecycleGoalInput,
    submitted: bool,
}

struct Context {
    spec: SpecRecord,
    repository: Repository,
    source_repo: String,
    path: String,
    previous_paths: Vec<String>,
}

impl Context {
    fn label(&self) -> Result<String> {
        let original = self.previous_paths.last().unwrap_or(&self.path);
        let key = hash(&(&self.source_repo, original))?;
        Ok(format!("yss-spec-{}", &key[..32]))
    }

    fn source_reference(&self) -> String {
        format!("Spec: {}/{}", self.source_repo, self.path)
    }

    fn same_spec(&self, scope: &Scope) -> bool {
        scope.source.repository == self.source_repo
            && (scope.source.path == self.path || self.previous_paths.contains(&scope.source.path))
    }
}

fn context(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    cancel: &Cancellation,
) -> Result<Option<Context>> {
    let (spec, project) = {
        let store = jobs::lock_store(store)?;
        let record = sources::spec(store.state(), spec)?.clone();
        let project = sources::project(store.state(), &record.project_id)?.clone();
        (record, project)
    };
    let Some(repository) = read_tracker(&project).map_err(sources::invalid)? else {
        return Ok(None);
    };
    let root = Path::new(&project.root_path);
    let (source_repo, path) = stable_location(root, &spec.source_path, cancel)?;
    let previous_paths = previous_paths(root, &path, cancel)?;
    Ok(Some(Context {
        spec,
        repository,
        source_repo,
        path,
        previous_paths,
    }))
}

pub(super) fn previous_paths(
    root: &Path,
    current: &str,
    cancel: &Cancellation,
) -> Result<Vec<String>> {
    let repo_root = checkout::git_text(root, &["rev-parse", "--show-toplevel"], cancel)?;
    let changes = checkout::git_text(
        Path::new(&repo_root),
        &[
            "log",
            "--follow",
            "--name-status",
            "--format=",
            "-z",
            "-n",
            "128",
            "--",
            current,
        ],
        cancel,
    );
    cancel.check()?;
    let Ok(changes) = changes else {
        return Ok(Vec::new());
    };
    let mut entries = changes.split('\0').filter(|token| !token.is_empty());
    let mut previous = current;
    let mut names = Vec::new();
    while let Some(status) = entries.next() {
        let Some(path) = entries.next() else { break };
        if status.trim().starts_with('R')
            && let Some(destination) = entries.next()
            && destination == previous
            && RelPath::new(path).is_ok()
        {
            names.push(path.to_owned());
            previous = path;
        }
    }
    Ok(names)
}

fn checked_index(
    connection: &Connection,
    label: &str,
    cancel: &Cancellation,
) -> Result<Option<IssueKey>> {
    let matches = connection.issue_index(Some(label), |_| false, cancel)?;
    match matches.as_slice() {
        [] => Ok(None),
        [issue] => Ok(Some(issue.clone())),
        _ => Err(conflict("找到多个共享轮次入口，请在工单中核对原绑定")),
    }
}

fn follow(
    context: &Context,
    connection: &Connection,
    mut key: IssueKey,
    cancel: &Cancellation,
) -> Result<(Issue, Journal)> {
    let mut visited = Vec::new();
    loop {
        if visited.contains(&key) || visited.len() >= 64 {
            return Err(conflict("工单轮次历史有循环或超过可核对范围"));
        }
        visited.push(key.clone());
        let issue = connection.issue(key.number, cancel)?;
        if issue.key != key {
            return Err(changed("工单身份发生变化，请核对原工单"));
        }
        let journal = journal::read(connection, &issue, cancel)?;
        let current = journal.current().or(journal.pending.as_ref());
        if current.is_some_and(|event| !context.same_spec(&event.proposal.scope)) {
            return Err(conflict("工单标记对应其他 Spec，请核对归属"));
        }
        let Some(next) = journal
            .current()
            .and_then(|event| event.proposal.successor.clone())
        else {
            return Ok((issue, journal));
        };
        if next.repository_id != key.repository_id
            || next.origin != key.origin
            || next.platform != key.platform
        {
            return Err(conflict("后继工单位于不同项目，请从其原链接接续"));
        }
        key = next;
    }
}

fn new_binding(context: &Context, scope: &Scope, issue: &Issue, local_round: String) -> Binding {
    Binding {
        spec_id: context.spec.id.clone(),
        local_round,
        repository: context.repository.clone(),
        scope: scope.clone(),
        summary: Summary {
            issue: issue.key.clone(),
            round: scope.round.clone(),
            url: issue.url.clone(),
            state: None,
            read_at: None,
            version: None,
            pending: false,
        },
        observed: None,
        head: None,
        outcome: None,
        legacy: None,
        in_flight: None,
        disputed: None,
        next_in_flight: None,
        evidence_problem: None,
        problem: None,
    }
}

// Opening a Spec may discover the shared round. It must not register a goal or bind an Issue.
pub(super) fn observe(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    cancel: &Cancellation,
) -> Result<Option<View>> {
    let Some(context) = context(store, spec, cancel)? else {
        return Ok(None);
    };
    let connection = Connection::open(&context.repository, cancel)?;
    let Some(key) = checked_index(&connection, &context.label()?, cancel)? else {
        return Ok(None);
    };
    observe_from(&context, &connection, key, cancel).map(Some)
}

pub(super) fn observe_successor(
    store: &Arc<Mutex<Store>>,
    binding: &Binding,
    key: IssueKey,
    cancel: &Cancellation,
) -> Result<Option<View>> {
    let Some(mut context) = context(store, &binding.spec_id, cancel)? else {
        return Ok(None);
    };
    context.repository = binding.repository.clone();
    let connection = Connection::open(&context.repository, cancel)?;
    if key.repository_id != connection.project_id
        || key.origin != binding.repository.origin
        || key.platform != binding.repository.platform
    {
        return Ok(None);
    }
    observe_from(&context, &connection, key, cancel).map(Some)
}

fn observe_from(
    context: &Context,
    connection: &Connection,
    key: IssueKey,
    cancel: &Cancellation,
) -> Result<View> {
    let (issue, journal) = follow(context, connection, key, cancel)?;
    let Some(event) = journal.current().or(journal.pending.as_ref()) else {
        let mut pending = view(&[], None, None);
        pending.problem = Some("已定位工单，本轮共享结果尚待回读".into());
        return Ok(pending);
    };
    let mut binding = new_binding(context, &event.proposal.scope, &issue, String::new());
    binding.apply(&issue, &journal)?;
    Ok(view(
        std::slice::from_ref(&binding),
        Some(&binding),
        Some((&issue, &journal, connection.writable)),
    ))
}

fn material_snapshot(
    store: &mut Store,
    context: &Context,
    cancel: &Cancellation,
) -> Result<Snapshot> {
    if sources::spec(store.state(), &context.spec.id)? != &context.spec {
        return Err(changed("Spec 登记发生变化，请重新核对启动范围"));
    }
    service::snapshot_for_spec(store, &context.spec.id, cancel)
}

fn attach(
    store: &Arc<Mutex<Store>>,
    context: &Context,
    connection: &Connection,
    issue: &Issue,
    journal: &Journal,
    cancel: &Cancellation,
) -> Result<View> {
    let Some(event) = journal.current() else {
        return Err(conflict("主工单的绑定尚待回读，请核对原操作"));
    };
    let scope = &event.proposal.scope;
    let plan = scope
        .plan
        .as_ref()
        .ok_or_else(|| conflict("该轮仍使用原目标记录，请从工单核对并关联原轮"))?;
    let mut store = jobs::lock_store(store)?;
    let snapshot = material_snapshot(&mut store, context, cancel)?;
    let goal = plan.goal(scope, &snapshot, &context.spec, cancel)?;
    progress::validate_goal_input(&snapshot, &goal)?;
    let actual_file = sources::read_source(store.state(), &context.spec.id)?;
    if scope.source.file_digest.as_deref() != Some(&actual_file.digest) {
        return Err(changed("当前 Spec 内容与共享轮次的采用版本不一致"));
    }
    let goal = plan::use_goal(&mut store, &snapshot, goal, false)?;
    let records = progress::load(&mut store)?;
    let mut binding = new_binding(
        context,
        scope,
        issue,
        progress::goal_round_id(&records, &goal),
    );
    adopted::remember(&mut store, &context.spec.id, scope)?;
    binding.apply(issue, journal)?;
    binding.save(&mut store)?;
    let rounds = bindings(&mut store, &context.spec.id)?;
    Ok(view(
        &rounds,
        Some(&binding),
        Some((issue, journal, connection.writable)),
    ))
}

pub(super) fn start(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    goal: Option<LifecycleGoalInput>,
    request_id: &str,
    cancel: &Cancellation,
) -> Result<View> {
    let _operation = start_operation(store, spec)?;
    let id = operation_id(spec, "automatic-start", request_id)?;
    let previous = jobs::lock_store(store)?.record::<StartReceipt>(STARTED, &id)?;
    if let Some(receipt) = previous {
        if receipt.superseded {
            return Err(changed("原启动输入未生效，已预留工单已采用新的授权计划"));
        }
        if goal.is_some() && receipt.goal != goal {
            return Err(conflict("该启动标识已用于不同的执行计划"));
        }
        return status(store, spec, Some(&receipt.round), cancel);
    }
    let result = start_round(store, spec, goal.clone(), request_id, cancel)?;
    if result.bound
        && let Some(summary) = &result.summary
    {
        let mut store = jobs::lock_store(store)?;
        let attempt = store.record::<Attempt>(ATTEMPTS, spec)?;
        let input = goal.or_else(|| {
            attempt
                .as_ref()
                .filter(|a| a.request_id == request_id)
                .map(|a| a.goal.clone())
        });
        store.put_record(
            STARTED,
            &id,
            &StartReceipt {
                round: summary.round.clone(),
                goal: input.clone(),
                superseded: false,
            },
        )?;
        if let Some(attempt) = attempt {
            let attempt_id = operation_id(spec, "automatic-start", &attempt.request_id)?;
            if attempt_id != id
                && store
                    .record::<StartReceipt>(STARTED, &attempt_id)?
                    .is_none()
            {
                store.put_record(
                    STARTED,
                    &attempt_id,
                    &StartReceipt {
                        round: summary.round.clone(),
                        superseded: input
                            .as_ref()
                            .is_some_and(|accepted| accepted != &attempt.goal),
                        goal: Some(attempt.goal),
                    },
                )?;
            }
        }
    }
    Ok(result)
}

fn start_round(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    goal: Option<LifecycleGoalInput>,
    request_id: &str,
    cancel: &Cancellation,
) -> Result<View> {
    let context = context(store, spec, cancel)?
        .ok_or_else(|| sources::invalid("请先为当前 Spec 工程指定远程 tracker"))?;
    let connection = Connection::open(&context.repository, cancel)?;
    connection.require_write(cancel)?;
    let previous = jobs::lock_store(store)?.record::<Attempt>(ATTEMPTS, spec)?;
    if let Some(attempt) = &previous
        && attempt.request_id == request_id
        && goal.as_ref().is_some_and(|input| input != &attempt.goal)
    {
        return Err(conflict("该启动标识已用于不同的执行计划"));
    }
    let goal = goal.or_else(|| {
        previous
            .as_ref()
            .filter(|a| a.request_id == request_id)
            .map(|a| a.goal.clone())
    });
    let mut label = context.label()?;
    let mut existing = current_binding(&mut *jobs::lock_store(store)?, spec, None)?;
    if existing.is_none()
        && let Some(key) = checked_index(&connection, &label, cancel)?
    {
        let (issue, journal) = follow(&context, &connection, key, cancel)?;
        if let Some(event) = journal.current() {
            let adopted = attach(store, &context, &connection, &issue, &journal, cancel)?;
            if goal.is_none()
                || !matches!(event.proposal.outcome.state, State::Done | State::Canceled)
            {
                return Ok(adopted);
            }
            existing = current_binding(&mut *jobs::lock_store(store)?, spec, None)?;
        } else if journal.pending.is_some() && previous.is_none() {
            return Err(conflict("主工单的绑定尚待回读，请核对原操作"));
        }
    }

    let mut predecessor = None;
    if let Some(mut binding) = existing {
        if let Some(pending) = &binding.in_flight {
            let saved = jobs::lock_store(store)?
                .record::<OperationInput>(OPERATIONS, pending)?
                .ok_or_else(|| sources::missing("找不到本轮待核对的工单操作"))?;
            if saved.proposal.decision != Decision::Bind
                || saved.proposal.operation != operation_id(spec, &label, request_id)?
            {
                return Err(conflict("本轮已有待核对的操作，请核对上次提交")
                    .context("issueLifecyclePending", true));
            }
            return resume(store, &mut binding, saved, cancel);
        }
        if let Some(pending) = &binding.next_in_flight
            && pending == &operation_id(spec, "successor", request_id)?
        {
            return successor::resume(store, spec, pending, cancel);
        }
        let key = binding.summary.issue.clone();
        if key.repository_id != connection.project_id
            || key.origin != context.repository.origin
            || key.platform != context.repository.platform
        {
            if goal.is_none() {
                return status(store, spec, None, cancel);
            }
            return Err(conflict("当前主工单位于不同 tracker，请核对原绑定"));
        }
        let issue = check_bound(&connection, &binding, cancel)?;
        let journal = journal::read(&connection, &issue, cancel)?;
        let event = journal
            .current()
            .ok_or_else(|| conflict("已绑定工单尚待核对"))?;
        if problem(&issue, &journal).is_some() {
            return Err(conflict("当前工单有待核对的操作或平台差异"));
        }
        if let Some(next) = event.proposal.successor.clone() {
            save_observation(store, &mut binding, &issue, &journal, cancel)?;
            let issue = connection.issue(next.number, cancel)?;
            if issue.key != next {
                return Err(changed("已选后继工单身份发生变化"));
            }
            let journal = journal::read(&connection, &issue, cancel)?;
            if journal.current().is_some() {
                return successor::adopt(
                    store,
                    &mut binding,
                    &connection,
                    &issue,
                    &journal,
                    cancel,
                );
            }
            if journal.pending.is_none()
                && let Some(goal) = goal
                && goal.spec_id == spec
                && !goal.steps.is_empty()
            {
                return successor::open_automatic(
                    store,
                    spec,
                    context.repository.clone(),
                    &next,
                    request_id,
                    goal,
                    cancel,
                );
            }
            return Err(conflict("已定位后继工单，请核对尚未完成的绑定及采用计划")
                .context("issueLifecyclePending", true));
        }
        if binding.next_in_flight.is_some() {
            return Err(
                conflict("新轮创建尚待核对，请恢复上次提交").context("issueLifecyclePending", true)
            );
        }
        if goal.is_none() || !matches!(event.proposal.outcome.state, State::Done | State::Canceled)
        {
            return status(store, spec, None, cancel);
        }
        let previous_key = hash(&(&key, &event.proposal.scope.round))?;
        label = format!("yss-round-{}", &previous_key[..32]);
        predecessor = Some(issue.url);
    }

    let labelled = checked_index(&connection, &label, cancel)?;
    let goal = goal.ok_or_else(|| sources::invalid("首次启动需要采用范围和执行步骤"))?;
    if goal.spec_id != spec || goal.steps.is_empty() {
        return Err(sources::invalid(
            "共享计划须属于当前 Spec，并包含可执行步骤",
        ));
    }
    let op = operation_id(spec, &label, request_id)?;
    let owner = format!("YSS {}", hash(&(connection.actor.id, &op))?);
    let mut attempt = previous
        .filter(|a| a.request_id == request_id)
        .unwrap_or(Attempt {
            issue_repository: connection.project_id,
            actor: connection.actor.id,
            label: label.clone(),
            owner: owner.clone(),
            request_id: request_id.into(),
            goal: goal.clone(),
            submitted: false,
        });
    if attempt.issue_repository != connection.project_id
        || attempt.actor != connection.actor.id
        || attempt.label != label
        || attempt.owner != owner
    {
        return Err(changed("工单来源或身份已变化，请核对原操作"));
    }

    {
        let mut store = jobs::lock_store(store)?;
        let snapshot = material_snapshot(&mut store, &context, cancel)?;
        progress::validate_goal_input(&snapshot, &goal)?;
        let definition = plan::Plan::share(&snapshot, &goal, cancel)?;
        if serde_json::to_vec(&definition)
            .map_err(|_| conflict("无法编码共享计划"))?
            .len()
            > 6200
        {
            return Err(sources::invalid("共享步骤超过工单单次记录范围，请精简说明"));
        }
        let records = progress::load(&mut store)?;
        if predecessor.is_none()
            && progress::goal(&records, spec).is_some_and(|existing| {
                let mut proposed = goal.clone();
                proposed.steps.clone_from(&existing.goal.steps);
                existing.goal != proposed
            })
        {
            return Err(conflict("本机已有不同目标，须沿用原在办范围后再启动共享"));
        }
    }
    let key = if let Some(key) = labelled {
        if connection.claim_owner(&label, cancel)?.as_deref() != Some(&owner) {
            return Err(conflict("另一客户端正在建立绑定，请刷新以核对共享结果")
                .context("issueLifecyclePending", true));
        }
        let actual = connection.issue(key.number, cancel)?;
        if actual.key != key || !actual.labels.contains(&label) || !actual.state.open {
            return Err(changed("待绑定主工单已发生变化"));
        }
        key
    } else {
        if attempt.submitted {
            return Err(conflict("建票结果尚未知，请从原操作再次核对"));
        }
        let reference = context.source_reference();
        let previous_ref = predecessor.as_ref().map(|url| format!("Previous: {url}"));
        let related = connection.issue_index(
            None,
            |body| {
                body.lines().any(|line| line.trim() == reference)
                    && previous_ref
                        .as_ref()
                        .is_none_or(|previous| body.lines().any(|line| line.trim() == previous))
            },
            cancel,
        )?;
        let candidate = match related.as_slice() {
            [] => None,
            [key] => Some(key.clone()),
            _ => return Err(conflict("找到多个匹配工单，请核对本轮主工单")),
        };
        jobs::lock_store(store)?.put_record(ATTEMPTS, spec, &attempt)?;
        if !connection.reserve_spec(&label, &owner, cancel)? {
            return Err(conflict("其他客户端已启动该 Spec，请核对共享工单回执")
                .context("issueLifecyclePending", true));
        }
        if let Some(key) = checked_index(&connection, &label, cancel)? {
            key
        } else if let Some(key) = candidate {
            let issue = connection.issue(key.number, cancel)?;
            if issue.key != key || !issue.state.open {
                return Err(changed("候选工单已变化，请重新核对"));
            }
            let journal = journal::read(&connection, &issue, cancel)?;
            if journal
                .current()
                .or(journal.pending.as_ref())
                .is_some_and(|event| !context.same_spec(&event.proposal.scope))
            {
                return Err(conflict("候选工单已经用于其他 Spec"));
            }
            connection.set_labels(&issue, &[], std::slice::from_ref(&label), cancel)?;
            key
        } else {
            attempt.submitted = true;
            jobs::lock_store(store)?.put_record(ATTEMPTS, spec, &attempt)?;
            let body = previous_ref.map_or(reference.clone(), |previous| {
                format!("{reference}\n{previous}")
            });
            match connection.create_issue_with_label(
                &context.spec.title,
                &body,
                Some(&label),
                cancel,
            ) {
                Ok(key) => key,
                Err(error) if error.context.contains_key("issueCreateRejected") => {
                    attempt.submitted = false;
                    jobs::lock_store(store)?.put_record(ATTEMPTS, spec, &attempt)?;
                    return Err(error);
                }
                Err(error) => match checked_index(&connection, &label, cancel)? {
                    Some(key) => key,
                    None => return Err(error.context("issueLifecyclePending", true)),
                },
            }
        }
    };

    if predecessor.is_some() {
        return successor::open_automatic(
            store,
            spec,
            context.repository.clone(),
            &key,
            request_id,
            goal,
            cancel,
        );
    }
    let (issue, journal) = follow(&context, &connection, key, cancel)?;
    if journal.current().is_some() {
        return attach(store, &context, &connection, &issue, &journal, cancel);
    }
    if journal.pending.is_some() || !issue.labels.contains(&label) {
        return Err(conflict("主工单的生命周期标记或绑定尚待回读"));
    }
    let (scope, local_round, outcome) = {
        let mut store = jobs::lock_store(store)?;
        let snapshot = material_snapshot(&mut store, &context, cancel)?;
        plan::use_goal(&mut store, &snapshot, goal, true)?;
        let snapshot = material_snapshot(&mut store, &context, cancel)?;
        let summary = snapshot
            .progress
            .get(spec)
            .ok_or_else(|| sources::missing("找不到执行目标"))?;
        let scope = scope_of(&snapshot, spec, summary, cancel)?;
        let local_round = summary
            .round_id
            .clone()
            .ok_or_else(|| conflict("找不到轮次身份"))?;
        let outcome = project_outcome(summary, &scope, &context.repository);
        (scope, local_round, outcome)
    };
    let review = BindingReview {
        actor: connection.actor.id,
        local_round,
        repository: context.repository,
        preview: Preview {
            issue,
            scope,
            outcome,
            token: String::new(),
            can_write: true,
            already_bound: false,
        },
    };
    complete_binding(store, spec, review, request_id, op, cancel)
}

pub(super) fn pending_request(store: &Arc<Mutex<Store>>, spec: &str) -> Result<Option<String>> {
    let mut store = jobs::lock_store(store)?;
    let Some(attempt) = store.record::<Attempt>(ATTEMPTS, spec)? else {
        return Ok(None);
    };
    let id = operation_id(spec, "automatic-start", &attempt.request_id)?;
    Ok(store
        .record::<StartReceipt>(STARTED, &id)?
        .is_none()
        .then_some(attempt.request_id))
}

const AGENT_GRANTS: &str = "issueLifecycleAgentGrant";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentGrant {
    run_id: String,
    spec: String,
    digest: String,
    projects: Vec<String>,
    #[serde(default)]
    round: Option<String>,
}

pub(in crate::workbench) fn authorize_agent(
    store: &mut Store,
    job: &str,
    run_id: &str,
    spec: &str,
    projects: &[String],
    cancel: &Cancellation,
) -> Result<()> {
    let snapshot = service::snapshot_for_spec(store, spec, cancel)?;
    let digest = snapshot
        .specs
        .first()
        .and_then(|entry| entry.content.artifact_digest.clone())
        .ok_or_else(|| sources::invalid("授权共享之前需要可读取的 Spec 版本"))?;
    store.put_record(
        AGENT_GRANTS,
        job,
        &AgentGrant {
            run_id: run_id.into(),
            spec: spec.into(),
            digest,
            projects: projects.to_vec(),
            round: None,
        },
    )
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum AgentAction {
    Read,
    ObserveInputs {
        project_id: String,
        paths: Vec<String>,
    },
    Start {
        goal: Option<LifecycleGoalInput>,
    },
    UpdatePlan {
        version: String,
        steps: Vec<progress::ExecutionStep>,
    },
    SetTarget {
        version: String,
        target: progress::DeliveryTarget,
    },
    Report {
        input: progress::ProgressReportInput,
    },
    Verify {
        version: String,
    },
}

pub(in crate::workbench) fn agent_call(
    job: &super::super::jobs::JobContext,
    projects: &Projects,
    call: &str,
    payload: Value,
) -> Result<String> {
    let decoded = match payload {
        Value::String(text) => serde_json::from_str(&text),
        value => serde_json::from_value(value),
    };
    let request: AgentAction = decoded.map_err(|_| {
        sources::invalid(
            "请按共享生命周期工具请求格式提交。report 的顶层仅含 kind 和 input，终点类型使用 target.kind",
        )
    })?;
    let (mut grant, run_id) = {
        let mut store = jobs::lock_store(&job.store)?;
        let grant = store
            .record::<AgentGrant>(AGENT_GRANTS, &job.id)?
            .ok_or_else(|| sources::invalid("本轮没有授权写入共享工单"))?;
        let admitted = store
            .record::<super::super::jobs::JobRecord>("job", &job.id)?
            .is_some_and(|record| {
                record.kind == "agent"
                    && record.status == "running"
                    && record
                        .agent_spec_id
                        .as_ref()
                        .is_none_or(|spec| spec == &grant.spec)
                    && record
                        .agent_run_id
                        .as_ref()
                        .is_none_or(|id| id == &grant.run_id)
            });
        let run = store
            .record::<super::super::agent::AgentRun>("agentRun", &grant.run_id)?
            .filter(|run| admitted && run.job_id == job.id && run.spec_id == grant.spec)
            .ok_or_else(|| sources::invalid("共享推进只能由当前已获授权的作业执行"))?;
        (grant, run.id)
    };
    let spec = grant.spec.clone();
    let spec = spec.as_str();
    let cancel = &job.cancel;
    let request_id = hash(&(&job.id, call))?;
    let authorized_project = |id: &str| grant.projects.iter().any(|project| project == id);
    let round = grant.round.clone();
    let adopted_round = || {
        round
            .clone()
            .ok_or_else(|| sources::invalid("请先接手实际共享轮次"))
    };
    let value = match request {
        AgentAction::Read => {
            let round = status(&job.store, spec, None, cancel)?;
            let records = progress::load(&mut *jobs::lock_store(&job.store)?)?;
            serde_json::json!({
                "specId": spec, "specDigest": grant.digest, "authorizedProjectIds": grant.projects,
                "localGoal": progress::goal(&records, spec),
                "lifecycle": round,
            })
        }
        AgentAction::ObserveInputs { project_id, paths } => {
            if !authorized_project(&project_id) {
                return Err(sources::invalid("凭证输入超出本轮授权的工程"));
            }
            let project = {
                let store = jobs::lock_store(&job.store)?;
                sources::project(store.state(), &project_id)?.clone()
            };
            let root = projects.project_root(&project_id)?;
            if !project.active || Path::new(&project.root_path) != root.path {
                return Err(changed("本轮采集凭证的工程绑定已变化，请重新核对授权"));
            }
            projects.check_baselines(cancel)?;
            let observation = progress::observe_project_inputs(
                &project,
                root,
                &paths,
                cancel,
                Some(&|path| projects.includes(&project_id, path)),
            )?;
            encode(observation)?
        }
        AgentAction::Start { goal } => {
            if goal.as_ref().is_some_and(|goal| {
                goal.spec_id != spec
                    || goal.spec_digest != grant.digest
                    || goal
                        .participants
                        .iter()
                        .any(|p| !authorized_project(&p.project_id))
                    || goal.steps.iter().any(|step| {
                        step.project_id
                            .as_deref()
                            .is_some_and(|id| !authorized_project(id))
                    })
            }) {
                return Err(sources::invalid("执行计划的 Spec 版本或工程超出本轮授权"));
            }
            if let Some(round) = round {
                if goal.is_some() {
                    return Err(conflict("本次执行已接手共享轮次，可调整同轮步骤或补录终点"));
                }
                let mut value = encode(status(&job.store, spec, Some(&round), cancel)?)?;
                let run = jobs::lock_store(&job.store)?
                    .record::<super::super::agent::AgentRun>("agentRun", &run_id)?
                    .ok_or_else(|| sources::missing("本轮 Agent 作业已不存在"))?;
                value["goalVersion"] = serde_json::json!(run.goal_version);
                value["specDigest"] = serde_json::json!(run.spec_digest);
                return serde_json::to_string(&value)
                    .map_err(|_| conflict("无法编码共享生命周期结果"));
            }
            let result = start(&job.store, spec, goal, &request_id, cancel)?;
            if let Some(summary) = result.summary.as_ref().filter(|_| result.bound) {
                let mut store = jobs::lock_store(&job.store)?;
                let records = progress::load(&mut store)?;
                let adopted = progress::goal(&records, spec)
                    .ok_or_else(|| sources::missing("工单已读回，本机采用目标仍待核对"))?;
                if adopted.goal.spec_digest != grant.digest
                    || adopted
                        .goal
                        .participants
                        .iter()
                        .any(|p| !authorized_project(&p.project_id))
                {
                    return Err(conflict("主工单采用的版本或参与工程超出本轮授权"));
                }
                let mut run = store
                    .record::<super::super::agent::AgentRun>("agentRun", &run_id)?
                    .ok_or_else(|| sources::missing("本轮 Agent 作业已不存在"))?;
                if run.job_id != job.id {
                    return Err(changed("本轮作业已更换，请重新核对授权"));
                }
                run.goal_version = Some(adopted.goal_version.clone());
                run.spec_digest = Some(grant.digest.clone());
                store.put_record("agentRun", &run_id, &run)?;
                grant.round = Some(summary.round.clone());
                store.put_record(AGENT_GRANTS, &job.id, &grant)?;
                let mut value = encode(result)?;
                value["goalVersion"] = Value::String(adopted.goal_version.clone());
                value["specDigest"] = Value::String(grant.digest.clone());
                value
            } else {
                encode(result)?
            }
        }
        AgentAction::UpdatePlan { version, steps } => {
            if steps.iter().any(|step| {
                step.project_id
                    .as_deref()
                    .is_some_and(|id| !authorized_project(id))
            }) {
                return Err(sources::invalid("执行步骤涉及未授权工程"));
            }
            let round = Some(adopted_round()?);
            execute(
                &job.store,
                spec,
                Request::UpdatePlan {
                    version,
                    request_id,
                    steps,
                    round,
                },
                cancel,
            )?
        }
        AgentAction::SetTarget { version, target } => {
            let round = Some(adopted_round()?);
            execute(
                &job.store,
                spec,
                Request::SetTarget {
                    version,
                    request_id,
                    target,
                    round,
                },
                cancel,
            )?
        }
        AgentAction::Report { input } => {
            adopted_round()?;
            if input.spec_id != spec
                || input.spec_digest != grant.digest
                || input
                    .project_id
                    .as_deref()
                    .is_some_and(|id| !authorized_project(id))
                || input
                    .versions
                    .iter()
                    .any(|p| !authorized_project(&p.project_id))
                || input
                    .input_paths
                    .iter()
                    .any(|p| !authorized_project(&p.project_id))
            {
                return Err(sources::invalid("步骤报告超出本轮授权的规格或工程"));
            }
            let revision = {
                let mut store = jobs::lock_store(&job.store)?;
                let run = store
                    .record::<super::super::agent::AgentRun>("agentRun", &run_id)?
                    .ok_or_else(|| sources::missing("本轮 Agent 作业已不存在"))?;
                if run.goal_version.as_deref() != Some(input.goal_version.as_str())
                    || !uses_issue(&mut store, spec)?
                {
                    return Err(sources::invalid(
                        "请先接手实际共享轮次，再上报绑定目标的凭据",
                    ));
                }
                store.state().revision
            };
            encode(mutate_authorized(
                &job.store,
                MutationRequest {
                    expected_revision: revision,
                    expected_target: None,
                    request_id: Some(request_id),
                    action: Action::ReportProgress { input },
                },
                cancel,
            )?)?
        }
        AgentAction::Verify { version } => execute(
            &job.store,
            spec,
            Request::Verify {
                version,
                request_id,
                round: Some(adopted_round()?),
            },
            cancel,
        )?,
    };
    serde_json::to_string(&value).map_err(|_| conflict("无法编码共享生命周期结果"))
}
