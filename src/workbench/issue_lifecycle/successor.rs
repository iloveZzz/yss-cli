//! Select a successor on the previous Issue before opening a new remote round.
use super::*;
use crate::workbench::{
    progress::{LifecycleGoalInput, ReopenGoalInput},
    sqlite::{CommitEffects, RecordWrite},
};

const SUCCESSORS: &str = "issueLifecycleSuccessor";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    spec: String,
    fingerprint: String,
    previous_round: String,
    goal: LifecycleGoalInput,
    destination: Repository,
    issue: IssueKey,
    scope: Scope,
    reservation: Proposal,
    binding: Proposal,
}

struct Preparation {
    previous: Binding,
    before: Issue,
    prior: Journal,
    preview: Preview,
    repo: Repository,
    next_goal: LifecycleGoalInput,
    actors: (u64, u64),
}

pub(super) struct OpenInput<'a> {
    pub source: &'a str,
    pub number: u64,
    pub token: &'a str,
    pub request_id: &'a str,
    pub goal: Option<LifecycleGoalInput>,
}

fn new_goal(
    store: &mut Store,
    spec: &str,
    goal: Option<LifecycleGoalInput>,
    tracker: &Repository,
    cancel: &Cancellation,
) -> Result<(Scope, Outcome, String, LifecycleGoalInput, CommitEffects)> {
    let snapshot = service::snapshot_for_spec(store, spec, cancel)?;
    let current = snapshot
        .progress
        .get(spec)
        .and_then(|progress| progress.goal.as_ref())
        .ok_or_else(|| conflict("无法核对前一轮的本机目标"))?;
    let next_goal = goal.unwrap_or_else(|| current.goal.clone());
    let input = ReopenGoalInput {
        spec_id: spec.into(),
        goal_version: current.goal_version.clone(),
        goal: next_goal.clone(),
    };
    let mut records = snapshot.progress_records.clone();
    let effects = super::super::progress::prepare_new_round(
        &snapshot,
        &records,
        input,
        &sources::now(),
        true,
    )?;
    super::super::progress::include_pending(&mut records, &effects)?;
    let projected = super::super::progress::project(&snapshot, &records);
    let progress = projected
        .get(spec)
        .ok_or_else(|| sources::missing("Spec 不存在"))?;
    let scope = scope_of(&snapshot, spec, progress, cancel)?;
    let mut initial = project_outcome(progress, &scope, tracker);
    // A fresh round will acquire its own evidence. Computation timestamps
    // must not change the preview token on an otherwise identical request.
    initial.verified_at = None;
    let round = progress
        .round_id
        .clone()
        .ok_or_else(|| conflict("无法生成新轮次身份"))?;
    Ok((scope, initial, round, next_goal, effects))
}

fn prepare(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    repo: Repository,
    number: u64,
    goal: Option<LifecycleGoalInput>,
    cancel: &Cancellation,
) -> Result<Preparation> {
    let previous = current_binding(&mut *jobs::lock_store(store)?, spec, None)?
        .ok_or_else(|| conflict("请先核对当前已结束的远程轮次"))?;
    let old = Connection::open(&previous.repository, cancel)?;
    let before = check_bound(&old, &previous, cancel)?;
    let prior = journal::read(&old, &before, cancel)?;
    let end = prior
        .current()
        .ok_or_else(|| conflict("前一轮工单结果尚待核对"))?;
    if !matches!(end.proposal.outcome.state, State::Done | State::Canceled)
        || problem(&before, &prior).is_some()
    {
        return Err(conflict("前一轮仍在推进或有待核对操作"));
    }
    let next = Connection::open(&repo, cancel)?;
    let issue = next.issue(number, cancel)?;
    if issue.key == before.key {
        return Err(conflict("新轮次必须使用另一条工单"));
    }
    if let Some(chosen) = &end.proposal.successor
        && chosen != &issue.key
    {
        return Err(conflict(&format!(
            "前一轮已核对后继工单 #{}，请选择已登记的结果",
            chosen.number
        )));
    }
    let (mut scope, outcome, _, next_goal, _) =
        new_goal(&mut *jobs::lock_store(store)?, spec, goal, &repo, cancel)?;
    scope.previous = Some(before.key.clone());
    scope.round = hash(&(&previous.scope.round, &issue.key))?;
    let candidate = journal::read(&next, &issue, cancel)?;
    let already_bound = candidate.current().is_some();
    if candidate
        .current()
        .or(candidate.pending.as_ref())
        .is_some_and(|event| event.proposal.scope != scope)
        || (!already_bound && !issue.state.open)
    {
        return Err(conflict("所选工单不可用于本轮，请核对其原范围和状态"));
    }
    let token = hash(&(
        &issue.key,
        &issue.version,
        &scope,
        &next_goal,
        prior.version(),
        old.actor.id,
        next.actor.id,
    ))?;
    let actors = (old.actor.id, next.actor.id);
    let preview = Preview {
        issue,
        scope,
        outcome,
        token,
        can_write: old.writable && next.writable,
        already_bound,
    };
    Ok(Preparation {
        previous,
        before,
        prior,
        preview,
        repo,
        next_goal,
        actors,
    })
}

