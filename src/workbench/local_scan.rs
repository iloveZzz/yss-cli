mod approval;
mod decision;
mod materials;
mod scope;
pub(crate) use decision::decide;

use crate::error::{ErrorCode, Result, YssError};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

const MAX_SPEC_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LEDGER_EVENT_BYTES: u64 = 512 * 1024;
const MAX_SPEC_FILES: usize = 500;
const MAX_LEDGER_FILES: usize = 5000;
const MAX_SPEC_DEPTH: usize = 6;
const MAX_LEDGER_DEPTH: usize = 8;

fn is_safe_rel_path(value: &str) -> bool {
    if value.is_empty()
        || value.len() > 4096
        || value.starts_with('/')
        || value.starts_with('\\')
        || value.contains('\0')
        || value.contains('\\')
        || value.contains(':')
    {
        return false;
    }
    value.split('/').all(|seg| {
        !seg.is_empty() && seg != "." && seg != ".." && !seg.eq_ignore_ascii_case(".git")
    })
}

fn is_markdown_path(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn normalize_rel_input(raw: &str) -> Result<String> {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.strip_prefix("./").unwrap_or(&normalized);
    if !is_safe_rel_path(trimmed) {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "规格路径必须是仓库内的安全相对路径，拒绝越界或非法字符",
        )
        .at(raw));
    }
    Ok(trimmed.to_owned())
}

fn read_safe_file(root: &Path, rel: &str, max_bytes: u64) -> Result<Vec<u8>> {
    let mut current = root.to_path_buf();
    for seg in rel.split('/') {
        current.push(seg);
        let meta = fs::symlink_metadata(&current).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                YssError::new(ErrorCode::InvalidInput, "文件不存在").at(rel)
            } else {
                YssError::from(e).at(rel)
            }
        })?;
        if meta.file_type().is_symlink() {
            return Err(YssError::new(ErrorCode::UnsafePath, "拒绝读取符号链接以防止越界").at(rel));
        }
    }
    let meta = fs::symlink_metadata(&current)?;
    if !meta.is_file() {
        return Err(YssError::new(ErrorCode::InvalidInput, "目标不是普通文件").at(rel));
    }
    if meta.len() > max_bytes {
        return Err(YssError::new(ErrorCode::InvalidInput, "文件大小超过允许上限").at(rel));
    }
    let canonical = fs::canonicalize(&current)?;
    if !canonical.starts_with(root) {
        return Err(YssError::new(ErrorCode::UnsafePath, "目标文件解析后超出仓库根目录").at(rel));
    }
    Ok(fs::read(&canonical)?)
}

fn extract_yss_spec_blocks(text: &str) -> Vec<(usize, String)> {
    let mut blocks = Vec::new();
    let mut search_from = 0usize;
    while let Some(rel_start) = text[search_from..].find("<!--") {
        let abs_start = search_from + rel_start;
        let after_open = &text[abs_start + 4..];
        let trimmed = after_open.trim_start();
        if let Some(rest) = trimmed.strip_prefix("yss-spec")
            && rest.starts_with(|c: char| c.is_whitespace())
            && let Some(end_idx) = rest.find("-->")
        {
            let body = rest[..end_idx].trim().to_owned();
            let line = text[..abs_start].bytes().filter(|&b| b == b'\n').count() + 1;
            blocks.push((line, body));
            search_from = abs_start + 4 + (after_open.len() - rest.len()) + end_idx + 3;
            continue;
        }
        search_from = abs_start + 4;
    }
    blocks
}

fn extract_h1_title(text: &str, fallback_path: &str) -> String {
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("# ") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                return trimmed.chars().take(200).collect();
            }
        }
    }
    Path::new(fallback_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback_path)
        .to_owned()
}

fn is_convention_main_spec(rel: &str) -> bool {
    if !rel.starts_with("docs/spec/") {
        return false;
    }
    let file_name = Path::new(rel)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    file_name == "spec.md" || file_name.ends_with("-spec.md")
}

fn companion_main_spec_candidate(root: &Path, rel: &str) -> Option<String> {
    let file_name = Path::new(rel).file_name()?.to_str()?;
    let lower = file_name.to_ascii_lowercase();
    let suffix = if lower.ends_with("-interaction.md") {
        "-interaction.md"
    } else if lower.ends_with("-design.md") {
        "-design.md"
    } else if lower == "interaction.md" {
        "interaction.md"
    } else {
        return None;
    };
    let parent = Path::new(rel).parent()?.to_str().unwrap_or("");
    let candidate_name = if suffix == "interaction.md" {
        "spec.md".to_owned()
    } else {
        format!("{}-spec.md", &file_name[..file_name.len() - suffix.len()])
    };
    let candidate_rel = if parent.is_empty() {
        candidate_name
    } else {
        format!("{parent}/{candidate_name}")
    };
    if is_safe_rel_path(&candidate_rel) && root.join(&candidate_rel).is_file() {
        Some(candidate_rel)
    } else {
        None
    }
}

