use super::*;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceRule {
    fingerprint: String,
    signoff: bool,
}

/// Read stable AC declarations from headings, table rows and acceptance lists.
pub(in crate::workbench) fn source_rules(source: &str) -> BTreeMap<String, AcceptanceRule> {
    source_declarations(source)
        .into_iter()
        .map(|(id, text)| {
            // A separate sign-off scenario tests the rule without requiring sign-off of the case itself.
            let lower = text
                .split_inclusive(['。', '；', '！', '？', '|', '\n'])
                .filter(|clause| !clause.trim_start().starts_with("另指定该项"))
                .collect::<String>()
                .to_ascii_lowercase();
            let mentions_signoff = [
                "亲自签收",
                "签收后才",
                "签收后方",
                "签收后才能",
                "必须签收",
                "待业务方签收",
                "待负责人签收",
                "业务签收后",
                "by business sign-off",
                "requires sign-off",
                "requires signoff",
                "sign-off required",
            ]
            .iter()
            .any(|word| lower.contains(word))
                || (lower.contains("签收")
                    && ["须由", "必须由", "需由", "要求由"]
                        .iter()
                        .any(|word| lower.contains(word)));
            let optional = [
                "无需签收",
                "无须签收",
                "不要求签收",
                "无需人工验收",
                "sign-off is optional",
            ]
            .iter()
            .any(|word| lower.contains(word));
            (
                id,
                AcceptanceRule {
                    fingerprint: digest(&text),
                    signoff: mentions_signoff && !optional,
                },
            )
        })
        .collect()
}

pub(in crate::workbench) fn source_declarations(source: &str) -> BTreeMap<String, String> {
    let mut declarations: BTreeMap<String, String> = BTreeMap::new();
    let mut fence: Option<(char, usize)> = None;
    let mut in_comment = false;
    let mut acceptance_depth = None;
    let mut current_heading = None;
    for line in source.lines() {
        let mut line = line.trim();
        if in_comment {
            let Some((_, rest)) = line.split_once("-->") else {
                continue;
            };
            in_comment = false;
            line = rest.trim_start();
        }
        if let Some(marker @ ('`' | '~')) = line.chars().next() {
            let count = line.chars().take_while(|c| *c == marker).count();
            if count >= 3 {
                if let Some((open_marker, open_count)) = fence {
                    if marker == open_marker
                        && count >= open_count
                        && line[count..].trim().is_empty()
                    {
                        fence = None;
                    }
                } else {
                    fence = Some((marker, count));
                }
                continue;
            }
        }
        if fence.is_some() {
            continue;
        }
        if let Some((visible, rest)) = line.split_once("<!--") {
            in_comment = !rest.contains("-->");
            line = visible.trim_end();
        }
        let heading_depth = line.bytes().take_while(|byte| *byte == b'#').count();
        let declaration = if heading_depth > 0 {
            let heading = line[heading_depth..].trim();
            let lower = heading.to_ascii_lowercase();
            if heading.starts_with("验收")
                || heading.starts_with("业务验收")
                || lower.starts_with("acceptance")
            {
                acceptance_depth = Some(heading_depth);
            } else if acceptance_depth.is_some_and(|depth| heading_depth <= depth) {
                acceptance_depth = None;
            }
            current_heading = id_at_start(heading);
            heading
        } else if let Some(row) = line.strip_prefix('|') {
            row.split('|').next().unwrap_or_default().trim()
        } else if acceptance_depth.is_some() {
            let item = line
                .strip_prefix("- ")
                .or_else(|| line.strip_prefix("* "))
                .or_else(|| line.strip_prefix("+ "))
                .or_else(|| {
                    let (number, item) = line.split_once(". ").or_else(|| line.split_once(") "))?;
                    number
                        .bytes()
                        .all(|byte| byte.is_ascii_digit())
                        .then_some(item)
                })
                .unwrap_or_default();
            item.strip_prefix("[ ] ")
                .or_else(|| item.strip_prefix("[x] "))
                .or_else(|| item.strip_prefix("[X] "))
                .unwrap_or(item)
        } else {
            ""
        };
        if let Some(id) = id_at_start(declaration).or(current_heading)
            && !line.is_empty()
        {
            let rule = declarations.entry(id.to_owned()).or_default();
            rule.push_str(line);
            rule.push('\n');
        }
    }
    declarations
}

