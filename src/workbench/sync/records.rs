//! The Git branch carries only the explicitly shared lifecycle record types.
use crate::{codec, error::Result, model::RelPath};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

use super::{fingerprint, git, projection};
use crate::workbench::{
    checkout::Repository,
    model::SpecView,
    progress::{self, DecisionRecord, ProgressRecords},
    sources,
    sqlite::RecordWrite,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Goal,
    Report,
    ManualDecision,
    AutomaticDecision,
    Cancellation,
    Reopen,
    LateReport,
    Round,
    Resolution,
}

impl Kind {
    fn native(self) -> &'static str {
        match self {
            Self::Goal => "lifecycleGoal",
            Self::Report => "progressEvidence",
            Self::ManualDecision => "progressDecision",
            Self::AutomaticDecision => "automaticProgressDecision",
            Self::Cancellation => "lifecycleGoalCancellation",
            Self::Reopen => "lifecycleGoalReopen",
            Self::LateReport => "historicalProgressReport",
            Self::Round => "lifecycleGoalRound",
            Self::Resolution => "lifecycleSyncResolution",
        }
    }

    fn identity(self, value: &Value) -> Result<&str> {
        field(
            value,
            match self {
                Self::Report
                | Self::ManualDecision
                | Self::AutomaticDecision
                | Self::Resolution => "id",
                Self::LateReport => "reportId",
                _ => "goalVersion",
            },
        )
    }

    fn native_id(self, spec_id: &str, id: &str) -> String {
        match self {
            Self::Goal | Self::Cancellation | Self::Reopen | Self::Round => {
                format!("{spec_id}:{id}")
            }
            _ => id.to_owned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Resolution {
    pub id: String,
    pub spec_id: String,
    pub goal_version: String,
    pub local: String,
    pub remote: String,
    pub selected: String,
    pub decision: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Entry {
    pub kind: Kind,
    pub id: String,
    pub device: String,
    pub record: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub basis: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub needs_local_evidence: bool,
}

impl Entry {
    pub fn key(&self) -> String {
        format!("{}:{}", self.kind.native(), self.id)
    }

    pub fn same_fact(&self, other: &Self) -> bool {
        self.kind == other.kind && self.record == other.record
    }

    pub fn decision(&self) -> Option<DecisionRecord> {
        matches!(self.kind, Kind::ManualDecision | Kind::AutomaticDecision)
            .then(|| serde_json::from_value(self.record.clone()).ok())
            .flatten()
    }

    pub fn info(&self) -> Value {
        let title = match self.kind {
            Kind::Goal => self.record.pointer("/target/label"),
            Kind::Report => self.record.get("summary"),
            Kind::ManualDecision | Kind::AutomaticDecision => self.record.get("decision"),
            Kind::Cancellation => self.record.get("reason"),
            _ => None,
        };
        json!({
            "id": self.id, "kind": self.kind, "device": self.device,
            "title": title, "goalVersion": self.record["goalVersion"],
            "stage": self.record["stage"], "scope": self.record["scope"],
            "evidenceDigest": self.record["evidenceDigest"], "source": self.record["source"],
            "resolvedFrom": if self.kind == Kind::Resolution { json!([self.record["local"], self.record["remote"]]) } else { Value::Null },
            "selected": self.record["selected"], "resultId": self.record["decision"].as_str().filter(|_| self.kind == Kind::Resolution),
            "recordedAt": self.record.get("recordedAt").or_else(|| self.record.get("createdAt")),
            "blocker": self.record["blocker"], "nextAction": self.record["nextAction"],
            "evidence": self.record["evidence"],
            "needsLocalEvidence": self.needs_local_evidence,
        })
    }

    pub fn import(&self, spec_id: &str, mapping: &BTreeMap<String, String>) -> Result<RecordWrite> {
        let mut value = self.record.clone();
        rewrite(&mut value, spec_id, mapping)?;
        Ok(RecordWrite {
            kind: self.kind.native().into(),
            id: self.kind.native_id(spec_id, &self.id),
            payload: Some(serde_json::to_string(&value).map_err(|_| invalid())?),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SharedSpec {
    pub path: String,
    pub aliases: BTreeSet<String>,
    pub projects: BTreeMap<String, Repository>,
    pub current_goal: Option<String>,
    pub records: BTreeMap<String, Entry>,
}

impl SharedSpec {
    pub fn new(path: &str) -> Self {
        Self {
            path: path.into(),
            aliases: BTreeSet::new(),
            projects: BTreeMap::new(),
            current_goal: None,
            records: BTreeMap::new(),
        }
    }

    pub fn matches_path(&self, path: &str) -> bool {
        self.path == path || self.aliases.contains(path)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Ledger {
    schema_version: u32,
    repository: String,
    pub specs: BTreeMap<String, SharedSpec>,
}

fn invalid() -> crate::error::YssError {
    sources::invalid("共享分支记录格式无效，请核对指定分支及发布版本")
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value.get(key).and_then(Value::as_str).ok_or_else(invalid)
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:@-".contains(&byte))
}

pub(super) fn project_key(value: &Repository) -> String {
    fingerprint(value)
}

impl Ledger {
    pub fn new(repository: &str) -> Self {
        Self {
            schema_version: 1,
            repository: repository.into(),
            specs: BTreeMap::new(),
        }
    }

    pub fn decode(bytes: &[u8], repository: &str) -> Result<Self> {
        let ledger: Self = codec::decode_json(
            bytes,
            codec::Limits {
                bytes: git::LIMIT as u64,
                depth: 20,
                nodes: 125_000,
                ..codec::Limits::manifest()
            },
        )
        .map_err(|_| invalid())?;
        if ledger.schema_version != 1 || ledger.repository != repository {
            return Err(sources::invalid("共享分支的版本或仓库身份不匹配"));
        }
        for (id, item) in &ledger.specs {
            validate_spec(id, item)?;
        }
        Ok(ledger)
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        let bytes = serde_json::to_vec(self).map_err(|_| invalid())?;
        Self::decode(&bytes, &self.repository)?;
        Ok(bytes)
    }
}

fn validate_spec(id: &str, spec: &SharedSpec) -> Result<()> {
    if !digest(id)
        || RelPath::new(&spec.path).is_err()
        || unsafe_text(&spec.path)
        || spec
            .aliases
            .iter()
            .any(|path| RelPath::new(path).is_err() || unsafe_text(path))
    {
        return Err(invalid());
    }
    for (key, project) in &spec.projects {
        if key != &project_key(project)
            || unsafe_text(&project.identity)
            || project.identity.len() > 512
            || !project.subpath.is_empty()
                && (unsafe_text(&project.subpath) || RelPath::new(&project.subpath).is_err())
        {
            return Err(invalid());
        }
    }
    let mut raw: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    let mapping = spec
        .projects
        .keys()
        .map(|key| (key.clone(), key.clone()))
        .collect();
    let has_goal = |version: &str| {
        spec.records
            .get(&format!("lifecycleGoal:{version}"))
            .is_some_and(|entry| entry.kind == Kind::Goal)
    };
    let has_manual = |id: &str| {
        spec.records
            .get(&format!("progressDecision:{id}"))
            .is_some_and(|entry| entry.kind == Kind::ManualDecision)
    };
    for (key, entry) in &spec.records {
        if !valid_id(&entry.id)
            || !valid_id(&entry.device)
            || key != &entry.key()
            || entry.id != entry.kind.identity(&entry.record)?
            || field(&entry.record, "specId")? != id
            || !has_goal(field(&entry.record, "goalVersion")?)
            || !clean(&entry.record)
            || entry
                .basis
                .as_ref()
                .is_some_and(|hash| !digest(hash) || entry.decision().is_none())
            || entry.needs_local_evidence && entry.kind != Kind::Report
        {
            return Err(invalid());
        }
        if entry.kind == Kind::Resolution {
            let resolution: Resolution =
                serde_json::from_value(entry.record.clone()).map_err(|_| invalid())?;
            if resolution.local == resolution.remote
                || [
                    resolution.local.as_str(),
                    &resolution.remote,
                    &resolution.decision,
                ]
                .into_iter()
                .any(|id| !has_manual(id))
                || resolution.selected != resolution.local
                    && resolution.selected != resolution.remote
                || resolution.id
                    != fingerprint(&(&resolution.local, &resolution.remote, &resolution.decision))
                || !valid_resolution(&resolution, spec)
            {
                return Err(invalid());
            }
        } else {
            let write = entry.import(id, &mapping)?;
            raw.entry(write.kind)
                .or_default()
                .push((write.id, write.payload.unwrap_or_default()));
        }
    }
    let decoded = ProgressRecords::from_raw(&raw)?;
    if spec.current_goal.as_ref().is_some_and(|id| !has_goal(id))
        || decoded.goals.iter().any(|goal| {
            !digest(&goal.goal_version)
                || !digest(&goal.goal.spec_digest)
                || goal.goal.scope.trim().is_empty()
                || goal
                    .goal
                    .participants
                    .iter()
                    .map(|item| (&item.project_id, item.role))
                    .collect::<BTreeSet<_>>()
                    .len()
                    != goal.goal.participants.len()
        })
        || decoded.reports.iter().any(|item| {
            let report = &item.report;
            report.stage == crate::workbench::model::Stage::Unmarked
                || !digest(&report.spec_digest)
                || progress::is_activity_report(&report.id)
                || report
                    .versions
                    .iter()
                    .map(|item| &item.project_id)
                    .collect::<BTreeSet<_>>()
                    .len()
                    != report.versions.len()
        })
        || decoded.decisions.iter().any(|decision| {
            let input = &decision.confirmation;
            !digest(&input.evidence_digest)
                || !matches!(
                    input.stage,
                    crate::workbench::model::Stage::Spec
                        | crate::workbench::model::Stage::Verification
                        | crate::workbench::model::Stage::Delivery
                )
                || !decoded.goals.iter().any(|goal| {
                    goal.goal_version == input.goal_version && goal.goal.scope == input.scope
                })
        })
        || decoded.late_reports.iter().any(|record| {
            !decoded.reports.iter().any(|report| {
                report.report.id == record.report_id
                    && report.report.goal_version == record.goal_version
            })
        })
        || decoded
            .reopens
            .iter()
            .any(|record| !has_goal(&record.previous_goal_version))
    {
        return Err(invalid());
    }
    Ok(())
}

fn valid_resolution(resolution: &Resolution, spec: &SharedSpec) -> bool {
    let decision = |id| {
        spec.records
            .get(&format!("progressDecision:{id}"))
            .and_then(Entry::decision)
    };
    let (Some(local), Some(remote), Some(selected), Some(new)) = (
        decision(&resolution.local),
        decision(&resolution.remote),
        decision(&resolution.selected),
        decision(&resolution.decision),
    ) else {
        return false;
    };
    projection::opposing(&local, &remote)
        && new.confirmation.decision == selected.confirmation.decision
        && new.confirmation.goal_version == resolution.goal_version
        && new.confirmation.goal_version == selected.confirmation.goal_version
        && new.confirmation.stage == selected.confirmation.stage
        && new.confirmation.scope == selected.confirmation.scope
}

pub(super) fn selection(spec_id: &str, version: &str) -> RecordWrite {
    RecordWrite {
        kind: "currentLifecycleGoal".into(),
        id: spec_id.into(),
        payload: Some(
            json!({"schemaVersion":1,"specId":spec_id,"goalVersion":version}).to_string(),
        ),
    }
}

fn translation(map: &BTreeMap<String, String>, value: &mut Value) -> Result<()> {
    if !value.is_null() {
        let id = value.as_str().ok_or_else(invalid)?;
        *value = Value::String(
            map.get(id)
                .ok_or_else(|| sources::invalid("请先登记并核对本轮参与工程的 Git 仓库绑定"))?
                .clone(),
        );
    }
    Ok(())
}

fn rewrite(value: &mut Value, spec_id: &str, mapping: &BTreeMap<String, String>) -> Result<()> {
    value["specId"] = Value::String(spec_id.into());
    if let Some(id) = value.get_mut("projectId") {
        translation(mapping, id)?;
    }
    for field in ["participants", "versions", "inputPaths", "checkedInputs"] {
        if let Some(items) = value.get_mut(field).and_then(Value::as_array_mut) {
            for item in items {
                translation(mapping, &mut item["projectId"])?;
            }
        }
    }
    Ok(())
}

pub(super) fn web_reference(text: &str) -> bool {
    reqwest::Url::parse(text).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
    })
}

pub(super) fn unsafe_text(text: &str) -> bool {
    if text.len() > 16384
        || text
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\t' | '\r'))
    {
        return true;
    }
    let lower = text.to_ascii_lowercase();
    if [
        "-----begin ",
        "bearer ",
        "password=",
        "passwd=",
        "secret=",
        "token=",
        "api_key=",
        "authorization:",
        "ghp_",
        "github_pat_",
        "glpat-",
        "%userprofile%",
        "$home",
        "file:",
        "~/",
        r"\\",
        "/users/",
        "/home/",
        "/tmp/",
        "/private/",
        "/var/",
        "/mnt/",
        "/etc/",
        "/opt/",
        "/volumes/",
        ".workbench-",
        "pi-session",
        "session://",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern))
    {
        return true;
    }
    text.split(|ch: char| ch.is_whitespace() || "(\"'“”‘’<>{}[]，。；：、|=`".contains(ch))
        .any(|token| {
            let token = token.trim_end_matches([',', ';', '.']);
            let part = token.as_bytes();
            token.starts_with('/')
                || token.starts_with('\\')
                || part.len() >= 3
                    && part[0].is_ascii_alphabetic()
                    && part[1] == b':'
                    && matches!(part[2], b'/' | b'\\')
                || token.contains("://") && !web_reference(token)
        })
}

fn clean(value: &Value) -> bool {
    match value {
        Value::String(text) => !unsafe_text(text),
        Value::Array(items) => items.iter().all(clean),
        Value::Object(items) => items.values().all(clean),
        _ => true,
    }
}

pub(super) struct Export {
    pub spec: SharedSpec,
    pub held: Vec<Value>,
    pub selected_held: bool,
}

struct Exporter<'a> {
    value: Export,
    spec_id: &'a str,
    device: &'a str,
    mapping: &'a BTreeMap<String, String>,
}

impl Exporter<'_> {
    fn entry(
        &mut self,
        kind: Kind,
        value: impl Serialize,
        basis: Option<String>,
        mut needs_local: bool,
    ) -> Result<()> {
        let mut record = serde_json::to_value(value).map_err(|_| invalid())?;
        let id = kind.identity(&record)?.to_owned();
        if kind == Kind::Report {
            for key in ["summary", "blocker", "nextAction"] {
                if record[key].as_str().is_some_and(unsafe_text) {
                    record[key] = json!("原说明包含本机材料，请在来源设备查阅");
                }
            }
            if let Some(items) = record["evidence"].as_array_mut() {
                let before = items.len();
                items.retain(clean);
                needs_local |= items.len() != before;
            }
        }
        if kind == Kind::LateReport && !clean(&record["inputLimitations"]) {
            record["inputLimitations"] = json!(["原检查输入请在来源设备核对"]);
        }
        if kind == Kind::Cancellation && !clean(&record) {
            record["reason"] = json!("原取消原因请在来源设备查阅");
            record
                .as_object_mut()
                .expect("cancellation object")
                .remove("source");
        }
        let transferable = valid_id(&id)
            && clean(&record)
            && rewrite(&mut record, self.spec_id, self.mapping).is_ok();
        let dependencies_ok = kind == Kind::Goal
            || self
                .value
                .spec
                .records
                .contains_key(&format!("lifecycleGoal:{}", field(&record, "goalVersion")?));
        if !transferable || !dependencies_ok {
            self.value.held.push(json!({"id": fingerprint(&id), "kind": kind, "reason":"包含本机内容或缺少可核对的工程及目标绑定"}));
            return Ok(());
        }
        let entry = Entry {
            kind,
            id,
            device: self.device.into(),
            record,
            basis,
            needs_local_evidence: needs_local,
        };
        self.value.spec.records.insert(entry.key(), entry);
        Ok(())
    }
}

pub(super) struct Source<'a> {
    pub stable_id: &'a str,
    pub path: &'a str,
    pub device: &'a str,
}

pub(super) fn ambiguous_projects(
    goal: &progress::GoalRecord,
    primary: &str,
    mapping: &BTreeMap<String, String>,
) -> bool {
    let distinct = std::iter::once(primary)
        .chain(
            goal.goal
                .participants
                .iter()
                .map(|item| item.project_id.as_str()),
        )
        .collect::<BTreeSet<_>>();
    let mut repositories = BTreeSet::new();
    distinct
        .into_iter()
        .filter_map(|id| mapping.get(id))
        .any(|key| !repositories.insert(key))
}

pub(super) fn export(
    native: &ProgressRecords,
    spec: &SpecView,
    source: Source<'_>,
    mapping: &BTreeMap<String, String>,
    repositories: &BTreeMap<String, Repository>,
    resolutions: Vec<Resolution>,
) -> Result<Export> {
    let id = spec.record.id.as_str();
    let mut export = Exporter {
        value: Export {
            spec: SharedSpec::new(source.path),
            held: Vec::new(),
            selected_held: false,
        },
        spec_id: source.stable_id,
        device: source.device,
        mapping,
    };
    export.value.spec.projects = repositories.clone();
    for goal in native.goals.iter().filter(|goal| goal.goal.spec_id == id) {
        if ambiguous_projects(goal, &spec.record.project_id, mapping) {
            export
                .value
                .held
                .push(json!({"id":goal.goal_version, "kind":Kind::Goal,
                "reason":"多个工程登记指向同一仓库位置，请核对参与工程"}));
            continue;
        }
        export.entry(Kind::Goal, goal, None, false)?;
        export.entry(
            Kind::Round,
            json!({"schemaVersion":1, "specId":id, "goalVersion":goal.goal_version,
            "roundId":progress::goal_round_id(native, goal)}),
            None,
            false,
        )?;
    }
    for report in native
        .reports
        .iter()
        .filter(|item| item.report.spec_id == id && !progress::is_activity_report(&item.report.id))
    {
        let local_only = report.report.evidence.iter().any(|item| {
            matches!(item.kind, progress::EvidenceKind::Environment)
                || matches!(
                    item.kind,
                    progress::EvidenceKind::Command | progress::EvidenceKind::Test
                ) && !web_reference(&item.reference)
                    && report.report.input_paths.is_empty()
        });
        export.entry(Kind::Report, report, None, local_only)?;
    }
    for decision in native
        .decisions
        .iter()
        .filter(|item| item.confirmation.spec_id == id)
    {
        let kind = if decision.origin == progress::DecisionOrigin::Automatic {
            Kind::AutomaticDecision
        } else {
            Kind::ManualDecision
        };
        export.entry(
            kind,
            decision,
            projection::basis_for(native, spec, decision),
            false,
        )?;
    }
    for cancellation in native
        .cancellations
        .iter()
        .filter(|item| item.spec_id == id)
    {
        export.entry(Kind::Cancellation, cancellation, None, false)?;
    }
    for reopen in native.reopens.iter().filter(|item| item.spec_id == id) {
        export.entry(Kind::Reopen, reopen, None, false)?;
    }
    for report in native.late_reports.iter().filter(|item| item.spec_id == id) {
        if export
            .value
            .spec
            .records
            .contains_key(&format!("progressEvidence:{}", report.report_id))
        {
            export.entry(Kind::LateReport, report, None, false)?;
        }
    }
    for resolution in resolutions {
        export.entry(Kind::Resolution, resolution, None, false)?;
    }
    if let Some(selected) = progress::goal(native, id) {
        if export
            .value
            .spec
            .records
            .contains_key(&format!("lifecycleGoal:{}", selected.goal_version))
        {
            export.value.spec.current_goal = Some(selected.goal_version.clone());
        } else {
            export.value.selected_held = true;
        }
    }
    Ok(export.value)
}

pub(super) fn resolution_kind() -> &'static str {
    Kind::Resolution.native()
}
