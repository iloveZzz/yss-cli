// Content readiness, observed decisions and execution progress are different facts.
use super::*;
use crate::model::Sha256;
use time::{Duration, OffsetDateTime, format_description::well_known::Rfc3339};

pub(super) fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
pub(super) fn items<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map_or(&[], Vec::as_slice)
}
pub(super) fn hash(b: &[u8]) -> String {
    Sha256::of(b).to_string()
}
pub(super) fn invalid(m: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, m)
}
pub(super) fn identifier(s: &str) -> bool {
    s.len() <= 128
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}
fn digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|x| x.is_ascii_hexdigit())
}
pub(super) fn valid_event(v: &Value) -> bool {
    let actor = field(v, "actor");
    if let Some(o) = v.get("origin")
        && (!identifier(field(o, "requestId"))
            || !digest(field(o, "requestHash"))
            || !digest(field(o, "sourceDigest"))
            || OffsetDateTime::parse(field(o, "recordedAt"), &Rfc3339).is_err())
    {
        return false;
    }
    if v["schemaVersion"] != 1
        || !identifier(field(v, "id"))
        || actor.trim().is_empty()
        || actor.chars().count() > 200
        || OffsetDateTime::parse(field(v, "createdAt"), &Rfc3339).is_err()
    {
        return false;
    }
    match field(v, "kind") {
        "confirm" => {
            digest(field(v, "artifactDigest"))
                && (v.get("normalizedDigest").is_none() || digest(field(v, "normalizedDigest")))
                && !field(v, "scope").trim().is_empty()
                && (1..=5000).contains(&items(v, "files").len())
                && items(v, "files")
                    .iter()
                    .any(|f| f["kind"] == "spec" && f["path"] == v["specPath"])
                && items(v, "files").iter().all(|f| {
                    is_safe_rel_path(field(f, "path"))
                        && digest(field(f, "sha256"))
                        && f["size"].is_u64()
                        && !field(f, "kind").is_empty()
                })
        }
        "questionDecision" => {
            identifier(field(v, "questionId"))
                && digest(field(v, "questionDigest"))
                && matches!(field(v, "responseKind"), "answer" | "defer")
                && [
                    "answer",
                    "reason",
                    "impact",
                    "excludedScope",
                    "reviewAt",
                    "reviewWhen",
                ]
                .iter()
                .all(|k| v[k].is_string())
                && items(v, "parentIds")
                    .iter()
                    .all(|i| identifier(i.as_str().unwrap_or("")))
        }
        "adoptScope" => {
            digest(field(v, "version"))
                && digest(field(v, "requestHash"))
                && ["decision", "operation", "group"]
                    .iter()
                    .all(|k| identifier(field(v, k)))
                && !items(v, "parts").is_empty()
                && v["materials"].is_array()
                && v["exclusions"].is_array()
                && items(v, "parts").iter().all(|p| {
                    identifier(field(p, "id"))
                        && digest(field(p, "hash"))
                        && p["refs"].is_array()
                        && p["materials"].is_array()
                })
        }
        "renameSpec" => true,
        _ => false,
    }
}
pub(super) fn parse(path: &str, text: &str) -> Result<Value> {
    let parsed = validate_spec_document(path, text);
    if !parsed.errors.is_empty()
        || parsed.scope.trim().is_empty()
        || parsed.scope.len() > 16384
        || text.matches("<!-- yss-spec").count() != 1
    {
        return Err(invalid("需核对唯一的 yss-spec 元数据、范围和题目"));
    }
    let b = extract_yss_spec_blocks(text);
    let meta: Value = serde_json::from_str(&b[0].1).map_err(|_| invalid("元数据无法解析"))?;
    if meta.get("questions").is_some_and(|v| !v.is_array())
        || meta.get("resources").is_some_and(|v| !v.is_array())
        || items(&meta, "questions").len() > 100
        || items(&meta, "resources").len() > 100
        || items(&meta, "resources")
            .iter()
            .any(|r| !r["label"].is_string())
        || items(&meta, "questions").iter().any(|q| {
            !identifier(field(q, "id"))
                || !q["blocking"].is_boolean()
                || ["title", "impact", "recommendation", "affectedScope"]
                    .iter()
                    .any(|k| !q[k].is_string())
                || q.get("resolution").is_some_and(|x| !x.is_string())
                || (!q["appliedDecisionId"].is_null() && !identifier(field(q, "appliedDecisionId")))
        })
    {
        return Err(invalid("题目、材料字段或标识不完整"));
    }
    Ok(meta)
}