fn id_at_start(value: &str) -> Option<&str> {
    let value = value.trim_start_matches(['`', '*']);
    let suffix = value.strip_prefix("AC-")?;
    let length = suffix
        .bytes()
        .take_while(|byte| byte.is_ascii_alphanumeric() || *byte == b'-')
        .count();
    let id = value.get(..3 + length)?;
    (length > 0 && length <= 48 && id.as_bytes().last()?.is_ascii_alphanumeric()).then_some(id)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AcceptanceStatus {
    Missing,
    PendingSignoff,
    Passed,
    Failed,
    Rejected,
    PendingReview,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceRejection {
    pub decision_id: String,
    pub goal_version: String,
    pub recorded_at: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceItem {
    pub reference: String,
    pub status: AcceptanceStatus,
    pub report_id: Option<String>,
    pub observed_at: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub failure_report_ids: BTreeSet<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signed_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejection: Option<AcceptanceRejection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceCoverage {
    pub passed: usize,
    pub total: Option<usize>,
    pub adopted_source_current: bool,
    pub items: Vec<AcceptanceItem>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pending_adoption: Vec<String>,
}

impl AcceptanceCoverage {
    pub(super) fn complete(&self) -> bool {
        self.adopted_source_current && self.total == Some(self.passed)
    }

    pub(super) fn next_action(&self) -> String {
        if self.total.is_none() || !self.adopted_source_current {
            return "覆盖待核对，请定位本轮采用的验收条款及来源版本".into();
        }
        let refs: Vec<_> = self
            .items
            .iter()
            .filter(|item| item.status != AcceptanceStatus::Passed)
            .map(|item| item.reference.as_str())
            .collect();
        format!("核对有待处理事项的验收项：{}", refs.join("、"))
    }
}

fn acceptance_stage(stage: Stage) -> bool {
    matches!(
        stage,
        Stage::Implementation | Stage::Verification | Stage::Delivery
    )
}

fn current_source(spec: &SpecView, goal: &GoalRecord) -> bool {
    spec.source_health == SourceHealth::Available
        && spec.content.artifact_digest.as_deref() == Some(goal.goal.spec_digest.as_str())
}

fn rules<'a>(
    spec: &'a SpecView,
    goal: &'a GoalRecord,
) -> Option<&'a BTreeMap<String, AcceptanceRule>> {
    goal.adopted_acceptance
        .as_ref()
        .or_else(|| current_source(spec, goal).then_some(&spec.source_acceptance_rules))
}

fn goal_refs<'a>(spec: &'a SpecView, goal: &'a GoalRecord) -> BTreeSet<&'a str> {
    let rules = rules(spec, goal);
    if let Some(rules) = rules.filter(|rules| !rules.is_empty()) {
        return rules.keys().map(String::as_str).collect();
    }
    goal.goal
        .acceptance_refs
        .iter()
        .chain(
            goal.goal
                .steps
                .iter()
                .filter(|step| acceptance_stage(step.stage))
                .flat_map(|step| &step.acceptance_refs),
        )
        .map(String::as_str)
        .filter(|value| {
            !value.contains("://") && !value.starts_with("step:") && !value.starts_with("report:")
        })
        .collect()
}

pub(super) fn compatible_goal(previous: &GoalRecord, current: &GoalRecord) -> bool {
    previous.goal.scope == current.goal.scope
        && (previous.goal.target.kind == DeliveryTargetKind::Pending
            || previous.goal.target.kind == current.goal.target.kind
                && previous.goal.target.reference == current.goal.target.reference)
        && previous
            .goal
            .participants
            .iter()
            .map(|p| (&p.project_id, p.role))
            .collect::<BTreeSet<_>>()
            == current
                .goal
                .participants
                .iter()
                .map(|p| (&p.project_id, p.role))
                .collect()
}

fn same_rule(
    spec: &SpecView,
    previous: &GoalRecord,
    current: &GoalRecord,
    reference: &str,
) -> bool {
    previous.goal.spec_digest == current.goal.spec_digest
        || rules(spec, previous)
            .zip(rules(spec, current))
            .is_some_and(|(old, now)| {
                old.get(reference)
                    .is_some_and(|rule| Some(rule) == now.get(reference))
            })
}

fn verification_conditions<'a>(
    goal: &'a GoalRecord,
    reference: &str,
    spec_project: &'a str,
) -> (BTreeSet<&'a str>, BTreeSet<&'a str>) {
    let mut projects = BTreeSet::new();
    let mut prerequisites = BTreeSet::new();
    for step in goal.goal.steps.iter().filter(|step| {
        step.stage == Stage::Verification && step.acceptance_refs.iter().any(|r| r == reference)
    }) {
        projects.insert(step.project_id.as_deref().unwrap_or(spec_project));
        prerequisites.extend(step.depends_on.iter().map(String::as_str));
    }
    if projects.is_empty() {
        projects.extend(
            goal.goal
                .participants
                .iter()
                .filter(|item| item.role != ParticipantRole::Spec)
                .map(|item| item.project_id.as_str()),
        );
        if projects.is_empty() {
            projects.insert(spec_project);
        }
    }
    (projects, prerequisites)
}

fn same_acceptance_conditions(
    spec: &SpecView,
    previous: &GoalRecord,
    current: &GoalRecord,
    reference: &str,
) -> bool {
    let project = spec.record.project_id.as_str();
    let signoff = |goal: &GoalRecord| goal.goal.acceptance_signoffs.iter().any(|r| r == reference);
    compatible_goal(previous, current)
        && same_rule(spec, previous, current, reference)
        && signoff(previous) == signoff(current)
        && verification_conditions(previous, reference, project)
            == verification_conditions(current, reference, project)
}

fn scoped_decisions<'a>(
    records: &'a ProgressRecords,
    spec: &SpecView,
    goal: &GoalRecord,
    reference: &str,
) -> (Option<&'a DecisionRecord>, Option<&'a DecisionRecord>) {
    let mut applicable: Option<&DecisionRecord> = None;
    let mut latest: Option<&DecisionRecord> = None;
    for decision in records.decisions.iter().filter(|decision| {
        let input = &decision.confirmation;
        decision.origin == DecisionOrigin::Manual
            && input.spec_id == goal.goal.spec_id
            && input.stage == Stage::Verification
            && input.acceptance_refs.iter().any(|value| value == reference)
    }) {
        let Some(previous) = records.goals.iter().find(|previous| {
            previous.goal.spec_id == goal.goal.spec_id
                && previous.goal_version == decision.confirmation.goal_version
                && same_round(records, goal, &previous.goal_version)
        }) else {
            continue;
        };
        if latest.is_none_or(|other| decision_order(other) < decision_order(decision)) {
            latest = Some(decision);
        }
        if applicable.is_none_or(|other| decision_order(other) < decision_order(decision))
            && same_acceptance_conditions(spec, previous, goal, reference)
        {
            applicable = Some(decision);
        }
    }
    (applicable, latest)
}