struct ParsedSpecMeta {
    title: String,
    content_status: String,
    scope: String,
    errors: Vec<String>,
    warnings: Vec<String>,
    open_questions: usize,
    blocking_questions: usize,
    deferred_questions: usize,
    question_ids: Vec<String>,
}

fn validate_spec_document(rel: &str, text: &str) -> ParsedSpecMeta {
    let title = extract_h1_title(text, rel);
    let blocks = extract_yss_spec_blocks(text);
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut content_status = "unmarked".to_owned();
    let mut scope = String::new();
    let mut open_questions = 0usize;
    let mut blocking_questions = 0usize;
    let mut deferred_questions = 0usize;
    let mut question_ids = Vec::new();

    if blocks.is_empty() {
        warnings.push("未找到 <!-- yss-spec {JSON} --> 元数据块，工作台将按草稿处理。".to_owned());
        return ParsedSpecMeta {
            title,
            content_status,
            scope,
            errors,
            warnings,
            open_questions,
            blocking_questions,
            deferred_questions,
            question_ids,
        };
    }
    if blocks.len() > 1 {
        errors.push(format!(
            "检测到 {} 个 <!-- yss-spec --> 元数据块，主规格仅允许保留唯一元数据块。",
            blocks.len()
        ));
    }

    let (line, body) = &blocks[0];
    let parsed: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => {
            errors.push(format!("第 {line} 行 <!-- yss-spec --> JSON 语法错误：{e}"));
            return ParsedSpecMeta {
                title,
                content_status,
                scope,
                errors,
                warnings,
                open_questions,
                blocking_questions,
                deferred_questions,
                question_ids,
            };
        }
    };

    let Some(obj) = parsed.as_object() else {
        errors.push(format!(
            "第 {line} 行 <!-- yss-spec --> 元数据必须是 JSON 对象。"
        ));
        return ParsedSpecMeta {
            title,
            content_status,
            scope,
            errors,
            warnings,
            open_questions,
            blocking_questions,
            deferred_questions,
            question_ids,
        };
    };

    match obj.get("schemaVersion").and_then(Value::as_u64) {
        Some(1) => {}
        _ => errors.push("schemaVersion 必须为整数 1。".to_owned()),
    }

    match obj.get("scope").and_then(Value::as_str) {
        Some(s) => {
            scope = s.to_owned();
            if s.trim().is_empty() {
                warnings.push("scope 为空，确认前须补齐明确确认范围。".to_owned());
            }
        }
        None => errors.push("缺少必填字符串字段 scope。".to_owned()),
    }

    if let Some(cs) = obj.get("contentStatus") {
        match cs.as_str() {
            Some("draft" | "ready") => content_status = cs.as_str().unwrap().to_owned(),
            _ => errors.push("contentStatus 仅允许 \"draft\" 或 \"ready\"。".to_owned()),
        }
    }

    if let Some(resources_val) = obj.get("resources") {
        if let Some(arr) = resources_val.as_array() {
            for (idx, item) in arr.iter().enumerate() {
                let Some(robj) = item.as_object() else {
                    errors.push(format!("resources[{idx}] 必须是对象。"));
                    continue;
                };
                let kind = robj.get("kind").and_then(Value::as_str).unwrap_or("");
                if !matches!(kind, "supplement" | "prototype" | "interaction" | "other") {
                    errors.push(format!(
                        "resources[{idx}].kind 非法（仅允许 supplement/prototype/interaction/other）。"
                    ));
                }
                let target_type = robj.get("targetType").and_then(Value::as_str).unwrap_or("");
                if !matches!(target_type, "local" | "web") {
                    errors.push(format!(
                        "resources[{idx}].targetType 非法（仅允许 local 或 web）。"
                    ));
                }
                let target = robj.get("target").and_then(Value::as_str).unwrap_or("");
                if target.trim().is_empty() {
                    errors.push(format!("resources[{idx}].target 不能为空。"));
                }
                let usage = robj.get("usage");
                let usage_str = match usage {
                    None => None,
                    Some(v) => match v.as_str() {
                        Some("confirm" | "reference") => v.as_str(),
                        _ => {
                            errors.push(format!(
                                "resources[{idx}].usage 非法（仅允许 confirm 或 reference）。"
                            ));
                            None
                        }
                    },
                };
                if target_type == "local" && target == rel && usage_str == Some("reference") {
                    errors.push(format!(
                        "resources[{idx}] 将主规格正文自身声明为 reference（禁止）。"
                    ));
                }
                if target_type == "web" && usage_str != Some("reference") {
                    warnings.push(format!(
                        "resources[{idx}] 为未声明 reference 的外部 web 资源，确认前须替换为本地快照或显式标为 reference。"
                    ));
                }
            }
        } else {
            errors.push("resources 必须是数组。".to_owned());
        }
    }

    if let Some(questions_val) = obj.get("questions") {
        if let Some(arr) = questions_val.as_array() {
            let mut seen = BTreeSet::new();
            for (idx, item) in arr.iter().enumerate() {
                let Some(qobj) = item.as_object() else {
                    errors.push(format!("questions[{idx}] 必须是对象。"));
                    continue;
                };
                let id = qobj.get("id").and_then(Value::as_str).unwrap_or("");
                if id.is_empty() {
                    errors.push(format!("questions[{idx}].id 不能为空。"));
                } else if !seen.insert(id.to_owned()) {
                    errors.push(format!("questions 中存在重复问题 ID：{id}"));
                } else {
                    question_ids.push(id.to_owned());
                }
                let kind = qobj.get("kind").and_then(Value::as_str).unwrap_or("");
                if !matches!(kind, "research" | "decision") {
                    errors.push(format!(
                        "questions[{idx}].kind 非法（仅允许 research 或 decision）。"
                    ));
                }
                let status = qobj.get("status").and_then(Value::as_str).unwrap_or("");
                if !matches!(status, "open" | "resolved" | "deferred") {
                    errors.push(format!(
                        "questions[{idx}].status 非法（仅允许 open/resolved/deferred）。"
                    ));
                }
                let blocking = qobj
                    .get("blocking")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if status == "open" {
                    open_questions += 1;
                    if blocking {
                        blocking_questions += 1;
                    }
                } else if status == "deferred" {
                    deferred_questions += 1;
                    if blocking {
                        blocking_questions += 1;
                    }
                }
            }
        } else {
            errors.push("questions 必须是数组。".to_owned());
        }
    }

    ParsedSpecMeta {
        title,
        content_status,
        scope,
        errors,
        warnings,
        open_questions,
        blocking_questions,
        deferred_questions,
        question_ids,
    }
}