pub(super) fn preview(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    source: &str,
    number: u64,
    goal: Option<LifecycleGoalInput>,
    cancel: &Cancellation,
) -> Result<Preview> {
    let repo = repository(store, cache, spec, source, cancel)?;
    Ok(prepare(store, spec, repo, number, goal, cancel)?.preview)
}

pub(super) fn open(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    input: OpenInput<'_>,
    cancel: &Cancellation,
) -> Result<View> {
    let OpenInput {
        source,
        number,
        token,
        request_id,
        goal,
    } = input;
    let id = operation_id(spec, "successor", request_id)?;
    let fingerprint = hash(&(source, number, token, &goal))?;
    let previous = jobs::lock_store(store)?.record::<Pending>(SUCCESSORS, &id)?;
    if let Some(previous) = previous {
        if previous.fingerprint != fingerprint {
            return Err(conflict("该请求 ID 已用于不同的新轮次输入"));
        }
        return resume(store, spec, &id, cancel);
    }
    let repo = repository(store, cache, spec, source, cancel)?;
    let plan = prepare(store, spec, repo, number, goal, cancel)?;
    if plan.preview.token != token {
        return Err(changed("工单范围或前一轮结果已变化，请重新预览"));
    }
    commit(store, spec, id, fingerprint, plan, false, cancel)
}

pub(super) fn open_automatic(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    repository: Repository,
    key: &IssueKey,
    request_id: &str,
    goal: LifecycleGoalInput,
    cancel: &Cancellation,
) -> Result<View> {
    let id = operation_id(spec, "successor", request_id)?;
    let fingerprint = hash(&(key, &goal))?;
    let previous = jobs::lock_store(store)?.record::<Pending>(SUCCESSORS, &id)?;
    if let Some(previous) = previous {
        if previous.fingerprint != fingerprint {
            return Err(conflict("该请求 ID 已用于不同的新轮次输入"));
        }
        return resume(store, spec, &id, cancel);
    }
    let plan = prepare(store, spec, repository, key.number, Some(goal), cancel)?;
    if plan.preview.issue.key != *key {
        return Err(changed("已定位的后继工单身份发生变化"));
    }
    commit(store, spec, id, fingerprint, plan, true, cancel)
}

