// Offline adoption accepts unambiguous FR headings and AC table rows. Ambiguous
// Markdown stays editable, but must not produce a deceptively complete scope.
use super::{
    approval::{field, hash, invalid, items},
    materials::Capture,
    *,
};

fn version(parts: &[Value]) -> String {
    let mut canonical = parts.to_vec();
    for p in &mut canonical {
        if let Some(row) = p.as_object_mut() {
            row.remove("line");
            row.remove("source");
        }
    }
    canonical.sort_by_key(|p| field(p, "id").to_owned());
    hash(json!(canonical).to_string().as_bytes())
}
pub(super) fn head<'a>(events: &[&'a Value]) -> Result<Option<&'a Value>> {
    let last = events
        .iter()
        .rposition(|e| e["kind"] == "confirm")
        .map_or(0, |i| i + 1);
    let scopes: Vec<_> = events[last..]
        .iter()
        .copied()
        .filter(|e| e["kind"] == "adoptScope")
        .collect();
    let Some(&head) = scopes.last() else {
        return Ok(None);
    };
    let parts = items(head, "parts");
    if version(parts) != head["version"]
        || parts
            .iter()
            .map(|p| field(p, "id"))
            .collect::<BTreeSet<_>>()
            .len()
            != parts.len()
        || scopes.iter().any(|e| {
            e["version"] != head["version"] && !scopes.iter().any(|c| c["parent"] == e["version"])
        })
        || items(head, "materials").iter().any(|m| {
            let mut data = m.clone();
            if let Some(o) = data.as_object_mut() {
                o.remove("key");
            }
            hash(data.to_string().as_bytes()) != m["key"]
        })
    {
        return Err(invalid("条款采用记录冲突或摘要不匹配"));
    }
    Ok(Some(head))
}
fn clause_id(id: &str) -> bool {
    (id.starts_with("FR-") || id.starts_with("AC-"))
        && id.bytes().last().is_some_and(|b| b.is_ascii_digit())
        && id
            .bytes()
            .all(|b| b == b'-' || b.is_ascii_digit() || b.is_ascii_uppercase())
}
fn fragments(text: &str) -> Result<BTreeMap<String, Value>> {
    let mut lines = vec![];
    let mut comment = false;
    let mut fence = None;
    for line in text.lines() {
        let t = line.trim_start();
        if !comment && (t.starts_with("~~~") || t.starts_with("```")) {
            if fence.is_none() {
                fence = t.chars().next()
            } else if fence == t.chars().next() {
                fence = None
            }
            lines.push("");
            continue;
        }
        if fence.is_none() && t.starts_with("<!--") {
            comment = true
        }
        lines.push(if comment || fence.is_some() { "" } else { line });
        if comment && line.contains("-->") {
            comment = false
        }
    }
    let mut defs = vec![];
    for (i, line) in lines.iter().enumerate() {
        let depth = line.bytes().take_while(|b| *b == b'#').count();
        let raw = line
            .trim()
            .trim_start_matches('|')
            .trim_start_matches('#')
            .trim_start()
            .trim_start_matches("**");
        let id = raw
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
            .next()
            .unwrap_or("");
        if clause_id(id) && (depth > 0 || line.trim_start().starts_with(['|', '*'])) {
            defs.push((i, id, depth))
        }
    }
    let mut rows = BTreeMap::new();
    for (index, &(start, id, depth)) in defs.iter().enumerate() {
        let mut end = start + 1;
        let until = defs.get(index + 1).map_or(lines.len(), |x| x.0);
        if depth > 0 || lines[start].starts_with("**") {
            while end < until {
                let n = lines[end].bytes().take_while(|b| *b == b'#').count();
                if n > 0 && (depth == 0 || n <= depth) {
                    break;
                }
                end += 1;
            }
        }
        let body = lines[start..end].join("\n");
        let body = body.trim_end();
        let refs = body
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
            .filter(|r| r.starts_with("FR-") && clause_id(r) && *r != id)
            .collect::<BTreeSet<_>>();
        let part = json!({"id":id,"kind":if id.starts_with("AC-"){"ac"}else{"fr"},"line":start+1,
            "hash":hash(body.as_bytes()),"bytes":body.len(),"refs":refs,"materials":[]});
        if rows.insert(id.to_string(), part).is_some() {
            return Err(invalid("条款定义重复").at(id));
        }
    }
    Ok(rows)
}
pub(super) fn review(head: &Value, text: &str, c: &Capture) -> Value {
    let current = fragments(text).unwrap_or_default();
    let mut changed = BTreeSet::new();
    let mut unavailable = BTreeSet::new();
    let parts = items(head, "parts");
    let ids: BTreeSet<_> = parts.iter().map(|p| field(p, "id")).collect();
    for p in parts {
        let id = field(p, "id");
        if current.get(id).is_none_or(|f| f["hash"] != p["hash"]) {
            changed.insert(id);
            unavailable.insert(id);
        }
        if items(p, "materials").iter().any(|key| {
            !items(head, "materials").iter().any(|m| {
                m["key"] == *key
                    && c.files
                        .get(field(m, "path"))
                        .is_some_and(|f| f["sha256"] == m["sha256"])
                    && items(m, "inputs").iter().all(|i| {
                        c.files
                            .get(field(i, "path"))
                            .is_some_and(|f| f["sha256"] == i["sha256"])
                    })
            })
        }) {
            unavailable.insert(id);
        }
    }
    for id in current.keys() {
        if !ids.contains(id.as_str()) {
            changed.insert(id);
        }
    }
    loop {
        let size = unavailable.len();
        for p in parts {
            if items(p, "refs").iter().any(|r| {
                r.as_str()
                    .is_none_or(|id| !ids.contains(id) || unavailable.contains(id))
            }) {
                unavailable.insert(field(p, "id"));
            }
        }
        if size == unavailable.len() {
            break;
        }
    }
    json!({"scope":ids,"digest":head["version"],"changed":changed,"unavailable":unavailable})
}