type DecisionEvent = (String, Vec<String>);
type SpecQuestionKey = (String, String);

#[derive(Default)]
struct LedgerSummary {
    events: Vec<Value>,
    anomalies: Vec<Value>,
    confirmations_by_spec: BTreeMap<String, usize>,
    decisions_by_spec_q: BTreeMap<SpecQuestionKey, Vec<DecisionEvent>>,
    rename_edges: Vec<(String, String)>,
    tampered_specs: BTreeSet<String>,
}

fn walk_dir_safe(
    root: &Path,
    dir_rel: &str,
    depth: usize,
    max_depth: usize,
    limit: usize,
    out: &mut Vec<String>,
    anomalies: Option<&mut Vec<Value>>,
) {
    let mut anomalies = anomalies;
    if depth > max_depth || out.len() >= limit {
        if let Some(list) = anomalies.as_mut() {
            list.push(json!({"path":dir_rel,"kind":"truncated"}))
        }
        return;
    }
    let dir_path = root.join(dir_rel);
    let Ok(meta) = fs::symlink_metadata(&dir_path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        if let Some(list) = anomalies.as_mut() {
            list.push(json!({ "path": dir_rel, "kind": "unsafePath", "reason": "拒绝读取符号链接目录。" }));
        }
        return;
    }
    if !meta.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(&dir_path) else {
        if let Some(list) = anomalies.as_mut() {
            list.push(json!({"path":dir_rel,"kind":"unreadable"}))
        }
        return;
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        if let Ok(name) = entry.file_name().into_string()
            && (!name.starts_with('.') || name == ".yss")
        {
            names.push(name);
        }
    }
    names.sort();
    for name in names {
        if out.len() >= limit {
            break;
        }
        let child_rel = if dir_rel.is_empty() {
            name
        } else {
            format!("{dir_rel}/{name}")
        };
        let child_path = root.join(&child_rel);
        let Ok(cmeta) = fs::symlink_metadata(&child_path) else {
            continue;
        };
        if cmeta.file_type().is_symlink() {
            if let Some(list) = anomalies.as_mut() {
                list.push(json!({ "path": child_rel, "kind": "unsafePath", "reason": "拒绝读取符号链接文件。" }));
            }
            continue;
        }
        if cmeta.is_dir() {
            walk_dir_safe(
                root,
                &child_rel,
                depth + 1,
                max_depth,
                limit,
                out,
                anomalies.as_deref_mut(),
            );
        } else if cmeta.is_file() {
            out.push(child_rel);
        }
    }
}

