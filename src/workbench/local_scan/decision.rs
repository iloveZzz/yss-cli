use super::{approval::*, *};
use crate::{
    cancel::Cancellation,
    fs::{self as guarded, FileSnapshot, Root},
    model::RelPath,
    workbench::instance_registry::{
        discover_live_instances, instance_has_repo, resolve_explicit_root,
    },
};
use serde::Deserialize;
use std::io::Read;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Answer,
    Confirm,
    Adopt,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    answer: String,
    #[serde(default)]
    supersedes: BTreeSet<String>,
    #[serde(default)]
    reuse: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct History {
    decided_at: String,
    recorded_by: String,
    still_effective: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    authority: String,
    basis: String,
    request_id: String,
    actor: String,
    action: Action,
    #[serde(default)]
    complete: bool,
    #[serde(default)]
    answers: BTreeMap<String, Answer>,
    #[serde(default)]
    clauses: BTreeSet<String>,
    #[serde(default)]
    materials: BTreeSet<String>,
    history: Option<History>,
}
fn actor_valid(s: &str) -> bool {
    !s.trim().is_empty() && s.chars().count() <= 200 && !s.contains(['\n', '\r', '/', '\\'])
}
fn conflict(m: &str) -> YssError {
    YssError::new(ErrorCode::Conflict, m)
}
fn timestamp() -> String {
    let now = OffsetDateTime::now_utc();
    format!(
        "{}.{:03}Z",
        now.format(&Rfc3339).unwrap().get(..19).unwrap(),
        now.millisecond()
    )
}
fn input(path: &str) -> Result<(Request, String)> {
    let mut raw = Vec::new();
    std::io::stdin()
        .take(MAX_LEDGER_EVENT_BYTES + 1)
        .read_to_end(&mut raw)?;
    if raw.len() > MAX_LEDGER_EVENT_BYTES as usize {
        return Err(invalid("决定输入过大"));
    }
    let data: Value =
        serde_json::from_slice(&raw).map_err(|_| invalid("从标准输入读取一份 JSON 决定"))?;
    let request_hash = hash(json!([path, data]).to_string().as_bytes());
    let req: Request = serde_json::from_value(data)
        .map_err(|_| invalid("决定字段不完整或无效，见 local-decide --help"))?;
    if req.authority != "repository"
        || !actor_valid(&req.actor)
        || !identifier(&req.request_id)
        || req.basis.len() != 64
        || req.answers.len() > 100
        || (req.action == Action::Answer && req.answers.is_empty())
        || (req.action != Action::Adopt && (!req.clauses.is_empty() || !req.materials.is_empty()))
        || (req.action == Action::Adopt && req.clauses.is_empty())
    {
        return Err(invalid(
            "须明确仓库写权、实际决定人、稳定来源、材料版本及相符的采用范围",
        ));
    }
    if let Some(h) = &req.history
        && (!h.still_effective
            || !actor_valid(&h.recorded_by)
            || !h.decided_at.ends_with('Z')
            || !OffsetDateTime::parse(&h.decided_at, &Rfc3339)
                .is_ok_and(|t| t <= OffsetDateTime::now_utc()))
    {
        return Err(invalid(
            "补记须核实原决定时点、补记人及尚未被撤销或替代的依据",
        ));
    }
    Ok((req, request_hash))
}
fn event(req: &Request, path: &str, kind: &str, key: &str, origin: &Value) -> Value {
    let id = hash(
        json!(["local-decision-v1", path, req.request_id, kind, key])
            .to_string()
            .as_bytes(),
    );
    let at = req
        .history
        .as_ref()
        .map_or(field(origin, "recordedAt"), |h| &h.decided_at);
    json!({"schemaVersion":1,"kind":kind,"specPath":path,"id":&id[..32],"actor":req.actor,"createdAt":at,"origin":origin})
}
fn answer_questions(
    meta: &mut Value,
    path: &str,
    req: &Request,
    events: &[&Value],
    origin: &Value,
) -> Result<Vec<Value>> {
    let mut added = vec![];
    for (id, a) in &req.answers {
        if a.answer.trim().is_empty() || a.answer.len() > 16384 || a.answer.contains("-->") {
            return Err(invalid("需要已落实到条款的明确结论").at(id));
        }
        let q = meta["questions"]
            .as_array_mut()
            .and_then(|qs| qs.iter_mut().find(|q| q["id"] == *id))
            .ok_or_else(|| invalid("问题已变更或不存在").at(id))?;
        let active = leaves(q, events);
        let linked = field(q, "appliedDecisionId");
        if !linked.is_empty()
            && !events
                .iter()
                .any(|e| e["id"] == linked && e["questionId"] == *id)
        {
            return Err(conflict("原答复关联暂不可核实，不能覆盖").at(id));
        }
        let parents: BTreeSet<_> = active.iter().map(|e| field(e, "id").to_owned()).collect();
        let same = active
            .iter()
            .all(|e| e["responseKind"] == "answer" && e["answer"] == a.answer);
        let saved = active
            .iter()
            .find(|e| e["origin"]["requestHash"] == origin["requestHash"]);
        let applied = if let Some(e) = saved {
            field(e, "id").to_owned()
        } else if !active.is_empty() && same && a.supersedes.is_empty() {
            let existing = active
                .iter()
                .find(|e| e["id"] == linked)
                .unwrap_or_else(|| active.last().unwrap());
            field(existing, "id").to_owned()
        } else {
            if parents != a.supersedes
                || a.reuse.is_some()
                || (req.history.is_some() && !parents.is_empty())
            {
                return Err(conflict("须复用有效答复或明确裁决所有相斥的当前答复").at(id));
            }
            let mut e = event(req, path, "questionDecision", id, origin);
            let mut details = json!({"questionId":id,"questionDigest":question_digest(q),"answer":a.answer,
                "responseKind":"answer","reason":"","impact":"","excludedScope":"","reviewAt":"","reviewWhen":"",
                "reviewUtcOffsetMinutes":0,"parentIds":parents});
            e.as_object_mut()
                .unwrap()
                .append(details.as_object_mut().unwrap());
            let key = field(&e, "id").to_owned();
            added.push(e);
            key
        };
        if a.reuse.as_ref().is_some_and(|key| key != &applied) {
            return Err(conflict("指定答复并非当前生效依据").at(id));
        }
        if q["status"] != "resolved"
            || q["appliedDecisionId"] != applied
            || field(q, "resolution").trim().is_empty()
        {
            q["status"] = json!("resolved");
            q["appliedDecisionId"] = json!(applied);
            q["resolution"] = json!(a.answer);
        }
    }
    Ok(added)
}