fn applicable_report<'a>(
    records: &'a ProgressRecords,
    goal: &'a GoalRecord,
    record: &ReportRecord,
) -> Option<&'a GoalRecord> {
    let report = &record.report;
    if report.spec_id != goal.goal.spec_id
        || !acceptance_stage(report.stage)
        || report.targeted_review.is_some()
        || is_activity_report(&report.id)
        || is_late_report(records, record)
        || report.validity != Validity::Current
        || !same_round(records, goal, &report.goal_version)
    {
        return None;
    }
    records.goals.iter().find(|previous| {
        previous.goal.spec_id == report.spec_id
            && previous.goal_version == report.goal_version
            && previous.goal.spec_digest == report.spec_digest
            && compatible_goal(previous, goal)
    })
}

fn result_kind(evidence: &Evidence) -> bool {
    matches!(
        evidence.kind,
        EvidenceKind::Test | EvidenceKind::Command | EvidenceKind::Acceptance
    )
}

fn has_replay(evidence: &Evidence) -> bool {
    evidence
        .replay
        .as_ref()
        .is_some_and(|text| !text.trim().is_empty())
}

fn web_result(reference: &str) -> bool {
    reqwest::Url::parse(reference).is_ok_and(|url| {
        matches!(url.scheme(), "https" | "http")
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

pub(super) fn check_evidence(
    snapshot: &Snapshot,
    report: &ProgressReportInput,
    spec: &SpecView,
) -> BTreeSet<String> {
    let project = report
        .project_id
        .as_deref()
        .unwrap_or(&spec.record.project_id);
    let Some(root) = snapshot
        .projects
        .iter()
        .find(|p| p.record.id == project)
        .and_then(|p| Root::open(Path::new(&p.record.root_path)).ok())
    else {
        return BTreeSet::new();
    };
    report
        .evidence
        .iter()
        .filter(|item| {
            result_kind(item)
                && !item.acceptance_refs.is_empty()
                && !has_replay(item)
                && !web_result(&item.reference)
                && id_at_start(&item.reference).is_none()
        })
        .filter_map(|item| {
            let path = RelPath::new(&item.reference).ok()?;
            let contents = root.read_checked(&path, 4 * 1024 * 1024).ok()?;
            (!contents.bytes.is_empty()).then(|| item.reference.clone())
        })
        .collect()
}

fn proof_refs<'a>(
    record: &'a ReportRecord,
    evidence: &'a Evidence,
) -> impl Iterator<Item = &'a str> {
    let replay = has_replay(evidence);
    let result =
        web_result(&evidence.reference) || record.checked_evidence.contains(&evidence.reference);
    replay
        .then_some(evidence.reference.as_str())
        .into_iter()
        .chain(
            evidence
                .acceptance_refs
                .iter()
                .map(String::as_str)
                .filter(move |_| replay || result),
        )
}

fn position(record: &ReportRecord) -> ((Option<OffsetDateTime>, &str), &str) {
    (ordered_time(&record.recorded_at), &record.report.id)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FailureDisposition {
    Repaired,
    Inapplicable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FailureResolution {
    pub report_id: String,
    pub disposition: FailureDisposition,
    pub reason: String,
}

#[derive(Default)]
struct Observations<'a> {
    passed: BTreeMap<&'a str, &'a ReportRecord>,
    failed: Vec<(&'a ReportRecord, &'a Evidence)>,
    resolutions: Vec<(&'a ReportRecord, &'a Evidence)>,
}

fn repaired(
    failed: &ProgressReportInput,
    failure: &Evidence,
    candidate: &ProgressReportInput,
    replay: &Evidence,
) -> bool {
    replay.outcome == Some(EvidenceOutcome::Passed)
        && has_replay(replay)
        && (failure.replay == replay.replay
            || !has_replay(failure) && failure.reference == replay.reference)
        && failed.versions.iter().any(|old| {
            candidate
                .versions
                .iter()
                .find(|version| version.project_id == old.project_id)
                .is_some_and(|new| !equivalent_versions(old, new))
        })
}

fn resolved(
    records: &ProgressRecords,
    observations: &Observations<'_>,
    failed: &ReportRecord,
    evidence: &Evidence,
) -> bool {
    let back_at_original = !failed.report.versions.is_empty()
        && failed.report.versions.iter().all(|old| {
            records
                .current_versions
                .iter()
                .find(|version| version.project_id == old.project_id)
                .is_some_and(|current| versions_match(old, current))
        });
    observations.resolutions.iter().any(|(record, proof)| {
        position(record) > position(failed)
            && proof.resolves_failures.iter().any(|resolution| {
                resolution.report_id == failed.report.id
                    && match resolution.disposition {
                        FailureDisposition::Inapplicable => true,
                        FailureDisposition::Repaired => {
                            !back_at_original
                                && repaired(&failed.report, evidence, &record.report, proof)
                        }
                    }
            })
    })
}

fn borrowed_refs<'a>(
    records: &'a ProgressRecords,
    spec: &'a SpecView,
    goal: &'a GoalRecord,
    record: &'a ReportRecord,
) -> Vec<&'a str> {
    if !matches!(
        validate_reused_reports(records, spec, goal, record),
        Ok(Some(_))
    ) {
        return Vec::new();
    }
    reused_report_ids(&record.report)
        .filter_map(|id| records.reports.iter().find(|old| old.report.id == id))
        .flat_map(|old| {
            let old_goal = records.goals.iter().find(|g| {
                g.goal.spec_id == old.report.spec_id && g.goal_version == old.report.goal_version
            });
            old.report
                .evidence
                .iter()
                .filter(|proof| {
                    result_kind(proof) && proof.outcome == Some(EvidenceOutcome::Passed)
                })
                .flat_map(|proof| proof_refs(old, proof))
                .filter(move |reference| {
                    covers_reference(&record.report, reference)
                        && old_goal
                            .is_some_and(|previous| same_rule(spec, previous, goal, reference))
                        && !records.reports.iter().any(|other| {
                            old_goal.is_some_and(|previous| {
                                applicable_report(records, previous, other).is_some()
                            }) && other.report.evidence.iter().any(|proof| {
                                result_kind(proof)
                                    && proof.outcome == Some(EvidenceOutcome::Failed)
                                    && proof_refs(other, proof).any(|id| id == *reference)
                            })
                        })
                })
        })
        .collect()
}