fn scan_repo_ledger(root: &Path) -> LedgerSummary {
    let mut summary = LedgerSummary::default();
    if fs::symlink_metadata(root.join(".yss")).is_ok_and(|s| !s.is_dir()) {
        summary
            .anomalies
            .push(json!({"path":".yss","kind":"unsafePath"}));
        return summary;
    }
    let ledger_dir = root.join(".yss/spec-ledger");
    let Ok(meta) = fs::symlink_metadata(&ledger_dir) else {
        return summary;
    };
    if meta.file_type().is_symlink() {
        summary.anomalies.push(json!({
            "path": ".yss/spec-ledger",
            "kind": "unsafePath",
            "reason": "账本目录为符号链接，已拒绝读取。"
        }));
        return summary;
    }
    if !meta.is_dir() {
        summary
            .anomalies
            .push(json!({"path":".yss/spec-ledger","kind":"unsafePath"}));
        return summary;
    }

    let mut files = Vec::new();
    walk_dir_safe(
        root,
        ".yss/spec-ledger",
        0,
        MAX_LEDGER_DEPTH,
        MAX_LEDGER_FILES,
        &mut files,
        Some(&mut summary.anomalies),
    );

    if files.len() >= MAX_LEDGER_FILES {
        summary
            .anomalies
            .push(json!({"path":".yss/spec-ledger","kind":"truncated"}));
    }
    let mut seen_events: BTreeMap<String, (String, String)> = BTreeMap::new();
    let mut valid_events: Vec<(String, Value)> = Vec::new();

    for rel in files {
        if !rel.ends_with(".json") {
            continue;
        }
        let full = root.join(&rel);
        let Ok(fmeta) = fs::symlink_metadata(&full) else {
            continue;
        };
        if fmeta.len() > MAX_LEDGER_EVENT_BYTES {
            summary.anomalies.push(json!({
                "path": rel,
                "kind": "oversized",
                "reason": "账本事件文件超过 512 KiB 上限。"
            }));
            continue;
        }
        let Ok(bytes) = read_safe_file(root, &rel, MAX_LEDGER_EVENT_BYTES) else {
            summary.anomalies.push(json!({
                "path": rel,
                "kind": "invalidJson",
                "reason": "无法读取账本事件文件。"
            }));
            continue;
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            summary.anomalies.push(json!({
                "path": rel,
                "kind": "nonUtf8",
                "reason": "账本事件文件不是合法 UTF-8。"
            }));
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(text) else {
            summary.anomalies.push(json!({
                "path": rel,
                "kind": "invalidJson",
                "reason": "账本事件 JSON 解析失败。"
            }));
            continue;
        };
        let Some(obj) = val.as_object() else {
            summary.anomalies.push(json!({
                "path": rel,
                "kind": "invalidSchema",
                "reason": "账本事件根结构必须为对象。"
            }));
            continue;
        };
        let kind = obj.get("kind").and_then(Value::as_str).unwrap_or("");
        let id = obj.get("id").and_then(Value::as_str).unwrap_or("");
        if !approval::valid_event(&val) {
            summary.anomalies.push(json!({
                "path": rel, "specPath":val["specPath"], "kind": "invalidSchema",
                "reason": "账本事件的标识、版本或必要字段无效。"
            }));
            continue;
        }
        let path_ok = match kind {
            "renameSpec" => {
                let from = obj.get("fromPath").and_then(Value::as_str).unwrap_or("");
                let to = obj.get("toPath").and_then(Value::as_str).unwrap_or("");
                is_safe_rel_path(from) && is_safe_rel_path(to) && from != to
            }
            _ => {
                let sp = obj.get("specPath").and_then(Value::as_str).unwrap_or("");
                is_safe_rel_path(sp)
            }
        };
        if !path_ok {
            summary.anomalies.push(json!({
                "path": rel,
                "kind": "unsafePath",
                "reason": "账本事件包含越界或非法相对路径。"
            }));
            continue;
        }
        let canonical_json = serde_json::to_string(&val).unwrap_or_default();
        if let Some((prev_path, prev_json)) = seen_events.get(id) {
            if prev_json != &canonical_json {
                let original: Value = serde_json::from_str(prev_json).unwrap();
                let same_path = original["specPath"] == val["specPath"];
                summary.anomalies.push(json!({
                    "path": rel, "specPath":if same_path{val["specPath"].clone()}else{Value::Null},
                    "kind": "tamperedId",
                    "reason": format!("事件 ID {id} 与 {prev_path} 内容不一致，已隔离。")
                }));
                if let Some(sp) = obj.get("specPath").and_then(Value::as_str) {
                    summary.tampered_specs.insert(sp.to_owned());
                }
                continue;
            }
            continue;
        }
        seen_events.insert(id.to_owned(), (rel.clone(), canonical_json));
        valid_events.push((rel, val));
    }

    for (_rel, val) in valid_events {
        let obj = val.as_object().unwrap();
        let kind = obj["kind"].as_str().unwrap();
        let id = obj["id"].as_str().unwrap().to_owned();
        summary.events.push(val.clone());
        match kind {
            "confirm" => {
                let sp = obj["specPath"].as_str().unwrap().to_owned();
                if !summary.tampered_specs.contains(&sp) {
                    *summary.confirmations_by_spec.entry(sp).or_insert(0) += 1;
                }
            }
            "questionDecision" => {
                let sp = obj["specPath"].as_str().unwrap().to_owned();
                let qid = obj
                    .get("questionId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                if !qid.is_empty() {
                    let parents = obj
                        .get("parentIds")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_owned)
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    summary
                        .decisions_by_spec_q
                        .entry((sp, qid))
                        .or_default()
                        .push((id, parents));
                }
            }
            "renameSpec" => {
                let from = obj["fromPath"].as_str().unwrap().to_owned();
                let to = obj["toPath"].as_str().unwrap().to_owned();
                summary.rename_edges.push((from, to));
            }
            _ => {}
        }
    }

    summary
}

