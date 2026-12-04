use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReviewState {
    Pending,
    Clear,
    NeedsAttribution,
    Regression,
    Unrelated,
}

impl ReviewState {
    pub(super) fn blocks_completion(self) -> bool {
        matches!(
            self,
            Self::Pending | Self::NeedsAttribution | Self::Regression
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetedReview {
    pub id: String,
    pub entries: Vec<String>,
    pub state: ReviewState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corrects_report_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewSummary {
    #[serde(flatten)]
    pub review: TargetedReview,
    pub report_id: String,
    pub observed_at: String,
}

pub(super) fn validate(
    records: &ProgressRecords,
    spec: &SpecView,
    goal: &GoalRecord,
    report: &ProgressReportInput,
    review: &TargetedReview,
    history_only: bool,
) -> Result<()> {
    required(&review.id, "定向审查需要稳定标识")?;
    if !matches!(report.stage, Stage::Implementation | Stage::Verification)
        || review.entries.is_empty()
        || review.entries.len() > 32
    {
        return Err(sources::invalid(
            "定向审查需要实施或验证阶段与实际受影响入口",
        ));
    }
    for entry in &review.entries {
        required(entry, "受影响入口不能为空")?;
    }
    if review.state != ReviewState::Pending {
        required(
            review.observation.as_deref().unwrap_or_default(),
            "审查结果需要可回读的检查、对照或复验依据",
        )?;
    }
    if history_only {
        return Ok(());
    }
    if report.validity != Validity::Current
        || spec.content.artifact_digest.as_deref() != Some(report.spec_digest.as_str())
        || !required_project_versions(report, goal, spec)
            .iter()
            .all(|id| {
                report
                    .versions
                    .iter()
                    .find(|version| &version.project_id == id)
                    .zip(
                        records
                            .current_versions
                            .iter()
                            .find(|version| &version.project_id == id),
                    )
                    .is_some_and(|(actual, current)| versions_match(actual, current))
            })
    {
        return Err(
            sources::invalid("定向审查需要与本轮实际候选相符的工程版本").context("httpStatus", 409)
        );
    }
    if let Some(previous) = latest(records, goal).get(review.id.as_str())
        && let Some(old_review) = &previous.report.targeted_review
    {
        if old_review.entries != review.entries
            || required_project_versions(&previous.report, goal, spec)
                != required_project_versions(report, goal, spec)
        {
            return Err(sources::invalid("定向审查的受影响入口或工程候选范围不一致")
                .context("httpStatus", 409));
        }
        let same_candidate = required_project_versions(&previous.report, goal, spec)
            .into_iter()
            .all(|id| {
                previous
                    .report
                    .versions
                    .iter()
                    .find(|version| version.project_id == id)
                    .zip(
                        records
                            .current_versions
                            .iter()
                            .find(|version| version.project_id == id),
                    )
                    .is_some_and(|(previous, current)| versions_match(previous, current))
            });
        if old_review.state == ReviewState::Regression {
            let reconciles_original = match review.state {
                ReviewState::Regression => true,
                ReviewState::Clear => !same_candidate,
                ReviewState::Unrelated => {
                    review.corrects_report_id.as_ref() == Some(&previous.report.id)
                }
                ReviewState::Pending | ReviewState::NeedsAttribution => false,
            };
            if !reconciles_original {
                return Err(sources::invalid(
                    "请用修复后的候选复验原回归，或指明所纠正的原报告并提供对照依据",
                )
                .context("httpStatus", 409));
            }
        }
        if same_candidate
            && review.state == ReviewState::Pending
            && old_review.state != ReviewState::Pending
        {
            return Err(
                sources::invalid("当前候选已有审查结果，请核对原报告").context("httpStatus", 409)
            );
        }
        if old_review.state == ReviewState::NeedsAttribution && review.state == ReviewState::Clear {
            return Err(sources::invalid("先报告对照归因，再判断能否关闭审查发现")
                .context("httpStatus", 409));
        }
    }
    Ok(())
}

fn latest<'a>(
    records: &'a ProgressRecords,
    goal: &GoalRecord,
) -> BTreeMap<&'a str, &'a ReportRecord> {
    let mut reviews: BTreeMap<&str, &ReportRecord> = BTreeMap::new();
    for record in &records.reports {
        let report = &record.report;
        let Some(review) = &report.targeted_review else {
            continue;
        };
        if report.spec_id != goal.goal.spec_id
            || is_late_report(records, record)
            || !same_round(records, goal, &report.goal_version)
        {
            continue;
        }
        let id = review.id.as_str();
        if reviews.get(id).is_none_or(|prior| {
            (ordered_time(&record.recorded_at), &report.id)
                > (ordered_time(&prior.recorded_at), &prior.report.id)
        }) {
            reviews.insert(id, record);
        }
    }
    reviews
}

pub(super) fn summaries(
    records: &ProgressRecords,
    spec: &SpecView,
    goal: &GoalRecord,
) -> Vec<ReviewSummary> {
    latest(records, goal)
        .into_values()
        .filter_map(|record| {
            let mut review = record.report.targeted_review.clone()?;
            let current = spec.content.artifact_digest.as_ref() == Some(&record.report.spec_digest)
                && required_project_versions(&record.report, goal, spec)
                    .into_iter()
                    .all(|id| engineering_validity(records, record, id, true) == Validity::Current);
            if !current && !review.state.blocks_completion() {
                review.state = ReviewState::Pending;
                review.observation = Some("候选或采用范围已变化，请核对原审查是否适用".into());
            }
            Some(ReviewSummary {
                review,
                report_id: record.report.id.clone(),
                observed_at: record.recorded_at.clone(),
            })
        })
        .collect()
}