pub(super) fn events<'a>(
    root: &Path,
    path: &str,
    ledger: &'a LedgerSummary,
) -> Result<Vec<&'a Value>> {
    let chain = ancestor_paths(path, &ledger.rename_edges);
    for p in &chain {
        let incoming: BTreeSet<_> = ledger
            .rename_edges
            .iter()
            .filter(|(_, to)| to == p)
            .map(|(f, _)| f)
            .collect();
        let outgoing: BTreeSet<_> = ledger
            .rename_edges
            .iter()
            .filter(|(from, _)| from == p)
            .map(|(_, t)| t)
            .collect();
        if incoming.len() > 1
            || outgoing.len() > 1
            || (path == p && !outgoing.is_empty())
            || (path != p && fs::symlink_metadata(root.join(p)).is_ok())
        {
            return Err(invalid("原路径被复用或更名归属有歧义"));
        }
    }
    if ledger
        .anomalies
        .iter()
        .any(|e| e["specPath"].as_str().is_none_or(|p| chain.contains(p)))
    {
        return Err(invalid("账本异常，需核对冲突、文件权限或完整性"));
    }
    let mut events = ledger
        .events
        .iter()
        .filter(|e| chain.contains(field(e, "specPath")))
        .collect::<Vec<_>>();
    events.sort_by_key(|e| (field(e, "createdAt"), field(e, "id")));
    Ok(events)
}

pub(super) fn question_digest(q: &Value) -> String {
    let mut v = json!({});
    for k in [
        "affectedScope",
        "blocking",
        "id",
        "impact",
        "kind",
        "recommendation",
        "title",
    ] {
        v[k] = q[k].clone()
    }
    hash(format!("{v}\n").as_bytes())
}
pub(super) fn leaves<'a>(q: &Value, events: &[&'a Value]) -> Vec<&'a Value> {
    let d = question_digest(q);
    let mut records = events
        .iter()
        .copied()
        .filter(|v| {
            v["kind"] == "questionDecision"
                && v["questionId"] == q["id"]
                && v["questionDigest"] == d
        })
        .collect::<Vec<_>>();
    let superseded: BTreeSet<_> = records
        .iter()
        .flat_map(|v| items(v, "parentIds"))
        .filter_map(Value::as_str)
        .collect();
    records.retain(|e| !superseded.contains(field(e, "id")));
    records
}