fn replace_metadata(text: &str, original: &Value, meta: &Value) -> Result<String> {
    if original == meta {
        return Ok(text.to_string());
    }
    let old = extract_yss_spec_blocks(text);
    let replacement = serde_json::to_string_pretty(meta).map_err(|_| invalid("元数据无法编码"))?;
    let replacement = if text.contains("\r\n") {
        replacement.replace('\n', "\r\n")
    } else {
        replacement
    };
    let start = text
        .find("<!-- yss-spec")
        .ok_or_else(|| invalid("缺少唯一元数据"))?;
    let updated = format!(
        "{}{}",
        &text[..start],
        text[start..].replacen(&old[0].1, &replacement, 1)
    );
    if updated.len() > MAX_SPEC_BYTES as usize || replacement.contains("-->") {
        return Err(invalid("写回后元数据超限或有歧义"));
    }
    Ok(updated)
}
fn publish(repo: &Root, path: &RelPath, prior: &FileSnapshot, bytes: &[u8]) -> Result<()> {
    let mode = prior.descriptor().map_or(0o644, |f| f.mode);
    let tmp = RelPath::new(format!(".yss/.decision-{}.tmp", guarded::unique_id()?))?;
    let snapshot = repo.create_file(&tmp, bytes, mode)?;
    if let Err(e) = repo.rename(&tmp, path, prior, prior != &FileSnapshot::Missing) {
        let _ = repo.remove(&tmp, &snapshot);
        return Err(e);
    }
    Ok(())
}
fn save(repo: &Root, e: &Value) -> Result<()> {
    let dir = RelPath::new(".yss/spec-ledger")?;
    if repo.inspect(&dir)? == FileSnapshot::Missing {
        repo.create_dir(&dir)?;
    }
    let name = dir.join(&format!("{}-{}.json", field(e, "kind"), field(e, "id")))?;
    let data = format!("{}\n", serde_json::to_string_pretty(e).unwrap());
    if data.len() > MAX_LEDGER_EVENT_BYTES as usize || !valid_event(e) {
        return Err(invalid("账本事件格式或大小超限"));
    }
    publish(repo, &name, &FileSnapshot::Missing, data.as_bytes())?;
    if repo.read_checked(&name, MAX_LEDGER_EVENT_BYTES)?.bytes != data.as_bytes() {
        return Err(conflict("账本落盘未能核对"));
    }
    Ok(())
}

