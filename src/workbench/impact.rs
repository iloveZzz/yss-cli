use super::{
    materials::{InputScope, MaterialChange, MaterialChangeKind},
    model::{Snapshot, SpecView, Stage, Status},
    progress::{self, ParticipantRole, ReportRecord, Validity},
    sources::{invalid, missing},
};
use crate::{
    cancel::Cancellation,
    error::Result,
    model::{RelPath, Sha256},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    str::FromStr,
};

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPath {
    pub project_id: String,
    pub path: String,
}

impl FromStr for ChangedPath {
    type Err = crate::error::YssError;

    fn from_str(value: &str) -> Result<Self> {
        let (project_id, path) = value
            .split_once(':')
            .ok_or_else(|| invalid("变更路径使用 工程ID:相对路径"))?;
        if project_id.is_empty() {
            return Err(invalid("变更路径缺少工程 ID"));
        }
        Ok(Self {
            project_id: project_id.into(),
            path: RelPath::new(path)?.into(),
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Baseline {
    spec_id: String,
    project_ids: BTreeSet<String>,
    notices: BTreeSet<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Attention {
    NeedsSync,
    NeedsReview,
    Unverified,
    SharedUpdated,
}

impl Attention {
    fn from_validity(validity: Validity) -> Option<Self> {
        match validity {
            Validity::Current => None,
            Validity::NeedsSync => Some(Self::NeedsSync),
            Validity::NeedsReview => Some(Self::NeedsReview),
            Validity::Unverified => Some(Self::Unverified),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Origin {
    Existing,
    New,
    Unknown,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item<'a> {
    spec_id: &'a str,
    title: &'a str,
    goal_version: Option<&'a str>,
    project_id: &'a str,
    project_name: &'a str,
    stage: Stage,
    role: Option<ParticipantRole>,
    report_id: Option<&'a str>,
    material_path: Option<&'a str>,
    input_paths: Vec<&'a str>,
    changed_paths: Vec<&'a str>,
    acceptance_refs: Vec<&'a str>,
    attention: Option<Attention>,
    origin: Origin,
    reason: &'a str,
    next_action: &'a str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Impact<'a> {
    spec_id: &'a str,
    read_at: &'a str,
    changes_known: bool,
    baseline_compared: bool,
    baseline: Baseline,
    items: Vec<Item<'a>>,
}

struct Query<'a> {
    snapshot: &'a Snapshot,
    projects: BTreeSet<&'a str>,
    changes: Option<BTreeMap<&'a str, BTreeSet<&'a str>>>,
}

impl<'a> Query<'a> {
    fn paths(&self, project: &str, inputs: &[&str]) -> Vec<&'a str> {
        self.changes
            .as_ref()
            .and_then(|changes| changes.get(project))
            .into_iter()
            .flatten()
            .copied()
            .filter(|change| {
                let change = Path::new(change);
                inputs
                    .iter()
                    .map(Path::new)
                    .any(|input| change.starts_with(input) || input.starts_with(change))
            })
            .collect()
    }

    fn material(
        &self,
        spec: &'a SpecView,
        scope: &'a InputScope,
        notice: Option<&'a MaterialChange>,
    ) -> Item<'a> {
        let mut item = self.item(spec, &spec.record.project_id, Stage::Spec);
        item.material_path = Some(&scope.target);
        item.input_paths = std::iter::once(scope.target.as_str())
            .chain(scope.paths.iter().map(String::as_str))
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        item.changed_paths = self.paths(item.project_id, &item.input_paths);
        item.acceptance_refs.extend(scope.scope_ref.as_deref());
        item.reason = "本轮文件命中已登记材料，需核对采用范围";
        item.next_action = "对照实际采用版本、关联规则与验收";
        if let Some(notice) = notice {
            item.reason = &notice.reason;
            item.attention = Some(material_attention(notice.kind));
        }
        item
    }

    fn item(&self, spec: &'a SpecView, project_id: &'a str, stage: Stage) -> Item<'a> {
        Item {
            spec_id: &spec.record.id,
            title: &spec.record.title,
            goal_version: spec
                .progress
                .as_ref()
                .and_then(|summary| summary.goal_version.as_deref()),
            project_id,
            project_name: self
                .snapshot
                .projects
                .iter()
                .find(|project| project.record.id == project_id)
                .map_or(project_id, |project| project.record.name.as_str()),
            stage,
            role: None,
            report_id: None,
            material_path: None,
            input_paths: Vec::new(),
            changed_paths: Vec::new(),
            acceptance_refs: Vec::new(),
            attention: None,
            origin: Origin::Unknown,
            reason: "",
            next_action: "",
        }
    }

    fn report_refs(&self, spec: &SpecView, record: &'a ReportRecord) -> Vec<&'a str> {
        let acceptance = spec
            .progress
            .as_ref()
            .and_then(|summary| summary.goal.as_ref())
            .map(|goal| goal.goal.acceptance_refs.as_slice())
            .unwrap_or_default();
        record
            .report
            .scope_refs
            .iter()
            .map(String::as_str)
            .chain(
                record
                    .report
                    .evidence
                    .iter()
                    .map(|evidence| &evidence.reference)
                    .filter(|reference| acceptance.contains(reference))
                    .map(String::as_str),
            )
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }

    fn collect(&self, spec: &'a SpecView, items: &mut Vec<Item<'a>>) {
        let main_project = spec.record.project_id.as_str();
        let mut seen = BTreeSet::new();
        if self.projects.contains(main_project) {
            for scope in &spec.content.material_inputs {
                let notice = spec
                    .content
                    .material_changes
                    .iter()
                    .find(|notice| !scope.reviewed && notice.target == scope.target);
                items.push(self.material(spec, scope, notice));
            }
            for notice in &spec.content.material_changes {
                if spec
                    .content
                    .material_inputs
                    .iter()
                    .any(|scope| scope.target == notice.target)
                {
                    continue;
                }
                let mut item = self.item(spec, main_project, Stage::Spec);
                item.material_path = Some(&notice.target);
                item.input_paths.push(&notice.target);
                item.changed_paths = self.paths(main_project, &item.input_paths);
                item.reason = &notice.reason;
                item.next_action = "核对原材料与当前可读来源";
                item.attention = Some(material_attention(notice.kind));
                items.push(item);
            }
            if self.changes.is_some()
                && !spec
                    .content
                    .material_changes
                    .iter()
                    .any(|notice| notice.target == spec.record.source_path)
            {
                let mut item = self.item(spec, main_project, Stage::Spec);
                item.material_path = Some(&spec.record.source_path);
                item.input_paths.push(&spec.record.source_path);
                item.changed_paths = self.paths(main_project, &item.input_paths);
                item.reason = "本轮文件命中主 Spec";
                item.next_action = "核对本轮修改涉及的规则与验收";
                items.push(item);
            }
        }
        let Some(summary) = &spec.progress else {
            return;
        };
        if summary.status == Status::Canceled {
            return;
        }
        let records = &self.snapshot.progress_records;
        for diagnostic in &summary.sync_evidence {
            let project = diagnostic.project_id.as_deref().unwrap_or(main_project);
            if !self.projects.contains(project) {
                continue;
            }
            let mut item = self.item(spec, project, diagnostic.stage);
            item.role = diagnostic.role;
            item.report_id = diagnostic.report_id.as_deref();
            item.input_paths = diagnostic.paths.iter().map(String::as_str).collect();
            item.changed_paths = self.paths(project, &item.input_paths);
            item.reason = &diagnostic.reason;
            item.next_action = &diagnostic.next_action;
            if let Some(record) = records.reports.iter().find(|record| {
                record.report.spec_id == item.spec_id
                    && Some(record.report.id.as_str()) == item.report_id
            }) {
                item.acceptance_refs = self.report_refs(spec, record);
            }
            item.attention = Some(Attention::NeedsSync);
            seen.insert((item.stage, project, item.role));
            items.push(item);
        }
        let goal = progress::goal(records, &spec.record.id);
        let mut dimensions = BTreeSet::new();
        for record in records
            .reports
            .iter()
            .filter(|record| record.report.spec_id == spec.record.id)
        {
            let report = &record.report;
            dimensions.insert((report.stage, report.project_id.as_deref(), report.role));
        }
        for (stage, participant, role) in dimensions {
            let Some(record) =
                progress::latest_report(records, &spec.record.id, goal, stage, participant, role)
            else {
                continue;
            };
            let validity = progress::report_validity(records, spec, goal, record);
            for scope in &record.report.input_paths {
                let project = scope.project_id.as_str();
                if !self.projects.contains(project) || seen.contains(&(stage, project, Some(role)))
                {
                    continue;
                }
                let mut item = self.item(spec, project, stage);
                item.role = Some(role);
                item.report_id = Some(&record.report.id);
                item.input_paths = scope.paths.iter().map(String::as_str).collect();
                item.changed_paths = self.paths(project, &item.input_paths);
                item.acceptance_refs = self.report_refs(spec, record);
                item.attention = Attention::from_validity(validity);
                item.reason = "本轮文件命中报告的检查输入";
                item.next_action = "核对原报告、输入范围与验收适用性";
                if item.attention.is_some() {
                    item.reason = "阶段证据需按当前目标和输入核对";
                    seen.insert((stage, project, Some(role)));
                }
                items.push(item);
            }
        }
        for stage in summary.stages.iter().filter(|stage| stage.applicable) {
            let participants = stage.participants.iter().map(|participant| {
                (
                    participant.project_id.as_str(),
                    Some(participant.role),
                    participant.validity,
                    participant.next_action.as_str(),
                    participant.report_id.as_deref(),
                )
            });
            let main = stage.participants.is_empty().then_some((
                main_project,
                None,
                stage.validity,
                stage.next_action.as_str(),
                None,
            ));
            for (project, role, validity, next_action, report_id) in participants.chain(main) {
                let (flag, reason) = match validity {
                    Validity::NeedsReview => ("needsReview", "阶段依据待复核"),
                    Validity::Unverified => ("unverified", "缺少可核实的阶段证据"),
                    _ => continue,
                };
                if !self.projects.contains(project)
                    || !summary.attention.iter().any(|attention| attention == flag)
                    || seen.iter().any(|(seen_stage, seen_project, seen_role)| {
                        *seen_stage == stage.stage
                            && *seen_project == project
                            && (role.is_none() || *seen_role == role)
                    })
                {
                    continue;
                }
                let mut item = self.item(spec, project, stage.stage);
                item.role = role;
                item.report_id = report_id;
                item.attention = Attention::from_validity(validity);
                item.reason = reason;
                item.next_action = next_action;
                items.push(item);
            }
        }
    }
}

fn material_attention(kind: MaterialChangeKind) -> Attention {
    match kind {
        MaterialChangeKind::SharedUpdated => Attention::SharedUpdated,
        MaterialChangeKind::Unavailable | MaterialChangeKind::HistoryUnavailable => {
            Attention::Unverified
        }
        _ => Attention::NeedsReview,
    }
}

fn notice_id(item: &Item<'_>) -> Result<String> {
    let key = crate::codec::encode_json(&(
        item.spec_id,
        item.goal_version,
        item.project_id,
        item.stage,
        item.role,
        item.report_id,
        item.material_path,
        item.attention,
    ))?;
    Ok(Sha256::of(&key).as_str().into())
}

pub fn query<'a>(
    snapshot: &'a Snapshot,
    spec_id: &str,
    changes: Option<&'a [ChangedPath]>,
    before: Option<&Baseline>,
    cancel: &Cancellation,
) -> Result<Impact<'a>> {
    let source = snapshot
        .specs
        .iter()
        .find(|spec| spec.record.id == spec_id)
        .ok_or_else(|| missing("找不到本轮 Spec"))?;
    let active_projects = snapshot
        .projects
        .iter()
        .filter(|project| project.record.active)
        .map(|project| project.record.id.as_str())
        .collect::<BTreeSet<_>>();
    if !source.record.active || !active_projects.contains(source.record.project_id.as_str()) {
        return Err(invalid("本轮 Spec 或所属工程已停用"));
    }
    let mut projects = BTreeSet::from([source.record.project_id.as_str()]);
    if let Some(progress) = &source.progress {
        projects.extend(
            progress
                .participants
                .iter()
                .map(|participant| participant.project_id.as_str())
                .filter(|id| active_projects.contains(id)),
        );
    }
    let paths = changes
        .map(|changes| -> Result<_> {
            let mut paths = BTreeMap::<&str, BTreeSet<&str>>::new();
            for change in changes {
                if !active_projects.contains(change.project_id.as_str()) {
                    return Err(invalid("变更路径所属工程未登记或已停用")
                        .context("projectId", &change.project_id));
                }
                RelPath::new(&change.path)?;
                projects.insert(&change.project_id);
                paths
                    .entry(&change.project_id)
                    .or_default()
                    .insert(&change.path);
            }
            Ok(paths)
        })
        .transpose()?;
    let query = Query {
        snapshot,
        projects,
        changes: paths,
    };
    let applicable = before.filter(|before| {
        before.spec_id == spec_id
            && before
                .project_ids
                .iter()
                .map(String::as_str)
                .eq(query.projects.iter().copied())
    });
    let mut notices = BTreeSet::new();
    let mut result = Vec::new();
    for spec in snapshot.specs.iter().filter(|spec| {
        spec.record.active && active_projects.contains(spec.record.project_id.as_str())
    }) {
        cancel.check()?;
        let mut items = Vec::new();
        query.collect(spec, &mut items);
        for mut item in items {
            cancel.check()?;
            if item.attention.is_some() {
                let key = notice_id(&item)?;
                if !notices.insert(key.clone()) {
                    continue;
                }
                if let Some(before) = applicable {
                    item.origin = if before.notices.contains(&key) {
                        Origin::Existing
                    } else if !item.changed_paths.is_empty() {
                        Origin::New
                    } else {
                        Origin::Unknown
                    };
                }
            }
            let selected = match &query.changes {
                None => item.attention.is_some(),
                Some(paths) => {
                    !item.changed_paths.is_empty()
                        || (item.attention.is_some()
                            && item.input_paths.is_empty()
                            && paths.contains_key(item.project_id))
                }
            };
            if selected {
                result.push(item);
            }
        }
    }
    result.sort_by(|a, b| {
        (
            &a.project_id,
            &a.material_path,
            &a.title,
            a.stage,
            a.report_id,
        )
            .cmp(&(
                &b.project_id,
                &b.material_path,
                &b.title,
                b.stage,
                b.report_id,
            ))
    });
    Ok(Impact {
        spec_id: &source.record.id,
        read_at: &snapshot.read_at,
        changes_known: changes.is_some(),
        baseline_compared: applicable.is_some(),
        baseline: Baseline {
            spec_id: spec_id.into(),
            project_ids: query.projects.into_iter().map(str::to_owned).collect(),
            notices,
        },
        items: result,
    })
}