fn commit(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    id: String,
    fingerprint: String,
    mut plan: Preparation,
    use_reserved: bool,
    cancel: &Cancellation,
) -> Result<View> {
    // The preceding Issue chooses the successor identity. An unbound successor
    // can still receive an explicitly authorized plan after an interrupted start.
    let reusable_reservation = use_reserved
        && !plan.preview.already_bound
        && plan
            .prior
            .current()
            .and_then(|event| event.proposal.successor.as_ref())
            == Some(&plan.preview.issue.key);
    if plan.previous.next_in_flight.is_some() && !reusable_reservation {
        return Err(conflict("前一轮已有待核对的新轮请求，请先恢复上次提交"));
    }
    let old_repo = plan.previous.repository.clone();
    let before = Connection::open(&old_repo, cancel)?;
    let after = Connection::open(&plan.repo, cancel)?;
    if (before.actor.id, after.actor.id) != plan.actors
        || before.project_id != plan.before.key.repository_id
        || after.project_id != plan.preview.issue.key.repository_id
    {
        return Err(changed("平台项目或登录身份已变化，请重新预览"));
    }
    before.require_write(cancel)?;
    after.require_write(cancel)?;
    let event = plan
        .prior
        .current()
        .ok_or_else(|| conflict("前一轮尚未读回"))?;
    let reserve = Proposal {
        operation: hash(&(&id, "reserve"))?,
        parent: plan.prior.version(),
        issue: plan.before.key.clone(),
        author: before.actor.id,
        before_labels: plan.previous.scope.observed_labels(&plan.before),
        before: plan.before.state,
        reviewed_material: None,
        scope: plan.previous.scope.clone(),
        outcome: event.proposal.outcome.clone(),
        decision: Decision::Continue,
        reason: None,
        successor: Some(plan.preview.issue.key.clone()),
        replaces: None,
    };
    let bind = Proposal {
        operation: hash(&(&id, "bind"))?,
        parent: None,
        issue: plan.preview.issue.key.clone(),
        author: after.actor.id,
        before_labels: plan.preview.scope.observed_labels(&plan.preview.issue),
        before: plan.preview.issue.state,
        reviewed_material: Some(plan.preview.issue.material_version.clone()),
        scope: plan.preview.scope.clone(),
        outcome: plan.preview.outcome.clone(),
        decision: Decision::Bind,
        reason: None,
        successor: None,
        replaces: None,
    };
    let operation = Pending {
        spec: spec.into(),
        fingerprint,
        previous_round: plan.previous.summary.round.clone(),
        goal: plan.next_goal,
        destination: plan.repo.clone(),
        issue: plan.preview.issue.key,
        scope: plan.preview.scope,
        reservation: reserve,
        binding: bind,
    };
    {
        let mut store = jobs::lock_store(store)?;
        adopted::remember(&mut store, spec, &operation.scope)?;
        store.put_record(SUCCESSORS, &id, &operation)?;
        plan.previous.next_in_flight = Some(id.clone());
        plan.previous.summary.pending = true;
        plan.previous.save(&mut store)?;
    }
    resume(store, spec, &id, cancel)
}

pub(super) fn resume(
    store: &Arc<Mutex<Store>>,
    spec: &str,
    id: &str,
    cancel: &Cancellation,
) -> Result<View> {
    let (mut previous, operation) = {
        let mut store = jobs::lock_store(store)?;
        let operation = store
            .record::<Pending>(SUCCESSORS, id)?
            .filter(|operation| operation.spec == spec)
            .ok_or_else(|| sources::missing("未找到待核对的新轮请求"))?;
        let previous = current_binding(&mut store, spec, Some(&operation.previous_round))?
            .ok_or_else(|| sources::missing("前一轮本机绑定已变化"))?;
        (previous, operation)
    };
    let existing = current_binding(
        &mut *jobs::lock_store(store)?,
        spec,
        Some(&operation.scope.round),
    )?;
    if existing
        .as_ref()
        .is_some_and(|binding| binding.head.is_some())
    {
        return status(store, spec, Some(&operation.scope.round), cancel);
    }
    if previous
        .next_in_flight
        .as_deref()
        .is_some_and(|pending| pending != id)
    {
        return Err(conflict("前一轮已有待核对的新轮请求，请先恢复该次操作"));
    }
    let old_repo = previous.repository.clone();
    let old = Connection::open(&old_repo, cancel)?;
    let old_issue = check_bound(&old, &previous, cancel)?;
    let old_journal = journal::read(&old, &old_issue, cancel)?;
    let event = old_journal
        .current()
        .ok_or_else(|| conflict("尚未读回前一轮绑定"))?;
    match &event.proposal.successor {
        Some(chosen) if chosen == &operation.issue => {
            save_observation(store, &mut previous, &old_issue, &old_journal, cancel)?;
        }
        Some(chosen) => {
            previous.next_in_flight = None;
            save_observation(store, &mut previous, &old_issue, &old_journal, cancel)?;
            return Err(changed(&format!(
                "前一轮已受理后继工单 #{}，本机输入仍保留",
                chosen.number
            )));
        }
        None => {
            if old.actor.id != operation.reservation.author
                || problem(&old_issue, &old_journal).is_some() && old_journal.pending.is_none()
            {
                return Err(conflict("请按原平台身份核对前一轮及待处理的状态差异"));
            }
            let (issue, journal) = advance(
                &old,
                &old_issue,
                &operation.reservation,
                old_journal,
                cancel,
            )?;
            save_observation(store, &mut previous, &issue, &journal, cancel)?;
        }
    }
    let next = Connection::open(&operation.destination, cancel)?;
    let issue = next.issue(operation.issue.number, cancel)?;
    if issue.key != operation.issue {
        return Err(changed("预留的新轮工单身份已变化"));
    }
    let journal = journal::read(&next, &issue, cancel)?;
    let (issue, journal) = if let Some(event) = journal.current() {
        if event.proposal.scope != operation.scope {
            return Err(conflict("预留工单已有另一轮绑定，请核对原工单"));
        }
        (issue, journal)
    } else {
        if next.actor.id != operation.binding.author {
            return Err(conflict("请沿用原平台身份核对新轮绑定结果"));
        }
        advance(&next, &issue, &operation.binding, journal, cancel)?
    };
    activate(
        store,
        &mut previous,
        &next,
        &issue,
        &journal,
        operation.goal,
        cancel,
    )
}

