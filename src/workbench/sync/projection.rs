//! Preserve transferred decisions as history and adopt them only against local evidence.
use crate::cancel::Cancellation;
use crate::fs::Root;
use crate::model::RelPath;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

use super::fingerprint;
use crate::workbench::{
    model::{SpecView, Stage, WorkbenchState},
    progress::{
        self, ConfirmationDecision, DecisionRecord, EvidenceKind, GoalRecord, ProgressRecords,
        ReportRecord,
    },
    sources,
};

pub(in crate::workbench) const PROJECTION_KIND: &str = "lifecycleSyncProjection";
pub(in crate::workbench) const BASIS_KIND: &str = "lifecycleDecisionBasis";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::workbench) struct DecisionBasis {
    pub decision_id: String,
    pub digest: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Conflict {
    pub goal_version: String,
    pub stage: Stage,
    pub scope: String,
    pub local: String,
    pub remote: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::workbench) struct SyncProjection {
    pub spec_id: String,
    pub(super) conflicts: Vec<Conflict>,
    pub(super) superseded: BTreeSet<String>,
    pub imported_decisions: BTreeMap<String, Option<String>>,
    pub imported_reports: BTreeMap<String, bool>,
}

pub(in crate::workbench) fn blocked(
    records: &ProgressRecords,
    goal: &GoalRecord,
    stage: Stage,
) -> bool {
    records.shared.iter().any(|item| {
        item.spec_id == goal.goal.spec_id
            && item.conflicts.iter().any(|conflict| {
                conflict.goal_version == goal.goal_version
                    && conflict.scope == goal.goal.scope
                    && (conflict.stage == stage || stage == Stage::Delivery)
            })
    })
}

pub(in crate::workbench) fn unavailable_reports(
    shared: &[SyncProjection],
    reports: &[ReportRecord],
    state: &WorkbenchState,
    current: &BTreeSet<(&String, &String)>,
    cancel: &Cancellation,
) -> BTreeSet<String> {
    let mut unavailable = BTreeSet::new();
    let mut roots = BTreeMap::new();
    for imported in shared {
        let Ok(spec) = sources::spec(state, &imported.spec_id) else {
            continue;
        };
        for report in reports.iter().filter(|report| {
            report.report.spec_id == imported.spec_id
                && current.contains(&(&report.report.spec_id, &report.report.goal_version))
        }) {
            let Some(local_only) = imported.imported_reports.get(&report.report.id) else {
                continue;
            };
            let project = report
                .report
                .project_id
                .as_ref()
                .unwrap_or(&spec.project_id);
            if *local_only
                || report.report.evidence.iter().any(|evidence| {
                    if !matches!(
                        evidence.kind,
                        EvidenceKind::Document | EvidenceKind::Artifact
                    ) || super::records::web_reference(&evidence.reference)
                    {
                        return false;
                    }
                    let reference = evidence.reference.split('#').next().unwrap_or_default();
                    let Ok(path) = RelPath::new(reference) else {
                        return true;
                    };
                    let root = roots.entry(project).or_insert_with(|| {
                        let project = sources::project(state, project).ok()?;
                        Root::open(Path::new(&project.root_path)).ok()
                    });
                    !root.as_ref().is_some_and(|root| {
                        root.source_metadata(&path).is_ok_and(|metadata| {
                            let mut budget = 1;
                            metadata.is_file()
                                || (evidence.kind == EvidenceKind::Artifact
                                    && metadata.is_dir()
                                    && root
                                        .source_entries(Some(&path), &mut budget, cancel)
                                        .is_ok())
                        })
                    })
                })
            {
                unavailable.insert(report.report.id.clone());
            }
        }
    }
    unavailable
}

pub(in crate::workbench) fn portable_basis(
    records: &ProgressRecords,
    spec: &SpecView,
    goal: &GoalRecord,
    stage: Stage,
) -> String {
    let mut reports = progress::decision_reports(records, spec, Some(goal), stage)
        .into_values()
        .map(|record| {
            (
                &record.report.id,
                progress::report_validity(records, spec, Some(goal), record),
            )
        })
        .collect::<Vec<_>>();
    reports.sort_by_key(|(id, _)| *id);
    let earlier = [Stage::Spec, Stage::Verification]
        .into_iter()
        .filter(|earlier| *earlier < stage)
        .filter_map(|earlier| {
            records
                .decisions
                .iter()
                .filter(|decision| {
                    let value = &decision.confirmation;
                    value.spec_id == spec.record.id
                        && value.goal_version == goal.goal_version
                        && value.stage == earlier
                })
                .max_by_key(|record| progress::decision_order(record))
                .map(|record| &record.id)
        })
        .collect::<Vec<_>>();
    let mut overrides = records
        .overrides
        .iter()
        .filter(|record| {
            record.value.spec_id == spec.record.id
                && record.value.goal_version == goal.goal_version
                && record.cleared_at.is_none()
                && (stage == Stage::Delivery
                    || record.value.stage == stage
                    || stage == Stage::Verification && record.value.stage == Stage::Implementation)
        })
        .map(|record| &record.id)
        .collect::<Vec<_>>();
    overrides.sort();
    let version_of = |project_id: &str| {
        records
            .current_versions
            .iter()
            .find(|item| item.project_id == project_id)
            .map(|item| (&item.commit, &item.working_tree_digest))
    };
    let versions = if matches!(stage, Stage::Verification | Stage::Delivery) {
        // Participant order and the primary Spec project survive local registration changes.
        Some((
            version_of(&spec.record.project_id),
            goal.goal
                .participants
                .iter()
                .map(|item| (item.role, &item.label, version_of(&item.project_id)))
                .collect::<Vec<_>>(),
        ))
    } else {
        None
    };
    fingerprint(&(
        "workbench-lifecycle-basis-v1",
        &goal.goal_version,
        &goal.goal.scope,
        &spec.content.artifact_digest,
        &spec.content.scope,
        &spec.content.blockers,
        &reports,
        &earlier,
        &overrides,
        versions,
    ))
}

pub(in crate::workbench) fn local_basis(
    records: &ProgressRecords,
    spec: &SpecView,
    goal: &GoalRecord,
    stage: Stage,
    id: &str,
) -> DecisionBasis {
    let effective = effective_decisions(records, spec);
    let records = effective.as_ref().unwrap_or(records);
    DecisionBasis {
        decision_id: id.into(),
        digest: portable_basis(records, spec, goal, stage),
    }
}

pub(super) fn basis_for(
    records: &ProgressRecords,
    spec: &SpecView,
    decision: &DecisionRecord,
) -> Option<String> {
    if let Some(basis) = records.decision_bases.get(&decision.id) {
        return Some(basis.digest.clone());
    }
    let stage = decision.confirmation.stage;
    let goal = progress::goal(records, &spec.record.id)?;
    if goal.goal_version != decision.confirmation.goal_version
        || ![false, true].into_iter().any(|legacy| {
            decision.stage_evidence_digest.as_deref()
                == Some(
                    progress::stage_evidence_digest(records, spec, Some(goal), stage, legacy)
                        .as_str(),
                )
        })
    {
        return None;
    }
    Some(local_basis(records, spec, goal, stage, &decision.id).digest)
}

pub(in crate::workbench) fn effective_decisions(
    records: &ProgressRecords,
    spec: &SpecView,
) -> Option<ProgressRecords> {
    let shared = records
        .shared
        .iter()
        .find(|item| item.spec_id == spec.record.id)?;
    if shared.imported_decisions.is_empty()
        && shared.superseded.is_empty()
        && shared.conflicts.is_empty()
    {
        return None;
    }
    let mut effective = records.clone();
    let mut removed = &shared.superseded
        | &shared
            .conflicts
            .iter()
            .flat_map(|conflict| [conflict.local.clone(), conflict.remote.clone()])
            .collect::<BTreeSet<_>>();
    let goal = progress::goal(records, &spec.record.id);
    effective
        .decisions
        .retain(|item| !removed.contains(&item.id));
    for stage in [Stage::Spec, Stage::Verification, Stage::Delivery] {
        let basis = goal.map(|goal| portable_basis(&effective, spec, goal, stage));
        for decision in effective
            .decisions
            .iter()
            .filter(|value| value.confirmation.stage == stage)
        {
            if let Some(saved) = shared.imported_decisions.get(&decision.id) {
                let same_goal = goal.is_some_and(|goal| {
                    goal.goal_version == decision.confirmation.goal_version
                        && goal.goal.scope == decision.confirmation.scope
                });
                if !same_goal || saved.is_none() || saved != &basis {
                    removed.insert(decision.id.clone());
                }
            }
        }
        effective
            .decisions
            .retain(|item| !removed.contains(&item.id));
    }
    Some(effective)
}

pub(super) fn opposing(a: &DecisionRecord, b: &DecisionRecord) -> bool {
    let left = &a.confirmation;
    let right = &b.confirmation;
    left.goal_version == right.goal_version
        && left.stage == right.stage
        && left.scope == right.scope
        && matches!(
            (left.decision, right.decision),
            (ConfirmationDecision::Confirm, ConfirmationDecision::Reject)
                | (ConfirmationDecision::Reject, ConfirmationDecision::Confirm)
        )
}