pub(super) fn questions(meta: &Value, events: &[&Value]) -> (String, Vec<Value>) {
    let mut scope = field(meta, "scope").to_owned();
    let mut gaps = vec![];
    for q in items(meta, "questions") {
        let active = leaves(q, events);
        let ids: Vec<_> = active.iter().map(|e| field(e, "id")).collect();
        let linked = active.iter().find(|e| e["id"] == q["appliedDecisionId"]);
        let conflict = active.iter().skip(1).any(|e| {
            [
                "responseKind",
                "answer",
                "reason",
                "impact",
                "excludedScope",
                "reviewAt",
                "reviewWhen",
                "reviewUtcOffsetMinutes",
            ]
            .iter()
            .any(|k| e[k] != active[0][k])
        });
        let resolved = !field(q, "resolution").trim().is_empty();
        let state = if conflict {
            "conflict"
        } else if let Some(e) = linked {
            if q["status"] == "resolved"
                && e["responseKind"] == "answer"
                && resolved
                && !field(e, "answer").trim().is_empty()
            {
                continue;
            }
            if q["status"] == "deferred" && e["responseKind"] == "defer" && resolved {
                let offset = e["reviewUtcOffsetMinutes"].as_i64().unwrap_or(0);
                let date = field(e, "reviewAt");
                let excluded = field(e, "excludedScope");
                let valid_day = date.is_empty()
                    || (date.len() == 10
                        && OffsetDateTime::parse(&format!("{date}T00:00:00Z"), &Rfc3339).is_ok()
                        && offset.abs_diff(0) <= 840
                        && date
                            > (OffsetDateTime::now_utc() + Duration::minutes(offset))
                                .date()
                                .to_string()
                                .as_str());
                if valid_day
                    && (!date.is_empty() || !field(e, "reviewWhen").trim().is_empty())
                    && !excluded.trim().is_empty()
                    && (q["blocking"] != true
                        || excluded.trim() == field(q, "affectedScope").trim())
                {
                    scope += &format!("；本次排除：{excluded}（{}）", field(q, "id"));
                    continue;
                }
                "reviewDeferred"
            } else {
                "pendingWriteback"
            }
        } else if !q["appliedDecisionId"].is_null()
            && !events.iter().any(|e| e["id"] == q["appliedDecisionId"])
        {
            "responseUnverified"
        } else if !active.is_empty() {
            "pendingWriteback"
        } else if q["kind"] == "research"
            && resolved
            && q["status"] == "resolved"
            && !events.iter().any(|e| e["questionId"] == q["id"])
        {
            continue;
        } else if q["status"] == "open" {
            "open"
        } else {
            "responseUnverified"
        };
        gaps.push(json!({"questionId":q["id"],"state":state,"decisionIds":ids}));
    }
    for e in events.iter().filter(|e| e["kind"] == "questionDecision") {
        if !items(meta, "questions")
            .iter()
            .any(|q| q["id"] == e["questionId"])
        {
            gaps.push(json!({"questionId":e["questionId"],"state":"removed"}));
        }
    }
    (scope, gaps)
}
pub(super) fn basis(path: &str, c: &materials::Capture, events: &[&Value]) -> String {
    hash(
        json!([path, c.files, c.errors, events])
            .to_string()
            .as_bytes(),
    )
}
pub(super) fn matches(e: &Value, path: &str, scope: &str, c: &materials::Capture) -> bool {
    let rename = Some((path, field(e, "specPath")));
    let normal = c.digest(scope, true, rename);
    e["scope"] == scope
        && (e["artifactDigest"] == c.digest(scope, false, rename)
            || e["normalizedDigest"] == normal
            || e["artifactDigest"] == normal)
}
fn review(root: &Path, path: &str, text: &str, ledger: &LedgerSummary) -> Result<Value> {
    let meta = parse(path, text)?;
    let events = events(root, path, ledger)?;
    let c = materials::capture(root, path, text, &meta);
    let (scope, gaps) = questions(&meta, &events);
    let full = events.iter().rfind(|e| e["kind"] == "confirm").copied();
    let mut state = if !gaps.is_empty() || !c.errors.is_empty() {
        "needsReview"
    } else if meta["contentStatus"] != "ready" {
        "draft"
    } else {
        "ready"
    };
    let eligible = state == "ready";
    let mut version = Value::Null;
    let mut decision = full;
    let mut partial = Value::Null;
    if let Some(head) = scope::head(&events)? {
        decision = Some(head);
        partial = scope::review(head, text, &c);
        state = if items(&partial, "unavailable").is_empty() {
            "partial"
        } else {
            "partialNeedsReview"
        };
        version = head["version"].clone();
    } else if let Some(e) = full {
        version = e["artifactDigest"].clone();
        state = if eligible && matches(e, path, &scope, &c) {
            "confirmed"
        } else if state == "needsReview" {
            state
        } else {
            "changed"
        }
    }
    let evidence=decision.map(|e|json!({"id":e["id"],"actor":e["actor"],"decidedAt":e["createdAt"],
        "recordedBy":e["origin"]["recordedBy"],"recordedAt":e["origin"]["recordedAt"],"requestId":e["origin"]["requestId"]}));
    Ok(
        json!({"decision":evidence,"state":state,"basis":basis(path,&c,&events),"scope":scope,
        "artifactDigest":c.digest(&scope,false,None),"adoptedDigest":version,"adoptedScope":partial,
        "sourceDigest":hash(text.as_bytes()),"materials":c.groups.keys().collect::<Vec<_>>(),
        "materialIssues":c.errors,"questionIssues":gaps,"progress":"unknown","workbench":"unchecked"}),
    )
}
pub(super) fn inspect(root: &Path, path: &str, text: &str, ledger: &LedgerSummary) -> Value {
    review(root, path, text, ledger).unwrap_or_else(
        |e| json!({"state":"needsReview","reason":e.message,"workbench":"unchecked"}),
    )
}
