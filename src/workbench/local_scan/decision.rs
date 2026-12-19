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
    Confirm,
    Adopt,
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
    if data["action"] == "answer" || data.get("answers").is_some() || data.get("complete").is_some()
    {
        return Err(super::super::retired());
    }
    let request_hash = hash(json!([path, data]).to_string().as_bytes());
    let req: Request = serde_json::from_value(data)
        .map_err(|_| invalid("决定字段不完整或无效，见 local-decide --help"))?;
    if req.authority != "repository"
        || !actor_valid(&req.actor)
        || !identifier(&req.request_id)
        || req.basis.len() != 64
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
fn event(req: &Request, path: &str, kind: &str, origin: &Value) -> Value {
    let id = hash(
        json!(["local-decision-v1", path, req.request_id, kind, ""])
            .to_string()
            .as_bytes(),
    );
    let at = req
        .history
        .as_ref()
        .map_or(field(origin, "recordedAt"), |h| &h.decided_at);
    json!({"schemaVersion":1,"kind":kind,"specPath":path,"id":&id[..32],"actor":req.actor,"createdAt":at,"origin":origin})
}
fn publish(repo: &Root, path: &RelPath, bytes: &[u8]) -> Result<()> {
    let tmp = RelPath::new(format!(".yss/.decision-{}.tmp", guarded::unique_id()?))?;
    let snapshot = repo.create_file(&tmp, bytes, 0o644)?;
    if let Err(e) = repo.rename(&tmp, path, &FileSnapshot::Missing, false) {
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
    publish(repo, &name, data.as_bytes())?;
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
            "工程已在运行中的工作台登记，不能绕过原实例的工程和作业保护。可在原会话按授权修订条款。",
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
    for e in &ledger.events {
        if e["origin"]["requestId"] == req.request_id || e["operation"] == req.request_id {
            if e["specPath"] != path
                || e["origin"]["requestHash"] != request_hash
                || !matches!(field(e, "kind"), "confirm" | "adoptScope")
            {
                return Err(conflict("请求标识已用于不同版本、目标或决定"));
            }
            return Ok(json!({"changed":false,"previousRequestObserved":true,
                "approval":inspect(&root,&path,text,&ledger)}));
        }
    }
    if req.basis != current {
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
    let scope = effective_scope(&original, &observed)?;
    let scope = scope.as_str();
    let latest = observed.iter().rev().find(|e| e["kind"] == "confirm");
    let matched = prior.is_none()
        && cap.errors.is_empty()
        && latest.is_some_and(|e| matches(e, &path, scope, &cap));
    let mut decision = None;
    if req.action == Action::Confirm && !matched {
        if !cap.errors.is_empty() {
            return Err(conflict("整稿材料尚无法核实，保留原决定"));
        }
        let mut e = event(&req, &path, "confirm", &origin);
        e["scope"] = json!(scope);
        e["artifactDigest"] = json!(cap.digest(scope, false, None));
        e["normalizedDigest"] = json!(cap.digest(scope, true, None));
        e["files"] = json!(cap.files.values().collect::<Vec<_>>());
        decision = Some(e);
    } else if req.action == Action::Adopt && !matched {
        let mut e = event(&req, &path, "adoptScope", &origin);
        e["operation"] = json!(req.request_id);
        e["decision"] = json!(req.request_id);
        e["group"] = json!("selected");
        e["requestHash"] = json!(request_hash);
        let e = scope::adopt(text, &cap, &req.clauses, &req.materials, &observed, e)?;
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
    if let Some(e) = &decision {
        if fs::symlink_metadata(root.join(&path))?
            .permissions()
            .readonly()
        {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "主规格为只读，未写入决定",
            ));
        }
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
        save(repo, e)?;
    }
    let result = execute(&root, Some(&path))?;
    let approval = &result["approval"];
    let expected = decision.as_ref().or(prior).or(latest.copied());
    if (req.action == Action::Confirm && approval["matchesEntireDocument"] != true)
        || expected.is_none_or(|e| approval["decision"]["id"] != e["id"])
        || approval["sourceDigest"] != hash(text.as_bytes())
    {
        return Err(conflict(
            "回读未核实目标版本，请按 local-scan 复查已保存项和并发变化",
        ));
    }
    Ok(json!({"changed":decision.is_some(),"approval":approval,
        "savedDecision":decision.as_ref().map(|e|&e["id"])}))
}