pub(super) fn coverage(
    records: &ProgressRecords,
    spec: &SpecView,
    goal: &GoalRecord,
) -> Option<AcceptanceCoverage> {
    if goal.goal.target.kind == DeliveryTargetKind::Handoff {
        return None;
    }
    let applicable = goal.goal.target.kind.requires_candidate()
        || goal.goal.stages.iter().any(|stage| {
            stage.applicable && matches!(stage.stage, Stage::Implementation | Stage::Verification)
        });
    if !applicable && goal.goal.acceptance_refs.is_empty() {
        return None;
    }
    let known = goal_refs(spec, goal);
    let pending_adoption = goal
        .goal
        .acceptance_refs
        .iter()
        .filter(|reference| {
            id_at_start(reference) == Some(reference.as_str())
                && !known.contains(reference.as_str())
        })
        .cloned()
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let mut items: BTreeMap<_, Observations<'_>> = known
        .iter()
        .copied()
        .filter(|reference| {
            !goal
                .goal
                .acceptance_exclusions
                .iter()
                .any(|item| item.reference == *reference)
        })
        .map(|reference| (reference, Observations::default()))
        .collect();
    let adopted_source_current = current_source(spec, goal);
    let total = (rules(spec, goal).is_some() && !known.is_empty()).then_some(items.len());
    let engineering_projects: BTreeSet<_> = goal
        .goal
        .participants
        .iter()
        .filter(|person| person.role != ParticipantRole::Spec)
        .map(|person| person.project_id.as_str())
        .collect();
    let mut step_projects: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for step in goal
        .goal
        .steps
        .iter()
        .filter(|step| step.stage == Stage::Verification)
    {
        for reference in &step.acceptance_refs {
            step_projects.entry(reference).or_default().insert(
                step.project_id
                    .as_deref()
                    .unwrap_or(&spec.record.project_id),
            );
        }
    }
    for record in &records.reports {
        let Some(bound_goal) = applicable_report(records, goal, record) else {
            continue;
        };
        let report = &record.report;
        if report.progress == Progress::Unmarked {
            continue;
        }
        let exact = needs_exact_candidate(report, goal);
        let projects = required_project_versions(report, goal, spec);
        let current_candidate = projects.iter().all(|project| {
            engineering_validity(records, record, project, exact) == Validity::Current
        });
        let staged_basis = report_input_validity(records, spec, Some(bound_goal), record, false)
            == Validity::Current;
        // When a draft changes, show the last known observations for the adopted
        // contract. The changed source keeps this coverage from authorizing closure.
        let recorded_on_adopted_candidate = !adopted_source_current && record.observed_candidate;
        let qualifies_pass = current_candidate && staged_basis
            || recorded_on_adopted_candidate
            || current_candidate
                && adopted_source_current
                && report.spec_digest != goal.goal.spec_digest
                && !exact
                && report.input_paths.len() == projects.len();
        let full_combination =
            engineering_projects.len() < 2 || engineering_projects.is_subset(&projects);
        let covers = |reference: &str| {
            step_projects
                .get(reference)
                .map_or(full_combination, |required| required.is_subset(&projects))
        };
        for evidence in report.evidence.iter().filter(|proof| result_kind(proof)) {
            for reference in proof_refs(record, evidence) {
                let Some(observations) = items.get_mut(reference) else {
                    continue;
                };
                if !same_rule(spec, bound_goal, goal, reference) {
                    continue;
                }
                match evidence.outcome {
                    Some(EvidenceOutcome::Passed) if qualifies_pass && covers(reference) => {
                        observations.passed.insert(&report.id, record);
                    }
                    Some(EvidenceOutcome::Failed)
                        if current_candidate || record.observed_candidate =>
                    {
                        observations.failed.push((record, evidence));
                    }
                    _ => {}
                }
                if (qualifies_pass || record.observed_candidate)
                    && covers(reference)
                    && !evidence.resolves_failures.is_empty()
                {
                    observations.resolutions.push((record, evidence));
                }
            }
        }
        if current_candidate {
            for reference in borrowed_refs(records, spec, goal, record) {
                if let Some(observations) = items.get_mut(reference).filter(|_| covers(reference)) {
                    observations.passed.insert(&report.id, record);
                }
            }
        }
    }
    let items: Vec<_> = items
        .into_iter()
        .map(|(reference, observations)| {
            let unresolved: Vec<_> = observations
                .failed
                .iter()
                .filter(|(report, evidence)| !resolved(records, &observations, report, evidence))
                .map(|(record, _)| *record)
                .collect();
            let failed = unresolved
                .iter()
                .copied()
                .max_by_key(|record| position(record));
            let passed = observations
                .passed
                .values()
                .copied()
                .max_by_key(|record| position(record));
            // Re-interpret inferred sign-off only when the adopted document is readable.
            let inferred_rule = current_source(spec, goal)
                .then(|| spec.source_acceptance_rules.get(reference))
                .flatten()
                .or_else(|| rules(spec, goal).and_then(|rules| rules.get(reference)));
            let requires_signoff = goal
                .goal
                .acceptance_signoffs
                .iter()
                .any(|id| id == reference)
                || inferred_rule.is_some_and(|rule| rule.signoff);
            let (applicable, latest) = scoped_decisions(records, spec, goal, reference);
            let signed = applicable.filter(|decision| {
                decision.confirmation.decision == ConfirmationDecision::Confirm
                    && decision
                        .signed_reports
                        .get(reference)
                        .is_some_and(|id| observations.passed.contains_key(id.as_str()))
            });
            let rejection = applicable
                .or(latest)
                .filter(|decision| decision.confirmation.decision == ConfirmationDecision::Reject);
            let (status, observation) = if rejection.is_some() && applicable.is_some() {
                (
                    AcceptanceStatus::Rejected,
                    passed.filter(|_| failed.is_none()),
                )
            } else if rejection.is_some() {
                let fresh_proof = passed.filter(|report| {
                    failed.is_none()
                        && records.goals.iter().any(|previous| {
                            previous.goal.spec_id == goal.goal.spec_id
                                && previous.goal_version == report.report.goal_version
                                && same_acceptance_conditions(spec, previous, goal, reference)
                        })
                });
                (AcceptanceStatus::PendingReview, fresh_proof)
            } else if let Some(record) = failed {
                (AcceptanceStatus::Failed, Some(record))
            } else if let Some(record) = passed {
                let status = if requires_signoff && signed.is_none() {
                    AcceptanceStatus::PendingSignoff
                } else {
                    AcceptanceStatus::Passed
                };
                (status, Some(record))
            } else {
                (AcceptanceStatus::Missing, None)
            };
            AcceptanceItem {
                reference: reference.into(),
                status,
                report_id: observation.map(|record| record.report.id.clone()),
                observed_at: observation.map(|record| record.recorded_at.clone()),
                failure_report_ids: unresolved
                    .iter()
                    .map(|record| record.report.id.clone())
                    .collect(),
                signed_by: signed.map(|decision| decision.confirmation.source.clone()),
                rejection: rejection.map(|decision| AcceptanceRejection {
                    decision_id: decision.id.clone(),
                    goal_version: decision.confirmation.goal_version.clone(),
                    recorded_at: decision.recorded_at.clone(),
                    source: decision.confirmation.source.clone(),
                    reason: decision.confirmation.shared_reason.clone(),
                }),
            }
        })
        .collect();
    Some(AcceptanceCoverage {
        passed: items
            .iter()
            .filter(|item| item.status == AcceptanceStatus::Passed)
            .count(),
        total,
        adopted_source_current,
        items,
        pending_adoption,
    })
}

