//! Offline counterpart of inspectQuestions. Only decisions in this document's
//! own ledger ancestry can resolve a business question.
use super::*;

fn signature(e: &Value) -> Value {
    let fields = [
        "responseKind",
        "answer",
        "reason",
        "impact",
        "excludedScope",
        "reviewAt",
        "reviewWhen",
    ]
    .map(|key| field(e, key).trim());
    json!([fields, e["reviewUtcOffsetMinutes"].as_i64().unwrap_or(0)])
}

fn future_review(e: &Value) -> bool {
    let date = field(e, "reviewAt");
    if date.is_empty() {
        return !field(e, "reviewWhen").trim().is_empty();
    }
    // The ledger defaults the offset to UTC on pre-offset records.
    let offset = e["reviewUtcOffsetMinutes"].as_i64().unwrap_or(0);
    let now = OffsetDateTime::now_utc() + time::Duration::minutes(offset);
    date.len() == 10
        && OffsetDateTime::parse(&format!("{date}T00:00:00Z"), &Rfc3339)
            .is_ok_and(|t| t.date() > now.date() && t.date().to_string() == date)
}

pub(in crate::workbench::local_scan) fn effective_scope(
    meta: &Value,
    events: &[&Value],
) -> Result<String> {
    let questions = items(meta, "questions");
    if meta.get("questions").is_some_and(|q| !q.is_array()) || questions.len() > 100 {
        return Err(invalid("请核对规格问题清单"));
    }
    let mut scope = field(meta, "scope").to_owned();
    let mut ids = BTreeSet::new();
    let answers: Vec<_> = events
        .iter()
        .copied()
        .filter(|e| e["kind"] == "questionDecision")
        .collect();
    for q in questions {
        let id = field(q, "id");
        let unresolved = || invalid(&format!("问题 {id} 与原答复或适用范围不符，请核对后再采用"));
        if !identifier(id)
            || !ids.insert(id)
            || !matches!(field(q, "kind"), "decision" | "research")
            || !q["blocking"].is_boolean()
            || ["title", "impact", "recommendation", "affectedScope"]
                .iter()
                .any(|k| !q[k].is_string())
            || field(q, "resolution").trim().is_empty()
        {
            return Err(unresolved());
        }
        let records: Vec<_> = answers
            .iter()
            .copied()
            .filter(|e| e["questionId"] == id)
            .collect();
        if records.is_empty() && q["kind"] == "research" && q["status"] == "resolved" {
            continue;
        }
        let body = json!({"affectedScope":q["affectedScope"],"blocking":q["blocking"],"id":id,
            "impact":q["impact"],"kind":q["kind"],"recommendation":q["recommendation"],"title":q["title"]});
        let digest = hash(format!("{body}\n").as_bytes());
        let current: Vec<_> = records
            .into_iter()
            .filter(|e| e["questionDigest"] == digest)
            .collect();
        let replaced: BTreeSet<_> = current
            .iter()
            .flat_map(|e| items(e, "parentIds").iter().filter_map(Value::as_str))
            .collect();
        let leaves: Vec<_> = current
            .into_iter()
            .filter(|e| !replaced.contains(field(e, "id")))
            .collect();
        let applied = leaves
            .iter()
            .find(|e| e["id"] == q["appliedDecisionId"])
            .ok_or_else(unresolved)?;
        let expected = signature(applied);
        if leaves.iter().any(|e| signature(e) != expected) {
            return Err(unresolved());
        }
        let excluded = field(applied, "excludedScope");
        match field(applied, "responseKind") {
            "answer"
                if q["status"] == "resolved" && !field(applied, "answer").trim().is_empty() =>
            {
                ()
            }
            "defer"
                if q["status"] == "deferred"
                    && !excluded.trim().is_empty()
                    && (q["blocking"] == false
                        || excluded.trim() == field(q, "affectedScope").trim())
                    && future_review(applied) =>
            {
                scope.push_str(&format!("；本次排除：{excluded}（{id}）"))
            }
            _ => return Err(unresolved()),
        }
    }
    if answers
        .iter()
        .any(|e| !ids.contains(field(e, "questionId")))
    {
        return Err(invalid("来源中已移除有答复历史的问题，请核对原件"));
    }
    Ok(scope)
}
