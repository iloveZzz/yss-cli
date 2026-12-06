use super::{
    agent::{self, AgentRun},
    integrations::{BoundHome, ExternalLink},
    jobs::{self, JobRecord},
    model::{ProjectRecord, WorkbenchState},
    sources,
    sqlite::{CommitEffects, RecordWrite},
    store::Store,
};
use crate::{
    error::{ErrorCode, Result, YssError},
    fs::alias_key,
};
use serde_json::Value;
use std::collections::BTreeSet;

pub(super) fn ensure_idle(store: &mut Store, project: &ProjectRecord) -> Result<()> {
    let roots = std::slice::from_ref(&project.root_path);
    jobs::check_roots(&store.active_jobs()?, roots, None)?;
    agent::ensure_roots_available(store, roots)
}

struct Scope<'a> {
    project: &'a ProjectRecord,
    specs: BTreeSet<String>,
}

impl Scope<'_> {
    fn spec(&self, id: Option<&str>) -> bool {
        id.is_some_and(|id| self.specs.contains(id))
    }

    fn remove_from(&self, state: &mut WorkbenchState) {
        let id = &self.project.id;
        state.projects.retain(|project| &project.id != id);
        state.specs.retain(|spec| &spec.project_id != id);
        state
            .tasks
            .retain(|task| !self.specs.contains(&task.spec_id));
        state
            .stage_records
            .retain(|row| !self.specs.contains(&row.spec_id));
        state
            .question_responses
            .retain(|row| !self.specs.contains(&row.spec_id));
        state
            .confirmations
            .retain(|row| !self.specs.contains(&row.spec_id));
        state
            .history
            .retain(|row| &row.project_id != id && !self.spec(row.spec_id.as_deref()));
        state.saved_views.retain_mut(|view| {
            let query = &mut view.query;
            let by_project = !query.project_ids.is_empty();
            let by_spec = !query.spec_ids.is_empty();
            query.project_ids.retain(|project| project != id);
            query.spec_ids.retain(|spec| !self.specs.contains(spec));
            // Dropping the last selected ID would turn a scoped view into an unscoped view.
            (!by_project || !query.project_ids.is_empty())
                && (!by_spec || !query.spec_ids.is_empty())
        });
    }
}

fn remove(effects: &mut CommitEffects, kind: &str, id: String) {
    effects.records.push(RecordWrite {
        kind: kind.into(),
        id,
        payload: None,
    });
}

fn put(
    effects: &mut CommitEffects,
    kind: &str,
    id: String,
    value: &impl serde::Serialize,
) -> Result<()> {
    let payload =
        serde_json::to_string(value).map_err(|_| sources::invalid("工程历史记录编码失败"))?;
    effects.records.push(RecordWrite {
        kind: kind.into(),
        id,
        payload: Some(payload),
    });
    Ok(())
}

fn forget_request(effects: &mut CommitEffects, id: &str) -> Result<()> {
    remove(effects, "jobRequest", id.into());
    remove(effects, "requestAck", id.into());
    put(effects, jobs::DELETED_REQUEST, id.into(), &true)
}

fn delete_spec_records(
    store: &mut Store,
    scope: &Scope<'_>,
    effects: &mut CommitEffects,
) -> Result<()> {
    let mut decisions = BTreeSet::new();
    for kind in super::progress::RECORD_KINDS.iter().copied().chain([
        super::materials::SNAPSHOTS,
        super::materials::REVIEWS,
        "localQualityDelegation",
    ]) {
        for (id, value) in store.record_entries::<Value>(kind)? {
            let owner = [
                "/specId",
                "/goal/specId",
                "/report/specId",
                "/value/specId",
                "/confirmation/specId",
            ]
            .iter()
            .find_map(|pointer| value.pointer(pointer).and_then(Value::as_str));
            if scope.spec(owner) {
                if matches!(kind, "progressDecision" | "automaticProgressDecision") {
                    decisions.insert(id.clone());
                }
                remove(effects, kind, id);
            }
        }
    }
    for kind in ["lifecycleAcceptedCandidate", "lifecycleDecisionBasis"] {
        for id in &decisions {
            remove(effects, kind, id.clone());
        }
    }
    for id in &scope.specs {
        remove(effects, "lifecycleSyncBinding", id.clone());
    }
    super::spec_edit::prepare_history_deletion(store, &scope.specs, effects)?;
    super::issue_lifecycle::delete_local_history(store, &scope.specs, effects)?;
    for (id, value) in store.record_entries::<super::drafts::Draft>("draft")? {
        if scope.spec(value.target_id.split(':').next()) {
            remove(effects, "draft", id);
        }
    }
    Ok(())
}