pub(super) fn scoped_confirmation_reports(
    input: &ConfirmationInput,
    summary: &ProgressSummary,
) -> Result<BTreeMap<String, String>> {
    if input.acceptance_refs.is_empty() {
        return Ok(BTreeMap::new());
    }
    if input.stage != Stage::Verification {
        return Err(sources::invalid("逐项决定只能记录在验证阶段"));
    }
    let coverage = summary
        .acceptance
        .as_ref()
        .filter(|coverage| coverage.adopted_source_current)
        .ok_or_else(|| sources::invalid("请先核对本轮采用的规格和验收范围"))?;
    let mut unique = BTreeSet::new();
    if input.acceptance_refs.iter().any(|reference| {
        !unique.insert(reference)
            || !coverage
                .items
                .iter()
                .any(|item| item.reference == *reference)
    }) {
        return Err(sources::invalid(
            "请明确选中本轮已采用的验收项，且每项只提交一次",
        ));
    }
    if input.decision == ConfirmationDecision::Reject {
        return Ok(BTreeMap::new());
    }
    input
        .acceptance_refs
        .iter()
        .map(|reference| {
            let observed = coverage
                .items
                .iter()
                .find(|item| {
                    &item.reference == reference
                        && matches!(
                            item.status,
                            AcceptanceStatus::PendingSignoff
                                | AcceptanceStatus::Rejected
                                | AcceptanceStatus::PendingReview
                        )
                })
                .and_then(|item| item.report_id.clone())
                .ok_or_else(|| {
                    sources::invalid("该验收没有当前候选的待签收实测记录")
                        .context("acceptanceRef", reference)
                })?;
            Ok((reference.clone(), observed))
        })
        .collect()
}

