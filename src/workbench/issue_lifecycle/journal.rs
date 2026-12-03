//! The Issue owns the ordered journal. A proposal only takes effect after native
//! state has been read back and acknowledged on the same Issue.
use super::{changed, conflict, hash, plan::Plan};
use crate::{
    cancel::Cancellation,
    error::Result,
    workbench::{
        issues::provider::lifecycle::{Connection, Issue, IssueKey, IssueState, Note},
        merge_requests::Platform,
        model::{Stage, Status},
        progress::{
            DeliveryTargetKind, EvidenceKind, EvidenceOutcome, Progress, ProgressCompletion,
            Validity,
        },
    },
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const MARKER: &str = "<!-- yss-spec-lifecycle/v1 ";
const MAX_ENTRY: usize = 12_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Source {
    pub repository: String,
    pub path: String,
    pub digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Scope {
    pub source: Source,
    pub adopted: String,
    pub round: String,
    pub goal: String,
    pub target: DeliveryTargetKind,
    pub target_reference: Option<String>,
    pub acceptance: Vec<String>,
    pub previous: Option<IssueKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<Plan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requirement_version: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<Stage, String>,
}

impl Scope {
    pub(super) fn same_round(&self, other: &Self) -> bool {
        self.round == other.round && self.source == other.source && self.adopted == other.adopted
    }

    fn accepts(&self, next: &Self, decision: Decision) -> bool {
        if self == next {
            return true;
        }
        if !self.same_round(next) {
            return false;
        }
        let mut adjusted = next.clone();
        match (self.plan.as_ref(), adjusted.plan.as_mut(), decision) {
            (Some(prior), Some(plan), Decision::Plan) => plan.steps.clone_from(&prior.steps),
            (Some(prior), Some(plan), Decision::Target)
                if self.target == DeliveryTargetKind::Pending
                    && next.target != DeliveryTargetKind::Pending =>
            {
                adjusted.goal.clone_from(&self.goal);
                adjusted.target = self.target;
                adjusted.target_reference.clone_from(&self.target_reference);
                plan.target_label.clone_from(&prior.target_label);
            }
            _ => return false,
        }
        self == &adjusted
    }

    pub fn observed_labels(&self, issue: &Issue) -> Vec<String> {
        self.labels
            .values()
            .filter(|label| {
                issue
                    .labels
                    .iter()
                    .any(|actual| actual.eq_ignore_ascii_case(label))
            })
            .cloned()
            .collect()
    }

    pub fn expected_labels(&self, outcome: &Outcome) -> Vec<String> {
        self.labels
            .get(&outcome.primary_stage)
            .cloned()
            .into_iter()
            .collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum State {
    Todo,
    Doing,
    AwaitingAcceptance,
    Done,
    Canceled,
}

impl State {
    pub(super) fn open_progress(self) -> u8 {
        match self {
            Self::Todo => 0,
            Self::Doing => 1,
            Self::AwaitingAcceptance => 2,
            Self::Done | Self::Canceled => 3,
        }
    }

    pub(super) fn native(self, platform: Platform) -> IssueState {
        let open = !matches!(self, Self::Done | Self::Canceled);
        let close_reason = match (platform, self) {
            (Platform::Github, Self::Done) => Some("completed".into()),
            (Platform::Github, Self::Canceled) => Some("not_planned".into()),
            _ => None,
        };
        IssueState { open, close_reason }
    }

    pub(super) fn local(self) -> Status {
        match self {
            Self::Todo => Status::Todo,
            Self::Doing | Self::AwaitingAcceptance => Status::Doing,
            Self::Done => Status::Done,
            Self::Canceled => Status::Canceled,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Todo => "待办",
            Self::Doing => "进行中",
            Self::AwaitingAcceptance => "待验收",
            Self::Done => "已完成",
            Self::Canceled => "已取消",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StageFact {
    pub stage: Stage,
    pub applicable: bool,
    pub progress: Progress,
    pub validity: Validity,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub evidence: Vec<EvidenceReference>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub verified: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct EvidenceReference {
    pub kind: EvidenceKind,
    pub fingerprint: String,
    pub outcome: Option<EvidenceOutcome>,
    pub reference: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct StepFact {
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub next_action: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub blocker: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub prerequisites_pending: bool,
    pub progress: Progress,
    pub validity: Validity,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub evidence: Vec<EvidenceReference>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Outcome {
    pub state: State,
    pub evidence: String,
    pub primary_stage: Stage,
    pub completion: ProgressCompletion,
    pub stages: Vec<StageFact>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<StepFact>,
    pub verified_at: Option<String>,
    // Manual rejection is a round constraint. Evidence refreshes don't clear it.
    pub rejected: Vec<Stage>,
    pub automatic_close: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Decision {
    Bind,
    Verify,
    Accept,
    Reject,
    Cancel,
    Restore,
    Correct,
    Continue,
    Target,
    Plan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Proposal {
    pub operation: String,
    pub parent: Option<u64>,
    pub issue: IssueKey,
    pub author: u64,
    pub before: IssueState,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub before_labels: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_material: Option<String>,
    pub scope: Scope,
    pub outcome: Outcome,
    pub decision: Decision,
    pub reason: Option<String>,
    pub successor: Option<IssueKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replaces: Option<u64>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Entry {
    Proposed(Box<Proposal>),
    Confirmed(Confirmation),
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Confirmation {
    issue: IssueKey,
    proposal: u64,
    author: u64,
    native: IssueState,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    labels: Vec<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Event {
    pub id: u64,
    pub recorded_at: String,
    pub proposal: Proposal,
    pub version: Option<u64>,
}

#[derive(Default)]
pub(super) struct Journal {
    pub confirmed: Vec<Event>,
    pub pending: Option<Event>,
    operations: BTreeMap<String, (String, u64)>,
}

impl Journal {
    pub fn current(&self) -> Option<&Event> {
        self.confirmed.last()
    }

    pub fn version(&self) -> Option<u64> {
        self.current().and_then(|event| event.version)
    }

    pub fn settled(&self, operation: &str) -> bool {
        self.operations.contains_key(operation)
            && self
                .pending
                .as_ref()
                .is_none_or(|pending| pending.proposal.operation != operation)
    }

    pub fn matching(&self, proposal: &Proposal) -> Result<Option<&Event>> {
        let Some((fingerprint, id)) = self.operations.get(&proposal.operation) else {
            return Ok(None);
        };
        if fingerprint != &hash(proposal)? {
            return Err(conflict("该操作标识已用于不同的工单输入"));
        }
        self.confirmed
            .iter()
            .chain(&self.pending)
            .find(|event| event.id == *id)
            .map(Some)
            .ok_or_else(|| {
                changed("工单已有更新的决定，本次原输入仍保留")
                    .context("issueLifecycleSuperseded", true)
            })
    }

    fn accept(&mut self, note: &Note, entry: Entry, issue: &Issue) -> Result<()> {
        match entry {
            Entry::Proposed(proposal) => {
                if proposal.issue != issue.key || proposal.author != note.author.id {
                    return Ok(());
                }
                let fingerprint = hash(&proposal)?;
                if let Some((previous, _)) = self.operations.get(&proposal.operation) {
                    if previous != &fingerprint {
                        return Err(conflict("工单出现同一操作标识的不同输入，请核对活动记录"));
                    }
                    return Ok(());
                }
                self.operations
                    .insert(proposal.operation.clone(), (fingerprint, note.id));
                if proposal.parent != self.version() {
                    return Ok(());
                }
                match (self.pending.as_ref(), proposal.replaces) {
                    (None, None) => {}
                    (Some(pending), Some(id))
                        if id == pending.id
                            && proposal.decision == Decision::Restore
                            && self.current().is_some_and(|current| {
                                current.proposal.outcome == proposal.outcome
                            }) => {}
                    _ => return Ok(()),
                }
                match self.current() {
                    Some(current)
                        if !current
                            .proposal
                            .scope
                            .accepts(&proposal.scope, proposal.decision)
                            || proposal.decision == Decision::Bind
                            || (current.proposal.successor.is_some()
                                && current.proposal.successor != proposal.successor) =>
                    {
                        return Ok(());
                    }
                    None if proposal.decision != Decision::Bind => return Ok(()),
                    _ => {}
                }
                self.pending = Some(Event {
                    id: note.id,
                    recorded_at: note.created_at.clone(),
                    proposal: *proposal,
                    version: None,
                });
            }
            Entry::Confirmed(confirmation) => {
                let Some(pending) = &self.pending else {
                    return Ok(());
                };
                if confirmation.issue != issue.key
                    || confirmation.proposal != pending.id
                    || confirmation.author != note.author.id
                    || confirmation.native
                        != pending.proposal.outcome.state.native(issue.key.platform)
                    || confirmation.labels
                        != pending
                            .proposal
                            .scope
                            .expected_labels(&pending.proposal.outcome)
                {
                    return Ok(());
                }
                let mut completed = self.pending.take().expect("proposal checked above");
                completed.version = Some(note.id);
                self.confirmed.push(completed);
            }
        }
        Ok(())
    }
}

pub(super) fn read(
    connection: &Connection,
    issue: &Issue,
    cancel: &Cancellation,
) -> Result<Journal> {
    let notes = connection.notes(issue, MARKER, cancel)?;
    let mut journal = Journal::default();
    let mut permitted = BTreeMap::new();
    for note in notes {
        let Some((payload, _)) = note
            .body
            .strip_prefix(MARKER)
            .and_then(|body| body.split_once(" -->"))
            .filter(|(payload, _)| payload.len() <= MAX_ENTRY)
        else {
            continue;
        };
        let Ok(entry) = serde_json::from_str::<Entry>(payload) else {
            continue;
        };
        let can_manage = match permitted.get(&note.author.id) {
            Some(value) => *value,
            None => {
                let value = connection.can_manage(&note.author, cancel)?;
                permitted.insert(note.author.id, value);
                value
            }
        };
        if !can_manage {
            continue;
        }
        if note.edited {
            return Err(conflict("已核对的工单记录发生编辑，请在原站核对"));
        }
        journal.accept(&note, entry, issue)?;
    }
    connection.check_actor(cancel)?;
    Ok(journal)
}

fn body(entry: &Entry, summary: &str) -> Result<String> {
    let payload = serde_json::to_string(entry)
        .map_err(|_| conflict("无法编码工单生命周期记录"))?
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace("--", "\\u002d\\u002d");
    if payload.len() > MAX_ENTRY {
        return Err(conflict("本轮可共享的工单记录超过限制"));
    }
    Ok(format!("{MARKER}{payload} -->\n{summary}"))
}

pub(super) fn propose(
    connection: &Connection,
    issue: &Issue,
    proposal: &Proposal,
    cancel: &Cancellation,
) -> Result<()> {
    let summary = format!(
        "YSS Spec 生命周期 · {}（待回读）",
        proposal.outcome.state.label()
    );
    let body = body(&Entry::Proposed(Box::new(proposal.clone())), &summary)?;
    connection.append(issue, &body, cancel)?;
    Ok(())
}

pub(super) fn confirm(
    connection: &Connection,
    issue: &Issue,
    event: &Event,
    cancel: &Cancellation,
) -> Result<()> {
    let mut summary = format!(
        "YSS Spec 生命周期 · {}（已核对）",
        event.proposal.outcome.state.label()
    );
    if let Some(plan) = &event.proposal.scope.plan {
        if event.proposal.scope.target == DeliveryTargetKind::Pending {
            summary.push_str("\n\n完成终点待明确");
        } else {
            summary.push_str(&format!("\n\n完成终点 · {}", plan.target_label));
        }
        for step in &plan.steps {
            let fact = event
                .proposal
                .outcome
                .steps
                .iter()
                .find(|fact| fact.id == step.id);
            let label = match fact.map(|fact| (fact.progress, fact.validity)) {
                Some((Progress::Done, Validity::Current)) => "已核实",
                Some((_, Validity::NeedsReview | Validity::NeedsSync)) => "需复核",
                Some((Progress::Doing, _)) => "进行中",
                Some((Progress::Blocked, _)) => "受阻",
                _ => "待核实",
            };
            summary.push_str(&format!("\n- {} · {label}", step.title));
            if !step.acceptance_refs.is_empty() {
                summary.push_str(&format!(" · {}", step.acceptance_refs.join("、")));
            }
            if let Some(fact) = fact {
                if !fact.blocker.is_empty() {
                    summary.push_str(&format!("\n  - 受阻 · {}", fact.blocker));
                }
                if !fact.next_action.is_empty() {
                    summary.push_str(&format!("\n  - 下一步 · {}", fact.next_action));
                }
                for reference in fact
                    .evidence
                    .iter()
                    .filter_map(|evidence| evidence.reference.as_deref())
                {
                    summary.push_str(&format!("\n  - 凭据 · {reference}"));
                }
            }
        }
    }
    let body = body(
        &Entry::Confirmed(Confirmation {
            issue: issue.key.clone(),
            proposal: event.id,
            author: connection.actor.id,
            native: issue.state.clone(),
            labels: event.proposal.scope.observed_labels(issue),
        }),
        &summary,
    )?;
    connection.append(issue, &body, cancel)?;
    Ok(())
}