fn ancestor_paths(target: &str, edges: &[(String, String)]) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    set.insert(target.to_owned());
    let mut changed = true;
    while changed {
        changed = false;
        for (from, to) in edges {
            if set.contains(to) && set.insert(from.clone()) {
                changed = true;
            }
        }
    }
    set
}

fn count_conflicts(events: &[(String, Vec<String>)]) -> bool {
    if events.len() <= 1 {
        return false;
    }
    let mut superseded = BTreeSet::new();
    for (_id, parents) in events {
        for p in parents {
            superseded.insert(p.clone());
        }
    }
    let leaves = events
        .iter()
        .filter(|(id, _)| !superseded.contains(id))
        .count();
    leaves > 1
}

pub fn execute(root: &Path, spec_path: Option<&str>) -> Result<Value> {
    let canonical_root = fs::canonicalize(root).map_err(|_| {
        YssError::new(ErrorCode::InvalidInput, "工程根目录不存在或无法访问")
            .at(root.display().to_string())
    })?;
    if !canonical_root.is_dir() {
        return Err(YssError::new(ErrorCode::InvalidInput, "工程根必须是目录")
            .at(root.display().to_string()));
    }

    if let Some(raw_spec) = spec_path {
        let rel = normalize_rel_input(raw_spec)?;
        if !is_markdown_path(&rel) {
            return Ok(json!({
                "mode": "local-offline",
                "root": canonical_root.display().to_string(),
                "path": rel,
                "kind": "ignored",
                "isSpec": false,
                "valid": true,
                "errors": [],
                "warnings": [],
            }));
        }
        let bytes = read_safe_file(&canonical_root, &rel, MAX_SPEC_BYTES)?;
        let text = std::str::from_utf8(&bytes).map_err(|_| {
            YssError::new(ErrorCode::UnsupportedFormat, "规格文件必须是 UTF-8 文本").at(&rel)
        })?;
        let has_block = text.contains("<!-- yss-spec");
        let is_main = has_block || is_convention_main_spec(&rel);
        if !is_main {
            if let Some(parent_spec) = companion_main_spec_candidate(&canonical_root, &rel) {
                return Ok(json!({
                    "mode": "local-offline",
                    "root": canonical_root.display().to_string(),
                    "path": rel,
                    "kind": "companion",
                    "isSpec": false,
                    "companionOf": parent_spec,
                    "valid": true,
                    "errors": [],
                    "warnings": [],
                }));
            }
            return Ok(json!({
                "mode": "local-offline",
                "root": canonical_root.display().to_string(),
                "path": rel,
                "kind": "document",
                "isSpec": false,
                "valid": true,
                "errors": [],
                "warnings": [],
            }));
        }
        let parsed = validate_spec_document(&rel, text);
        return Ok(json!({
            "mode": "local-offline",
            "root": canonical_root.display().to_string(),
            "path": rel,
            "kind": "spec",
            "isSpec": true,
            "title": parsed.title,
            "contentStatus": parsed.content_status,
            "scope": parsed.scope,
            "approval": approval::inspect(&canonical_root,&rel,text,&scan_repo_ledger(&canonical_root)),
            "valid": parsed.errors.is_empty(),
            "errors": parsed.errors,
            "warnings": parsed.warnings,
            "openQuestions": parsed.open_questions,
            "blockingQuestions": parsed.blocking_questions,
            "deferredQuestions": parsed.deferred_questions,
        }));
    }

    let ledger = scan_repo_ledger(&canonical_root);
    let mut candidates = Vec::new();
    walk_dir_safe(
        &canonical_root,
        "docs/spec",
        0,
        MAX_SPEC_DEPTH,
        MAX_SPEC_FILES,
        &mut candidates,
        None,
    );

    let mut specs = Vec::new();
    let mut draft_specs = 0usize;
    let mut ready_specs = 0usize;
    let mut metadata_error_specs = 0usize;
    let mut blocking_question_specs = 0usize;
    let mut conflict_specs = 0usize;

    for rel in candidates {
        if !is_markdown_path(&rel) {
            continue;
        }
        let Ok(bytes) = read_safe_file(&canonical_root, &rel, MAX_SPEC_BYTES) else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(&bytes) else {
            continue;
        };
        if !text.contains("<!-- yss-spec") && !is_convention_main_spec(&rel) {
            continue;
        }
        let parsed = validate_spec_document(&rel, text);
        let chain = ancestor_paths(&rel, &ledger.rename_edges);
        let mut ledger_confirmations = 0usize;
        let mut ledger_decisions = 0usize;
        let mut conflict_questions = 0usize;
        let mut has_tampered = false;
        for p in &chain {
            ledger_confirmations += ledger.confirmations_by_spec.get(p).copied().unwrap_or(0);
            if ledger.tampered_specs.contains(p) {
                has_tampered = true;
            }
        }
        for qid in &parsed.question_ids {
            let mut combined = Vec::new();
            for p in &chain {
                if let Some(evts) = ledger.decisions_by_spec_q.get(&(p.clone(), qid.clone())) {
                    combined.extend(evts.iter().cloned());
                }
            }
            ledger_decisions += combined.len();
            if count_conflicts(&combined) {
                conflict_questions += 1;
            }
        }

        if parsed.content_status == "ready" {
            ready_specs += 1;
        } else {
            draft_specs += 1;
        }
        if !parsed.errors.is_empty() {
            metadata_error_specs += 1;
        }
        if parsed.blocking_questions > 0 {
            blocking_question_specs += 1;
        }
        if conflict_questions > 0 || has_tampered {
            conflict_specs += 1;
        }

        specs.push(json!({
            "sourcePath": rel,
            "approval": approval::inspect(&canonical_root,&rel,text,&ledger),
            "title": parsed.title,
            "contentStatus": parsed.content_status,
            "scope": parsed.scope,
            "metadataErrors": parsed.errors,
            "warnings": parsed.warnings,
            "openQuestions": parsed.open_questions,
            "blockingQuestions": parsed.blocking_questions,
            "deferredQuestions": parsed.deferred_questions,
            "conflictQuestions": conflict_questions,
            "ledgerConfirmations": ledger_confirmations,
            "ledgerQuestionDecisions": ledger_decisions,
            "hasLedgerAnomalies": has_tampered,
        }));
    }

    Ok(json!({
        "mode": "local-offline",
        "root": canonical_root.display().to_string(),
        "specs": specs,
        "ledgerAnomalies": ledger.anomalies,
        "summary": {
            "totalSpecs": specs.len(),
            "draftSpecs": draft_specs,
            "readySpecs": ready_specs,
            "metadataErrorSpecs": metadata_error_specs,
            "blockingQuestionSpecs": blocking_question_specs,
            "conflictSpecs": conflict_specs,
            "ledgerAnomalyCount": ledger.anomalies.len(),
        },
    }))
}