pub(in crate::workbench) fn historical_reviews(
    records: &ProgressRecords,
    spec: &SpecView,
) -> Vec<HistoricalReview> {
    let spec_id = &spec.record.id;
    let mut reviews = BTreeMap::<_, HistoricalReview>::new();
    for late in records
        .late_reports
        .iter()
        .filter(|late| &late.spec_id == spec_id)
    {
        let Some(record) = records
            .reports
            .iter()
            .find(|record| record.report.id == late.report_id)
        else {
            continue;
        };
        let report = &record.report;
        let Some(reported_goal) = records.goals.iter().find(|goal| {
            &goal.goal.spec_id == spec_id
                && goal.goal_version == report.goal_version
                && goal.goal.spec_digest == report.spec_digest
        }) else {
            continue;
        };
        let closure = records
            .decisions
            .iter()
            .filter(|decision| {
                let value = &decision.confirmation;
                &value.spec_id == spec_id
                    && value.stage == Stage::Delivery
                    && value.decision == ConfirmationDecision::Confirm
                    && same_round(records, reported_goal, &value.goal_version)
                    && ordered_time(&decision.recorded_at) <= ordered_time(&record.recorded_at)
            })
            .max_by_key(|decision| {
                (
                    decision.origin == DecisionOrigin::Manual,
                    decision_order(decision),
                )
            });
        let Some(closure) = closure.filter(|closure| closure.origin == DecisionOrigin::Automatic)
        else {
            continue;
        };
        let Some(closed_goal) = records.goals.iter().find(|goal| {
            &goal.goal.spec_id == spec_id
                && goal.goal_version == closure.confirmation.goal_version
                && goal.goal.target.kind == DeliveryTargetKind::Local
        }) else {
            continue;
        };
        if !acceptance_stage(report.stage)
            || report.validity != Validity::Current
            || report.targeted_review.is_some()
        {
            continue;
        }
        let closed_versions = records
            .decision_candidates
            .get(&closure.id)
            .map_or(&[][..], |candidate| candidate.versions.as_slice());
        let candidate = |report: &ProgressReportInput| {
            let mut unknown = false;
            for project in required_project_versions(report, closed_goal, spec) {
                match closed_versions
                    .iter()
                    .find(|version| version.project_id == project)
                    .zip(
                        report
                            .versions
                            .iter()
                            .find(|version| version.project_id == project),
                    ) {
                    Some((actual, observed)) if !versions_match(observed, actual) => {
                        return Some(false);
                    }
                    Some(_) => {}
                    None => unknown = true,
                }
            }
            (!unknown).then_some(true)
        };
        let candidate_match = candidate(report);
        if candidate_match == Some(false) {
            continue;
        }
        let refs = goal_refs(spec, closed_goal);
        for evidence in report
            .evidence
            .iter()
            .filter(|item| result_kind(item) && item.outcome == Some(EvidenceOutcome::Failed))
        {
            for reference in proof_refs(record, evidence).filter(|reference| {
                refs.contains(reference)
                    && same_rule(spec, reported_goal, closed_goal, reference)
                    && !closed_goal
                        .goal
                        .acceptance_exclusions
                        .iter()
                        .any(|item| item.reference == *reference)
            }) {
                let ruled_out = records.reports.iter().any(|later| {
                    &later.report.spec_id == spec_id
                        && position(later) > position(record)
                        && same_round(records, closed_goal, &later.report.goal_version)
                        && later.report.spec_digest == closed_goal.goal.spec_digest
                        && later.report.validity == Validity::Current
                        && candidate(&later.report) == Some(true)
                        && later.report.evidence.iter().any(|proof| {
                            result_kind(proof)
                                && proof_refs(later, proof).any(|id| id == reference)
                                && proof.resolves_failures.iter().any(|resolution| {
                                    resolution.report_id == report.id
                                        && resolution.disposition
                                            == FailureDisposition::Inapplicable
                                })
                        })
                });
                if ruled_out {
                    continue;
                }
                let review = HistoricalReview {
                    goal_version: closed_goal.goal_version.clone(),
                    decision_id: closure.id.clone(),
                    report_id: report.id.clone(),
                    acceptance_ref: reference.into(),
                    confirmed_at: closure.recorded_at.clone(),
                    observed_at: record.recorded_at.clone(),
                    corrected: candidate_match == Some(true),
                };
                let entry = reviews.entry((goal_round_id(records, closed_goal), reference));
                let prefer = |old: &HistoricalReview| {
                    (review.corrected, ordered_time(&review.observed_at))
                        > (old.corrected, ordered_time(&old.observed_at))
                };
                match entry {
                    std::collections::btree_map::Entry::Vacant(slot) => {
                        slot.insert(review);
                    }
                    std::collections::btree_map::Entry::Occupied(mut slot)
                        if prefer(slot.get()) =>
                    {
                        slot.insert(review);
                    }
                    _ => {}
                }
            }
        }
    }
    reviews.into_values().collect()
}