pub(crate) fn decide(root: &Path, raw: &str, cancel: &Cancellation) -> Result<Value> {
    let root = resolve_explicit_root(root)?;
    let path = normalize_rel_input(raw)?;
    if !is_markdown_path(&path) || path.split('/').any(|s| s.eq_ignore_ascii_case(".yss")) {
        return Err(invalid("需要主规格相对路径"));
    }
    let (req, request_hash) = input(&path)?;
    let report = discover_live_instances(Some(&root), true, cancel)?;
    if report
        .instances
        .iter()
        .any(|inst| instance_has_repo(inst, &root, false, true))
    {
        return Err(conflict(
            "工程已在运行中的工作台登记，请核对原实例、工程状态、作业锁及决定并使用在线入口",
        ));
    }
    let rel = RelPath::new(&path)?;
    let repo = Root::open(&root)?;
    let before = repo.read_checked_single_link(&rel, MAX_SPEC_BYTES)?;
    let text = std::str::from_utf8(&before.bytes).map_err(|_| invalid("主规格需要 UTF-8"))?;
    let original = parse(&path, text)?;
    let ledger = scan_repo_ledger(&root);
    let observed = events(&root, &path, &ledger)?;
    let prior = scope::head(&observed)?;
    let cap = materials::capture(&root, &path, text, &original);
    let current = basis(&path, &cap, &observed);
    let mut origin = json!({
        "requestId":req.request_id,"requestHash":request_hash,
        "sourceDigest":hash(text.as_bytes()),"recordedAt":timestamp()
    });
    let mut completed = false;
    let mut retry = false;
    for e in &ledger.events {
        if e["origin"]["requestId"] == req.request_id || e["operation"] == req.request_id {
            if e["specPath"] != path || e["origin"]["requestHash"] != request_hash {
                return Err(conflict("请求标识已用于不同版本、目标或决定"));
            }
            retry = true;
            origin = e["origin"].clone();
            completed |= e["kind"] == "confirm" || e["kind"] == "adoptScope";
        }
    }
    // Resume an interrupted write only on its exact preimage or predicted postimage.
    // The accepted file and every *other* operation must still match.
    let external: Vec<_> = observed
        .iter()
        .copied()
        .filter(|e| e["origin"]["requestHash"] != request_hash)
        .collect();
    let remaining = basis(&path, &cap, &external);
    if completed {
        return Ok(json!({"changed":false,"previousRequestObserved":true,
            "contentStatus":original["contentStatus"],"approval":inspect(&root,&path,text,&ledger)}));
    }
    if req.basis != remaining && (!retry || origin["afterBasis"] != remaining) {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "来源、材料或决定已变化，保留原决定并核对差异",
        ));
    }
    if let Some(h) = &req.history {
        if observed.iter().any(|e| {
            matches!(field(e, "kind"), "confirm" | "adoptScope")
                && field(e, "createdAt") > h.decided_at.as_str()
        }) {
            return Err(conflict("存在后续采用决定，不能用旧依据替换"));
        }
        origin["recordedBy"] = json!(h.recorded_by);
    }
    let mut meta = original.clone();
    let mut added = answer_questions(&mut meta, &path, &req, &observed, &origin)?;
    let mut projected = observed.clone();
    projected.extend(added.iter());
    let (scope, gaps) = questions(&meta, &projected);
    if req.complete {
        if !gaps.is_empty() || !cap.errors.is_empty() {
            return Err(conflict("仍有问题依据或材料未核实，不能标为就绪"));
        }
        meta["contentStatus"] = json!("ready");
    }
    let updated = replace_metadata(text, &original, &meta)?;
    let after = materials::capture(&root, &path, &updated, &meta);
    let expected = basis(&path, &after, &external);
    if retry && origin["afterBasis"] != expected {
        return Err(conflict("恢复结果与原决定不一致"));
    }
    origin["afterBasis"] = json!(expected);
    for e in &mut added {
        e["origin"] = origin.clone();
        let previous = items(&original, "questions")
            .iter()
            .find(|q| q["id"] == e["questionId"])
            .unwrap();
        if req.history.is_none()
            && !field(previous, "resolution").trim().is_empty()
            && previous["appliedDecisionId"].is_null()
            && leaves(previous, &observed).is_empty()
        {
            e["origin"]["adoptedConclusion"] = json!(true);
        } else {
            e["origin"]
                .as_object_mut()
                .unwrap()
                .remove("adoptedConclusion");
        }
    }
    origin.as_object_mut().unwrap().remove("adoptedConclusion");
    let latest = observed.iter().rev().find(|e| e["kind"] == "confirm");
    let matched = prior.is_none()
        && gaps.is_empty()
        && after.errors.is_empty()
        && meta["contentStatus"] == "ready"
        && latest.is_some_and(|e| matches(e, &path, &scope, &after));
    if req.action == Action::Adopt {
        scope::check_questions(
            &meta,
            &gaps,
            &req.clauses,
            &req.answers.keys().map(String::as_str).collect(),
        )?;
    }
    let mut decision = None;
    if req.action == Action::Confirm && !matched {
        if meta["contentStatus"] != "ready" || !gaps.is_empty() || !after.errors.is_empty() {
            return Err(conflict(
                "整稿尚未就绪，请核对问题关联、适用设计和验收，独立范围可单独办理",
            ));
        }
        let mut e = event(&req, &path, "confirm", "", &origin);
        e["scope"] = json!(scope);
        e["artifactDigest"] = json!(after.digest(&scope, false, None));
        e["normalizedDigest"] = json!(after.digest(&scope, true, None));
        e["files"] = json!(after.files.values().collect::<Vec<_>>());
        decision = Some(e);
    } else if req.action == Action::Adopt && !matched {
        let mut e = event(&req, &path, "adoptScope", "", &origin);
        e["operation"] = json!(req.request_id);
        e["decision"] = json!(req.request_id);
        e["group"] = json!("selected");
        e["requestHash"] = json!(request_hash);
        let e = scope::adopt(&updated, &after, &req.clauses, &req.materials, &observed, e)?;
        if prior.is_none_or(|p| p["version"] != e["version"]) {
            decision = Some(e)
        }
    }
    if let Some(e) = &decision
        && observed.iter().any(|prior| {
            matches!(field(prior, "kind"), "confirm" | "adoptScope")
                && field(prior, "createdAt") >= field(e, "createdAt")
        })
    {
        return Err(conflict(
            "已有同时或更晚的采用依据，须先核对原决定及本机时间",
        ));
    }
    let changed = updated != text || !added.is_empty() || decision.is_some();
    if changed {
        if fs::symlink_metadata(root.join(&path))?
            .permissions()
            .readonly()
        {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "主规格为只读，未写入决定",
            ));
        }
        for e in added.iter().chain(decision.iter()) {
            if !valid_event(e)
                || serde_json::to_vec_pretty(e).unwrap().len() + 1 > MAX_LEDGER_EVENT_BYTES as usize
            {
                return Err(invalid("决定不符合仓库账本格式或大小限制"));
            }
        }
        let mut projected = observed.clone();
        projected.extend(added.iter());
        let lock = guarded::lock_root(&root)?;
        let repo = &lock.root;
        if !crate::transaction::status(&root)?.pending.is_empty() {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "工程有未恢复事务，保留原决定",
            ));
        }
        let latest = scan_repo_ledger(&root);
        let locked = events(&root, &path, &latest)?;
        if repo.inspect(&rel)? != before.snapshot
            || basis(
                &path,
                &materials::capture(&root, &path, text, &original),
                &locked,
            ) != current
        {
            return Err(conflict("加锁后发现来源或账本已变化"));
        }
        cancel.check()?;
        // A file must never point to an uncommitted answer. A complete confirmation is last.
        for e in &added {
            save(repo, e)?
        }
        if updated != text {
            publish(repo, &rel, &before.snapshot, updated.as_bytes())?
        }
        let reread = repo.read_checked_single_link(&rel, MAX_SPEC_BYTES)?;
        let actual = scan_repo_ledger(&root);
        let saved = events(&root, &path, &actual)?;
        if reread.bytes != updated.as_bytes()
            || saved.len() != projected.len()
            || !projected.iter().all(|e| saved.contains(e))
            || basis(
                &path,
                &materials::capture(&root, &path, &updated, &meta),
                &[],
            ) != basis(&path, &after, &[])
        {
            return Err(conflict("回写期间来源、账本或材料已变化，请复查已保存项"));
        }
        if let Some(e) = &decision {
            save(repo, e)?
        }
    }
    let result = execute(&root, Some(&path))?;
    let state = field(&result["approval"], "state");
    if (req.action == Action::Confirm && state != "confirmed")
        || (req.action == Action::Adopt
            && !matches!(state, "confirmed" | "partial" | "partialNeedsReview"))
    {
        return Err(conflict(
            "回读未核实目标版本，请按 local-scan 复查已保存项和并发变化",
        ));
    }
    Ok(
        json!({"changed":changed,"approval":result["approval"],"contentStatus":result["contentStatus"],
        "savedAnswers":added.iter().map(|e|&e["id"]).collect::<Vec<_>>(),"savedDecision":decision.as_ref().map(|e|&e["id"])}),
    )
}
