// A decision belongs to its original source and version. Reading never creates a decision.
use super::*;
use crate::model::Sha256;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
mod questions;
pub(super) use questions::effective_scope;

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
                && field(v, "reviewAt").len() <= 10
                && v.get("reviewUtcOffsetMinutes")
                    .is_none_or(|offset| offset.as_i64().is_some_and(|m| (-840..=840).contains(&m)))
                && v.get("parentIds")
                    .is_none_or(|ids| ids.is_array() && items(v, "parentIds").len() <= 100)
                && [
                    "answer",
                    "reason",
                    "impact",
                    "excludedScope",
                    "reviewAt",
                    "reviewWhen",
                ]
                .iter()
                .all(|k| {
                    v[k].as_str()
                        .is_some_and(|s| s.encode_utf16().count() <= 16_384)
                })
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
        || parsed.scope.encode_utf16().count() > 16384
    {
        return Err(invalid("需核对规格元数据和实际业务范围"));
    }
    let b = extract_yss_spec_blocks(text);
    if b.is_empty() && is_convention_main_spec(path) {
        if text.trim_start().strip_prefix('#').is_some_and(|title| {
            title.starts_with([' ', '\t'])
                && title
                    .trim_start()
                    .strip_prefix("已移出")
                    .is_some_and(|value| value.starts_with(['：', ':']))
        }) {
            return Err(invalid("主规格已移出，请核对原件"));
        }
        return Ok(json!({"scope": parsed.scope}));
    }
    if b.len() != 1 || text.matches("<!-- yss-spec").count() != 1 {
        return Err(invalid("需核对唯一的 yss-spec 元数据"));
    }
    let meta: Value = serde_json::from_str(&b[0].1).map_err(|_| invalid("元数据无法解析"))?;
    if meta.get("contentStatus").is_some_and(|s| s != "ready") {
        return Err(invalid("主规格仍为草稿或状态无效"));
    }
    if meta.get("resources").is_some_and(|r| !r.is_array())
        || items(&meta, "resources").len() > 100
        || items(&meta, "resources")
            .iter()
            .any(|r| !r["label"].is_string())
    {
        return Err(invalid("材料字段或标识不完整"));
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
    if let Some(last) = events.iter().rfind(|e| e["kind"] == "confirm") {
        let version = |e: &Value| {
            e.get("normalizedDigest")
                .unwrap_or(&e["artifactDigest"])
                .clone()
        };
        if events.iter().any(|e| {
            e["createdAt"] == last["createdAt"]
                && (e["kind"] == "adoptScope"
                    || e["kind"] == "confirm"
                        && (e["scope"] != last["scope"] || version(e) != version(last)))
        }) {
            return Err(invalid("同一时刻存在不同的采用版本，需核对原决定"));
        }
    }
    Ok(events)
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
// Return only attributable business facts, not queues, reminders or the old event stream.
fn business_fact(
    event: &Value,
    ledger: &LedgerSummary,
    versions: &BTreeMap<&str, &Value>,
) -> Option<Value> {
    let mut fact = json!({
        "id": event["id"], "actor": event["actor"], "decidedAt": event["createdAt"],
        "source": ledger.paths.get(field(event, "id")), "specPath": event["specPath"],
        "recordedBy": event["origin"]["recordedBy"], "recordedAt": event["origin"]["recordedAt"],
        "requestId": event["origin"]["requestId"], "sourceDigest": event["origin"]["sourceDigest"],
    });
    match field(event, "kind") {
        "confirm" => {
            fact["scope"] = event["scope"].clone();
            fact["version"] = event["artifactDigest"].clone();
            if fact["sourceDigest"].is_null()
                && let Some(file) = items(event, "files")
                    .iter()
                    .find(|file| file["kind"] == "spec" && file["path"] == event["specPath"])
            {
                fact["sourceDigest"] = file["sha256"].clone();
            }
        }
        "adoptScope" => {
            // Each record includes the accumulated selection. Attribute only
            // clauses that this decision actually added or revised.
            let parent = field(event, "parent");
            let previous = versions.get(parent);
            let prior: BTreeMap<_, _> = previous
                .into_iter()
                .flat_map(|entry| items(entry, "parts"))
                .map(|part| (field(part, "id"), part))
                .collect();
            let clauses: Vec<_> = items(event, "parts")
                .iter()
                .filter(|part| part["inherited"] != true)
                .filter(|part| {
                    prior.get(field(part, "id")).is_none_or(|old| {
                        ["hash", "condition", "refs", "materials"]
                            .iter()
                            .any(|k| old[*k] != part[*k])
                    })
                })
                .map(|part| &part["id"])
                .collect();
            if !parent.is_empty() && previous.is_none() {
                fact["limits"] = json!("原采用依据不可核实，无法将累计条款归于本次决定。");
                fact["clauses"] = json!([]);
            } else {
                fact["clauses"] = json!(clauses);
            }
            fact["version"] = event["version"].clone();
        }
        "questionDecision"
            if event["responseKind"] == "answer" && !field(event, "answer").trim().is_empty() =>
        {
            fact["statement"] = event["answer"].clone();
            for key in ["impact", "excludedScope"] {
                if !field(event, key).trim().is_empty() {
                    fact[key] = event[key].clone();
                }
            }
        }
        "questionDecision"
            if event["responseKind"] == "defer"
                && !field(event, "excludedScope").trim().is_empty() =>
        {
            fact["excludedScope"] = event["excludedScope"].clone();
            fact["reason"] = event["reason"].clone();
        }
        _ => return None,
    }
    if fact["sourceDigest"].is_null() && fact["version"].is_null() {
        fact["limits"] = json!("未记载原文版本，不能推定适用于当前正文。");
    }
    Some(fact)
}

fn review(root: &Path, path: &str, text: &str, ledger: &LedgerSummary) -> Result<Value> {
    let events = events(root, path, ledger)?;
    let versions: BTreeMap<_, _> = events
        .iter()
        .filter_map(|event| match field(event, "kind") {
            "confirm" => Some((field(event, "artifactDigest"), *event)),
            "adoptScope" => Some((field(event, "version"), *event)),
            _ => None,
        })
        .collect();
    let facts: Vec<Value> = events
        .iter()
        .filter_map(|e| business_fact(e, ledger, &versions))
        .collect();
    let (meta, scope) = match parse(path, text).and_then(|meta| {
        let scope = effective_scope(&meta, &events)?;
        Ok((meta, scope))
    }) {
        Ok(result) => result,
        Err(e) => {
            return Ok(
                json!({"reason":e.message,"sourceDigest":hash(text.as_bytes()),"decisions":facts}),
            );
        }
    };
    let c = materials::capture(root, path, text, &meta);
    let scope = scope.as_str();
    let full = events.iter().rfind(|e| e["kind"] == "confirm").copied();
    let head = scope::head(&events)?;
    let partial = head.map(|e| scope::review(e, text, &c));
    let exact =
        head.is_none() && c.errors.is_empty() && full.is_some_and(|e| matches(e, path, scope, &c));
    let decision = head
        .or(full)
        .and_then(|e| business_fact(e, ledger, &versions));
    Ok(
        json!({"decision":decision,"decisions":facts,"basis":basis(path,&c,&events),"scope":scope,
        "artifactDigest":c.digest(scope,false,None),"matchesEntireDocument":exact,"adoptedScope":partial,
        "sourceDigest":hash(text.as_bytes()),"materials":c.groups.keys().collect::<Vec<_>>(),
        "materialIssues":c.errors}),
    )
}
pub(super) fn inspect(root: &Path, path: &str, text: &str, ledger: &LedgerSummary) -> Value {
    review(root, path, text, ledger)
        .unwrap_or_else(|e| json!({"reason":e.message,"sourceDigest":hash(text.as_bytes())}))
}
