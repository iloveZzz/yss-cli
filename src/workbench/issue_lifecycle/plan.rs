use super::*;
use crate::workbench::{
    model::{ProjectRecord, SpecRecord},
    progress::{
        DeliveryTarget, ExecutionStep, GoalRecord, LifecycleGoalInput, Participant,
        ParticipantRole, StageScope,
    },
};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Plan {
    scope: String,
    pub target_label: String,
    stages: Vec<StageScope>,
    participants: Vec<Participant>,
    pub steps: Vec<ExecutionStep>,
}

fn repository_key(project: &ProjectRecord, cancel: &Cancellation) -> Result<String> {
    checkout::repository(Path::new(&project.root_path), "origin", cancel)
        .map(|repository| repository.identity)
        .ok_or_else(|| sources::invalid("参与工程需要可核对的远程仓库身份"))
}

fn shared_project(snapshot: &Snapshot, id: &str, cancel: &Cancellation) -> Result<String> {
    let project = snapshot
        .projects
        .iter()
        .find(|p| p.record.id == id && p.record.active)
        .ok_or_else(|| sources::missing("缺少本轮参与工程"))?;
    repository_key(&project.record, cancel)
}

impl Plan {
    pub(super) fn share(
        snapshot: &Snapshot,
        goal: &LifecycleGoalInput,
        cancel: &Cancellation,
    ) -> Result<Option<Self>> {
        if goal.steps.is_empty() {
            return Ok(None);
        }
        let shareable = |text: &str| {
            !text.chars().any(char::is_control)
                && !text.contains(['<', '>', '@', '\\'])
                && !text.contains("://")
                && !text.split_whitespace().any(|word| word.starts_with('/'))
        };
        if goal.scope.chars().count() > 640
            || goal.target.label.chars().count() > 120
            || !shareable(&goal.scope)
            || !shareable(&goal.target.label)
            || goal.stages.iter().any(|stage| !shareable(&stage.reason))
            || goal
                .participants
                .iter()
                .any(|project| !shareable(&project.label))
            || goal.steps.iter().any(|step| !shareable(&step.title))
        {
            return Err(sources::invalid(
                "共享计划请使用简短的范围、终点和步骤说明，链接用凭据引用提供",
            ));
        }
        if goal.target.kind == crate::workbench::progress::DeliveryTargetKind::Merged
            && goal.target.reference.as_deref().is_none_or(str::is_empty)
        {
            return Err(sources::invalid("目标分支合并需要明确目标分支"));
        }
        if goal.acceptance_refs.len() > 64
            || goal
                .acceptance_refs
                .iter()
                .any(|reference| !reference.starts_with("AC-") || !shareable_code(reference))
            || goal
                .target
                .reference
                .as_ref()
                .is_some_and(|reference| !shareable_code(reference))
        {
            return Err(sources::invalid(
                "共享计划需要可核对的验收编号和简短的终点引用",
            ));
        }
        let mut participants = goal.participants.clone();
        for participant in &mut participants {
            participant.project_id = shared_project(snapshot, &participant.project_id, cancel)?;
        }
        let mut steps = goal.steps.clone();
        for step in &mut steps {
            if let Some(id) = &mut step.project_id {
                *id = shared_project(snapshot, id, cancel)?;
            }
        }
        Ok(Some(Self {
            scope: goal.scope.clone(),
            target_label: goal.target.label.clone(),
            stages: goal.stages.clone(),
            participants,
            steps,
        }))
    }

    pub(super) fn goal(
        &self,
        scope: &Scope,
        snapshot: &Snapshot,
        spec: &SpecRecord,
        cancel: &Cancellation,
    ) -> Result<LifecycleGoalInput> {
        let local_project = |repository: &str| -> Result<String> {
            let candidates: Vec<_> = snapshot
                .projects
                .iter()
                .filter(|p| p.record.active)
                .filter_map(|p| {
                    repository_key(&p.record, cancel)
                        .ok()
                        .filter(|identity| identity == repository)
                        .map(|_| p.record.id.as_str())
                })
                .collect();
            cancel.check()?;
            match candidates.as_slice() {
                [id] => Ok((*id).to_owned()),
                [] => Err(sources::missing("本机缺少工单计划中的参与工程")),
                _ => Err(conflict("多个本机工程匹配同一工单参与工程，请核对绑定")),
            }
        };
        let mut participants = self.participants.clone();
        for participant in &mut participants {
            participant.project_id = if participant.role == ParticipantRole::Spec
                && participant.project_id == scope.source.repository
            {
                spec.project_id.clone()
            } else {
                local_project(&participant.project_id)?
            };
        }
        let mut steps = self.steps.clone();
        for step in &mut steps {
            if let Some(id) = &mut step.project_id {
                *id = if *id == scope.source.repository {
                    spec.project_id.clone()
                } else {
                    local_project(id)?
                };
            }
        }
        Ok(LifecycleGoalInput {
            spec_id: spec.id.clone(),
            scope: self.scope.clone(),
            target: DeliveryTarget {
                kind: scope.target,
                label: self.target_label.clone(),
                reference: scope.target_reference.clone(),
            },
            stages: self.stages.clone(),
            participants,
            acceptance_refs: scope.acceptance.clone(),
            acceptance_exclusions: Vec::new(),
            acceptance_signoffs: Vec::new(),
            steps,
            spec_digest: scope.adopted.clone(),
        })
    }
}

pub(super) fn use_goal(
    store: &mut Store,
    snapshot: &Snapshot,
    goal: LifecycleGoalInput,
    allow_update: bool,
) -> Result<GoalRecord> {
    let spec = goal.spec_id.clone();
    let records = super::super::progress::load(store)?;
    let existing = super::super::progress::goal(&records, &spec);
    let effects = if let Some(existing) = existing {
        if existing.goal == goal {
            return Ok(existing.clone());
        }
        if !allow_update {
            return Err(conflict("本机已有不同的在办目标，请先核对原轮及共享范围"));
        }
        super::super::progress::update_shared_goal(snapshot, &records, goal)?
    } else {
        super::super::progress::prepare_goal(snapshot, &records, goal, None, &sources::now())?
    };
    store.write_extensions(&effects)?;
    let records = super::super::progress::load(store)?;
    super::super::progress::goal(&records, &spec)
        .cloned()
        .ok_or_else(|| changed("未能读回本轮采用目标"))
}