// Never treat an unknown affected range as independent of the selected rules.
pub(super) fn check_questions(
    meta: &Value,
    gaps: &[Value],
    selected: &BTreeSet<String>,
    answers: &BTreeSet<&str>,
) -> Result<()> {
    for q in items(meta, "questions") {
        let id = field(q, "id");
        let answered = answers.contains(id);
        if !answered && !gaps.iter().any(|g| g["questionId"] == id) {
            continue;
        }
        let impact = field(q, "affectedScope");
        let refs: Vec<_> = impact
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
            .filter(|r| clause_id(r))
            .collect();
        if refs.is_empty()
            || impact.contains(['~', '～', '至', '—'])
            || (answered && refs.iter().any(|r| !selected.contains(*r)))
            || (!answered && refs.iter().any(|r| selected.contains(*r)))
        {
            return Err(invalid("题目影响范围不完整、尚未解决或超出采用范围").at(id));
        }
    }
    if gaps.iter().any(|g| g["state"] == "removed") {
        return Err(invalid("问题已移除，须先核对原影响范围"));
    }
    Ok(())
}

pub(super) fn adopt(
    text: &str,
    c: &Capture,
    ids: &BTreeSet<String>,
    targets: &BTreeSet<String>,
    events: &[&Value],
    mut event: Value,
) -> Result<Value> {
    let prior = head(events)?;
    let full = events.iter().rev().find(|e| e["kind"] == "confirm");
    let rows = fragments(text)?;
    let mut parts = BTreeMap::new();
    let mut materials = BTreeMap::new();
    if let Some(p) = prior {
        for part in items(p, "parts") {
            parts.insert(field(part, "id").to_owned(), part.clone());
        }
        for m in items(p, "materials") {
            materials.insert(field(m, "key").to_owned(), m.clone());
        }
    }
    let mut bound = BTreeSet::new();
    for target in targets {
        for path in c
            .groups
            .get(target)
            .ok_or_else(|| invalid("所选交互或原型不可核实").at(target))?
        {
            let f = &c.files[path];
            let mut m = json!({"path":path,"size":f["size"],"sha256":f["sha256"],"inputs":[]});
            let key = hash(m.to_string().as_bytes());
            m["key"] = json!(key);
            bound.insert(key.clone());
            materials.insert(key, m);
        }
    }
    if ids.is_empty() || ids.len() > 5000 || bound.len() > 500 {
        return Err(invalid("请核实采用的条款与材料范围"));
    }
    if ids.iter().any(|id| !clause_id(id)) {
        return Err(invalid("仅接受明确的 FR 或 AC 编号"));
    }
    let source = hash(text.as_bytes());
    for id in ids {
        let mut part = rows
            .get(id)
            .ok_or_else(|| invalid("找不到唯一的 FR 标题或 AC 表格行").at(id))?
            .clone();
        if items(&part, "refs")
            .iter()
            .any(|v| v.as_str().is_none_or(|r| !ids.contains(r)))
        {
            return Err(invalid("未覆盖采用条款所依赖的共用规则").at(id));
        }
        if part["kind"] == "ac" && items(&part, "refs").is_empty() {
            return Err(invalid("验收缺少明确规则关联").at(id));
        }
        part["source"] = json!(source);
        part["materials"] = json!(bound);
        parts.insert(id.clone(), part);
    }
    let next: Vec<_> = parts.into_values().collect();
    for p in &next {
        if !ids.contains(field(p, "id"))
            && items(p, "refs").iter().any(|r| {
                let id = r.as_str().unwrap_or("");
                ids.contains(id)
                    && prior.is_some_and(|h| {
                        items(h, "parts")
                            .iter()
                            .any(|o| o["id"] == *r && o["hash"] != rows[id]["hash"])
                    })
            })
        {
            return Err(invalid("已采用条款共用规则被修改，先核实受影响范围").at(field(p, "id")));
        }
    }
    materials.retain(|k, _| {
        next.iter()
            .any(|p| items(p, "materials").iter().any(|v| v == k))
    });
    event["parent"] = prior
        .map(|p| p["version"].clone())
        .or_else(|| full.map(|p| p["artifactDigest"].clone()))
        .unwrap_or_default();
    event["version"] = json!(version(&next));
    event["parts"] = json!(next);
    event["materials"] = json!(materials.into_values().collect::<Vec<_>>());
    event["exclusions"] = json!([]);
    Ok(event)
}