pub(super) fn validate_resolutions(
    records: &ProgressRecords,
    goal: &GoalRecord,
    report: &ProgressReportInput,
    history_only: bool,
    observed_candidate: bool,
) -> Result<()> {
    for evidence in &report.evidence {
        if evidence.resolves_failures.is_empty() {
            continue;
        }
        if !result_kind(evidence)
            || !has_replay(evidence)
            || !history_only && (!observed_candidate || report.validity != Validity::Current)
        {
            return Err(sources::invalid(
                "处理原反例需要明确验收、复查过程与实际候选",
            ));
        }
        for item in &evidence.resolves_failures {
            required(&item.reason, "处理原反例需要说明修复原因或排除依据")?;
            let Some(original) = records.reports.iter().find(|original| {
                original.report.id == item.report_id
                    && original.report.spec_id == report.spec_id
                    && same_round(records, goal, &original.report.goal_version)
            }) else {
                return Err(sources::invalid("原反例不在本轮可读记录中"));
            };
            let valid = original.report.evidence.iter().any(|failure| {
                result_kind(failure)
                    && failure.outcome == Some(EvidenceOutcome::Failed)
                    && proof_refs(original, failure).any(|reference| {
                        evidence.reference == reference
                            || evidence.acceptance_refs.iter().any(|id| id == reference)
                    })
                    && match item.disposition {
                        FailureDisposition::Inapplicable => true,
                        FailureDisposition::Repaired => {
                            repaired(&original.report, failure, report, evidence)
                        }
                    }
            });
            if !valid {
                return Err(sources::invalid(
                    "该记录需指向同一验收的失败，修复后须在新候选重放原操作",
                ));
            }
        }
    }
    Ok(())
}

fn equivalent_versions(left: &ProjectVersion, right: &ProjectVersion) -> bool {
    left == right || versions_match(left, right) || versions_match(right, left)
}