pub(super) fn adopt(
    store: &Arc<Mutex<Store>>,
    previous: &mut Binding,
    connection: &Connection,
    issue: &Issue,
    journal: &Journal,
    cancel: &Cancellation,
) -> Result<View> {
    let scope = &journal
        .current()
        .ok_or_else(|| conflict("后继工单仍待回读"))?
        .proposal
        .scope;
    if scope.previous.as_ref() != Some(&previous.summary.issue)
        || scope.source.repository != previous.scope.source.repository
    {
        return Err(conflict("后继工单的来源或起点与前一轮不一致"));
    }
    let plan = scope
        .plan
        .as_ref()
        .ok_or_else(|| conflict("后继工单仍使用原目标记录，请核对采用版本"))?;
    let goal = {
        let mut store = jobs::lock_store(store)?;
        let file = sources::read_source(store.state(), &previous.spec_id)?;
        if scope.source.file_digest.as_deref() != Some(&file.digest) {
            return Err(changed("当前 Spec 内容与后继工单的采用版本不一致"));
        }
        let snapshot = service::snapshot_for_spec(&mut store, &previous.spec_id, cancel)?;
        let spec = sources::spec(store.state(), &previous.spec_id)?;
        plan.goal(scope, &snapshot, spec, cancel)?
    };
    activate(store, previous, connection, issue, journal, goal, cancel)
}

fn activate(
    store: &Arc<Mutex<Store>>,
    previous: &mut Binding,
    connection: &Connection,
    issue: &Issue,
    journal: &Journal,
    goal: LifecycleGoalInput,
    cancel: &Cancellation,
) -> Result<View> {
    let spec = previous.spec_id.clone();
    let entry = journal
        .current()
        .ok_or_else(|| conflict("后继工单仍待回读"))?;
    let scope = &entry.proposal.scope;
    let repository = connection.repository();
    let mut store = jobs::lock_store(store)?;
    if current_binding(&mut store, &spec, None)?
        .is_none_or(|current| current.summary.round != previous.summary.round)
    {
        return Err(changed("本机当前目标已切换，请核对已保存的远程新轮次"));
    }
    let (_, _, local_round, _, mut effects) =
        new_goal(&mut store, &spec, Some(goal), repository, cancel)?;
    adopted::remember(&mut store, &spec, scope)?;
    let mut binding = Binding {
        spec_id: spec.clone(),
        local_round,
        repository: repository.clone(),
        scope: scope.clone(),
        summary: Summary {
            issue: issue.key.clone(),
            round: String::new(),
            url: issue.url.clone(),
            state: None,
            read_at: None,
            version: None,
            pending: false,
        },
        observed: None,
        outcome: None,
        head: None,
        legacy: None,
        problem: None,
        in_flight: None,
        disputed: None,
        next_in_flight: None,
        evidence_problem: None,
    };
    binding.summary.round = binding.scope.round.clone();
    binding.apply(issue, journal)?;
    previous.next_in_flight = None;
    previous.summary.pending = previous.in_flight.is_some() || previous.problem.is_some();
    for item in [&*previous, &binding] {
        effects.records.push(RecordWrite {
            kind: BINDINGS.into(),
            id: item.key()?,
            payload: Some(
                serde_json::to_string(item).map_err(|_| conflict("无法保存本机轮次索引"))?,
            ),
        });
    }
    store.write_extensions(&effects)?;
    let rounds = bindings(&mut store, &spec)?;
    Ok(view(
        &rounds,
        Some(&binding),
        Some((issue, journal, connection.writable)),
    ))
}
