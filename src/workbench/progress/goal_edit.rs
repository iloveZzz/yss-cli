use super::*;

pub(super) fn reconcile(
    records: &ProgressRecords,
    current: &GoalRecord,
    base_version: &str,
    mut input: LifecycleGoalInput,
) -> Result<LifecycleGoalInput> {
    if base_version == current.goal_version {
        return Ok(input);
    }
    let base = records
        .goals
        .iter()
        .find(|goal| goal.goal.spec_id == current.goal.spec_id && goal.goal_version == base_version)
        .filter(|goal| same_round(records, current, &goal.goal_version))
        .ok_or_else(|| conflict(current, "读取的目标与当前轮次不同"))?;
    let before = &base.goal;
    let now = &current.goal;
    if input.spec_digest != before.spec_digest
        || now.spec_digest != before.spec_digest
        || input.target.kind != before.target.kind
        || input.target.reference != before.target.reference
        || input.acceptance_exclusions != before.acceptance_exclusions
        || input.acceptance_signoffs != before.acceptance_signoffs
        || before
            .acceptance_refs
            .iter()
            .any(|reference| !input.acceptance_refs.contains(reference))
    {
        return Err(conflict(
            current,
            "规格、终点或验收范围已变化，请比较后保存",
        ));
    }
    let edits = [
        (merge(&before.scope, &now.scope, &mut input.scope), "范围"),
        (
            merge(
                &before.target.label,
                &now.target.label,
                &mut input.target.label,
            ),
            "显示名称",
        ),
        (
            merge(&before.stages, &now.stages, &mut input.stages),
            "阶段",
        ),
        (
            merge(
                &before.participants,
                &now.participants,
                &mut input.participants,
            ),
            "参与工程",
        ),
        (
            merge(&before.steps, &now.steps, &mut input.steps),
            "执行步骤",
        ),
    ];
    let conflicts: Vec<_> = edits
        .iter()
        .filter_map(|(merged, name)| (!merged).then_some(*name))
        .collect();
    if !conflicts.is_empty() {
        return Err(conflict(
            current,
            &format!("这些改动需要取舍：{}", conflicts.join("、")),
        ));
    }
    input.target.kind = now.target.kind;
    input.target.reference.clone_from(&now.target.reference);
    input
        .acceptance_exclusions
        .clone_from(&now.acceptance_exclusions);
    input
        .acceptance_signoffs
        .clone_from(&now.acceptance_signoffs);
    let mut acceptance = now.acceptance_refs.clone();
    for reference in input.acceptance_refs {
        if !before.acceptance_refs.contains(&reference) && !acceptance.contains(&reference) {
            acceptance.push(reference);
        }
    }
    input.acceptance_refs = acceptance;
    Ok(input)
}

fn merge<T: Clone + PartialEq>(base: &T, current: &T, edited: &mut T) -> bool {
    if &*edited == base {
        edited.clone_from(current);
        return true;
    }
    current == base || &*edited == current
}

pub(super) fn conflict(current: &GoalRecord, message: &str) -> YssError {
    YssError::new(ErrorCode::ConcurrentChange, message)
        .context("currentGoalVersion", &current.goal_version)
        .context(
            "currentGoal",
            serde_json::to_string(&current.goal).unwrap_or_default(),
        )
}