fn delete_bindings(
    store: &mut Store,
    scope: &Scope<'_>,
    effects: &mut CommitEffects,
) -> Result<BTreeSet<String>> {
    let project_id = &scope.project.id;
    for (id, value) in store.record_entries::<Value>(super::research_sources::KIND)? {
        if value["projectId"] == *project_id {
            remove(effects, super::research_sources::KIND, id);
        }
    }
    for kind in ["grokProjectEditor", "localQualityBudget"] {
        remove(effects, kind, project_id.clone());
    }
    for (id, mut binding) in store.record_entries::<BoundHome>("homeBinding")? {
        let before = binding.bindings.len();
        binding
            .bindings
            .retain(|row| row.project_id.as_ref() != Some(project_id));
        if before != binding.bindings.len() {
            put(effects, "homeBinding", id, &binding)?;
        }
    }
    let mut links = BTreeSet::new();
    for (id, mut link) in store.record_entries::<ExternalLink>("externalLink")? {
        let attached = link.target.project_id.as_ref() == Some(project_id);
        if link
            .target
            .spec_id
            .as_deref()
            .map_or(attached, |spec| scope.spec(Some(spec)))
        {
            remove(effects, "externalLink", id.clone());
            links.insert(format!("external/{}/{}", link.target.host, id));
        } else if attached {
            link.target.project_id = None;
            put(effects, "externalLink", id, &link)?;
        }
    }
    for (id, receipt) in
        store.record_entries::<super::service::MutationReceipt>("mutationReceipt")?
    {
        if receipt.result.project_id.as_ref() == Some(project_id)
            || scope.spec(receipt.result.spec_id.as_deref())
        {
            remove(effects, "mutationReceipt", id.clone());
            forget_request(effects, &id)?;
        }
    }
    Ok(links)
}

fn delete_sessions(
    store: &mut Store,
    scope: &Scope<'_>,
    link_roots: &BTreeSet<String>,
    effects: &mut CommitEffects,
) -> Result<()> {
    let mut runs = BTreeSet::new();
    let mut jobs_to_remove = BTreeSet::new();
    let active_jobs = store.active_jobs()?;
    for (id, run) in store.record_entries::<AgentRun>("agentRun")? {
        if scope.spec(Some(&run.spec_id)) {
            agent::ensure_handoff_source_idle(&active_jobs, &id)?;
            agent::ensure_session_deletable(store, &run)?;
            jobs_to_remove.insert(run.job_id.clone());
            runs.insert(id);
        }
    }
    // Round snapshots can still identify history after an older run record was lost.
    for (id, round) in store.record_entries::<Value>("agentRound")? {
        if scope.spec(round["specId"].as_str()) {
            jobs_to_remove.insert(id);
            if let Some(run) = round["id"].as_str() {
                runs.insert(run.into());
            }
        }
    }
    let project_root = alias_key(&scope.project.root_path);
    for job in store.records::<JobRecord>("job")? {
        let own_spec = scope.spec(job.agent_spec_id.as_deref());
        if jobs_to_remove.contains(&job.id)
            && (job.bot.is_some() || (job.agent_spec_id.is_some() && !own_spec))
        {
            return Err(
                YssError::new(ErrorCode::Conflict, "会话与作业的工程归属不一致")
                    .context("jobId", &job.id),
            );
        }
        let scoped_job = job.session_run_id().is_some_and(|id| runs.contains(id))
            && job
                .agent_spec_id
                .as_deref()
                .is_none_or(|id| scope.spec(Some(id)));
        let owned = jobs_to_remove.contains(&job.id)
            || own_spec
            || scoped_job
            || (job.kind == "engineering"
                && job.roots.len() == 1
                && alias_key(&job.roots[0]) == project_root)
            || (job.kind == "externalRefresh"
                && job.roots.iter().any(|root| link_roots.contains(root)));
        if !owned || job.bot.is_some() {
            continue;
        }
        if !job.terminal() || store.job_finalization_pending(&job.id) {
            return Err(
                YssError::new(ErrorCode::Locked, "工程还有作业正在执行或收尾")
                    .context("jobId", &job.id),
            );
        }
        if job.status == "recoveryRequired" {
            return Err(
                YssError::new(ErrorCode::Conflict, "请先处理工程作业的恢复记录")
                    .context("jobId", &job.id),
            );
        }
        jobs_to_remove.insert(job.id);
        forget_request(effects, &job.request_id)?;
    }
    for id in jobs_to_remove {
        for kind in [
            "job",
            "agentRound",
            super::agent_protocol::NATIVE_FORK_ANCHOR_RECORD,
            "agentNativeForkSourceRound",
            "issueLifecycleAgentGrant",
        ] {
            remove(effects, kind, id.clone());
        }
    }
    for id in &runs {
        for kind in [
            "agentRun",
            "agentQueue",
            "agentReviewAttempt",
            "agentAcceptance",
            "deletedAgentSession",
        ] {
            remove(effects, kind, id.clone());
        }
    }
    for kind in [
        agent::REVIEW_RECEIPT,
        agent::queue::ENQUEUE_RECEIPT,
        "agentRebind",
    ] {
        for (id, value) in store.record_entries::<Value>(kind)? {
            if id
                .split_once('/')
                .is_some_and(|(run, _)| runs.contains(run))
                || value["runId"]
                    .as_str()
                    .is_some_and(|run| runs.contains(run))
            {
                remove(effects, kind, id);
            }
        }
    }
    Ok(())
}

pub(super) fn delete(
    store: &mut Store,
    state: &mut WorkbenchState,
    project: &ProjectRecord,
) -> Result<CommitEffects> {
    ensure_idle(store, project)?;
    let scope = Scope {
        project,
        specs: state
            .specs
            .iter()
            .filter(|spec| spec.project_id == project.id)
            .map(|spec| spec.id.clone())
            .collect(),
    };
    let _operations: Vec<_> = scope
        .specs
        .iter()
        .map(|spec| super::sync::Operation::start(store.data_dir(), spec))
        .collect::<Result<_>>()?;
    let mut effects = CommitEffects::default();
    delete_spec_records(store, &scope, &mut effects)?;
    let link_roots = delete_bindings(store, &scope, &mut effects)?;
    delete_sessions(store, &scope, &link_roots, &mut effects)?;
    scope.remove_from(state);
    Ok(effects)
}
