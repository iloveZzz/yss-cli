//! Translate CLI arguments to the existing Workbench HTTP contract.
use super::{
    connection::{DirectNodeSession, is_hex, random_hex_id},
    instance_registry::{
        LiveInstance, NormalizedSpecSource, canonical_string, format_other_instances_hint,
        instance_has_spec_source, normalize_spec_source_path, resolve_explicit_root,
        shell_quote_data_dir,
    },
    model::Stage,
};
use crate::{
    cli::{
        WorkbenchClausesArgs, WorkbenchCommand, WorkbenchQueryArgs, WorkbenchResponseArgs,
        WorkbenchSpecAdvanceArgs, WorkbenchSpecSelector,
    },
    error::{ErrorCode, Result, YssError},
    fs::Root,
    model::RelPath,
};
use serde_json::{Value, json};
use std::{fs, io::Read, path::Path, time::Duration};
fn read_json_input(input: &str, limit: u64) -> Result<Vec<u8>> {
    if input == "-" {
        let mut bytes = Vec::new();
        std::io::stdin().take(limit + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > limit {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "工作台输入超过大小限制",
            ));
        }
        Ok(bytes)
    } else {
        let path = crate::fs::absolute(Path::new(input))?;
        let parent = path
            .parent()
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "输入路径无效"))?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "输入文件名无效"))?;
        Ok(Root::open(&fs::canonicalize(parent)?)?
            .read_checked(&RelPath::new(name)?, limit)?
            .bytes)
    }
}
fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn encode_uri_segment(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn resolve_spec_id_on_session(
    direct: &DirectNodeSession,
    selector: &WorkbenchSpecSelector,
    pre_normalized: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<String> {
    resolve_spec_id_on_session_opts(
        direct,
        selector,
        pre_normalized,
        other_live_instances,
        false,
    )
}

fn resolve_spec_id_on_session_opts(
    direct: &DirectNodeSession,
    selector: &WorkbenchSpecSelector,
    pre_normalized: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
    allow_inactive: bool,
) -> Result<String> {
    if let Some(id) = &selector.spec_id {
        return Ok(id.clone());
    }
    let norm = match pre_normalized {
        Some(n) => n.clone(),
        None => normalize_spec_source_path(
            selector.root.as_deref(),
            selector.source.as_deref().unwrap_or(""),
        )?,
    };
    let query_url = format!(
        "/api/specs/resolve?root={}&source={}",
        encode_uri_segment(&norm.root_str),
        encode_uri_segment(&norm.source),
    );
    let resp = direct.call(&query_url, None)?;
    if resp.get("found").and_then(Value::as_bool) == Some(true) {
        let project_active = resp
            .get("projectActive")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let spec_active = resp
            .get("specActive")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        if (!project_active || !spec_active) && !allow_inactive {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "该规格或所属工程已停用，请先从原入口恢复",
            )
            .at(&norm.source)
            .context("dataDir", direct.data_dir()));
        }
        if let Some(spec_id) = resp.get("specId").and_then(Value::as_str) {
            return Ok(spec_id.to_owned());
        }
    }

    let mut err = YssError::new(
        ErrorCode::NotFound,
        format!(
            "未在当前工作台找到已登记的主规格 `{}`；若为新建主规格请先执行 `yss workbench register`，若为主规格改名请先在工作台修改原记录路径后再刷新",
            norm.source
        ),
    )
    .at(&norm.source)
    .context("dataDir", direct.data_dir());

    let alt_matches: Vec<&LiveInstance> = other_live_instances
        .iter()
        .filter(|inst| instance_has_spec_source(inst, &norm.root, &norm.source, true))
        .collect();
    if !alt_matches.is_empty() {
        let hints: Vec<String> = alt_matches
            .iter()
            .map(|inst| {
                format!(
                    "yss workbench --data-dir {}",
                    shell_quote_data_dir(&inst.data_dir_str)
                )
            })
            .collect();
        err = err.context(
            "hint",
            format!(
                "本机其他运行中工作台存在该主规格，可显式指定：{}",
                hints.join(" 或 ")
            ),
        );
    } else if !other_live_instances.is_empty() {
        err = err.context("hint", format_other_instances_hint(other_live_instances));
    }
    Err(err)
}

pub(super) fn validate_clauses_args(args: &WorkbenchClausesArgs) -> Result<()> {
    let selectors = usize::from(args.spec_id.is_some())
        + usize::from(args.source.is_some())
        + usize::from(args.team_spec_id.is_some());
    if selectors > 1 {
        return Err(YssError::new(
            ErrorCode::Argument,
            "--spec-id、--source 与 --team-spec-id 三者互斥，单 Spec 查询请至多指定一项",
        ));
    }
    if args.limit == 0 || args.limit > 200 {
        return Err(YssError::new(
            ErrorCode::Argument,
            "--limit 须在 1 到 200 之间",
        ));
    }
    Ok(())
}

fn run_clauses_direct(
    direct: &DirectNodeSession,
    c: &WorkbenchClausesArgs,
    pre_normalized_source: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<Value> {
    if let Some(team_id) = c.team_spec_id.as_deref() {
        if team_id.trim().is_empty() {
            return Err(YssError::new(
                ErrorCode::Argument,
                "--team-spec-id 不能为空",
            ));
        }
        return direct.call(
            &format!(
                "/api/team/specs/{}/clauses",
                encode_uri_segment(team_id.trim())
            ),
            None,
        );
    }

    if c.spec_id.is_some() || c.source.is_some() {
        let selector = WorkbenchSpecSelector {
            spec_id: c.spec_id.clone(),
            source: c.source.clone(),
            root: c.root.clone(),
        };
        let spec_id = resolve_spec_id_on_session_opts(
            direct,
            &selector,
            pre_normalized_source,
            other_live_instances,
            c.include_inactive,
        )?;
        let url = format!(
            "/api/specs/{}/clauses?scope={}&includeInactive={}",
            encode_uri_segment(&spec_id),
            encode_uri_segment(&c.scope),
            if c.include_inactive { "true" } else { "false" },
        );
        return direct.call(&url, None);
    }

    // Global scoped clauses query
    let mut project_ids = c.project_ids.clone();
    if project_ids.is_empty()
        && let Some(root) = c.root.as_deref()
    {
        let abs_root = resolve_explicit_root(root)?;
        let target_root = canonical_string(&abs_root);
        let projects_resp = direct.call("/api/projects", None)?;
        if let Some(items) = projects_resp.get("items").and_then(Value::as_array) {
            for item in items {
                let Some(rp) = item.get("rootPath").and_then(Value::as_str) else {
                    continue;
                };
                if canonical_string(Path::new(rp)) == target_root
                    && let Some(pid) = item.get("id").and_then(Value::as_str)
                {
                    project_ids.push(pid.to_owned());
                }
            }
        }
    }

    let mut payload = json!({
        "dimension": c.dimension,
        "q": c.q,
        "projectIds": project_ids,
        "teamProjectIds": c.team_project_ids,
        "specIds": c.spec_ids,
        "statusBuckets": c.status_buckets,
        "authoritySources": c.authority_sources,
        "coverage": if c.uncovered_only { "uncovered" } else { "all" },
        "activity": c.activity,
        "includeClosed": c.include_closed,
        "offset": c.offset,
        "limit": c.limit,
    });
    if c.pending_oq_only {
        payload["hasPendingOq"] = json!(true);
    }
    if c.drift_only {
        payload["hasDrift"] = json!(true);
    }
    direct.call("/api/clauses/query", Some(&payload))
}

fn run_query_direct(direct: &DirectNodeSession, q: &WorkbenchQueryArgs) -> Result<Value> {
    let payload = json!({
        "query": {
            "entity": "spec",
            "progressBasis": q.progress_basis,
            "q": q.q,
            "projectIds": q.project_ids,
            "specIds": q.spec_ids,
            "stages": q.stages,
            "statuses": q.statuses,
            "activity": q.activity,
            "includeClosed": q.include_closed,
            "sourceProblemsOnly": q.source_problems_only,
            "contentStatuses": q.content_statuses,
            "reminderKinds": q.reminder_kinds,
            "needsReconfirmation": q.needs_reconfirmation,
            "attention": q.attention,
            "sort": q.sort,
        },
        "offset": 0,
        "limit": 200,
    });
    direct.call("/api/work-items", Some(&payload))
}

fn read_spec_revision(direct: &DirectNodeSession, spec_id: &str) -> Result<u64> {
    let status = direct.call(
        &format!("/api/specs/{}/status", encode_uri_segment(spec_id)),
        None,
    )?;
    status
        .get("revision")
        .and_then(Value::as_u64)
        .ok_or_else(|| YssError::new(ErrorCode::Io, "无法读取当前工作台修订号"))
}

fn matched_receipt(
    direct: &DirectNodeSession,
    request_id: &str,
    body: &Value,
) -> Result<Option<Value>> {
    let path = format!("/api/receipts/{}/match", encode_uri_segment(request_id));
    let matched = direct.call(&path, Some(body))?;
    if matched["found"] == false {
        return Ok(None);
    }
    if matched["matches"] != true || !matched["result"].is_object() {
        return Err(YssError::new(
            ErrorCode::Conflict,
            "请求号已被使用或目标归属不明，请核对原请求。",
        ));
    }
    Ok(Some(matched["result"].clone()))
}

// An uncertain response is safe to look up. Never replay the mutation.
fn submit_command(direct: &DirectNodeSession, payload: &Value) -> Result<Value> {
    let id = payload["requestId"]
        .as_str()
        .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "缺少请求号"))?;
    match direct.call("/api/commands", Some(payload)) {
        Err(error) if matches!(error.code, ErrorCode::Io | ErrorCode::NotReady) => {
            if let Ok(Some(receipt)) = matched_receipt(direct, id, payload) {
                return Ok(receipt);
            }
            Err(error
                .context("requestId", id)
                .context("hint", "请先在同一工作台核对原请求回执，勿重复提交。"))
        }
        result => result,
    }
}

fn run_spec_advance_direct(
    direct: &DirectNodeSession,
    spec_id: &str,
    args: &WorkbenchSpecAdvanceArgs,
) -> Result<Value> {
    if !valid_identifier(&args.request_id) {
        return Err(YssError::new(
            ErrorCode::Argument,
            "request-id 格式无效（须为字母数字开头的 1~128 位标识）",
        ));
    }
    if args.stage.is_none()
        && args.status.is_none()
        && args.stage_progress.is_none()
        && args.stage_note.is_none()
        && !args.clear_stage_note
        && args.next_action.is_none()
        && args.blocker.is_none()
        && !args.clear_blocker
        && args.notes.is_none()
    {
        return Err(YssError::new(
            ErrorCode::Argument,
            "至少指定一项要推进的字段（--stage / --status / --stage-progress / --next-action / --blocker / --notes）",
        ));
    }
    if let Some(b) = &args.blocker
        && b.trim().is_empty()
    {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "阻塞原因不能为空；如需清空请使用 --clear-blocker",
        ));
    }
    if let Some(n) = &args.stage_note
        && n.trim().is_empty()
    {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "阶段说明不能为空；如需清空请使用 --clear-stage-note",
        ));
    }
    if (args.stage_progress.is_some() || args.stage_note.is_some() || args.clear_stage_note)
        && matches!(args.stage, None | Some(Stage::Unmarked))
    {
        return Err(YssError::new(
            ErrorCode::Argument,
            "使用 --stage-progress / --stage-note / --clear-stage-note 时必须指定具体生命周期阶段 --stage（不可为 unmarked）",
        ));
    }

    let encoded = encode_uri_segment(spec_id);
    let mut action = serde_json::Map::new();
    action.insert("kind".into(), json!("advanceSpec"));
    action.insert("specId".into(), json!(spec_id));
    if let Some(s) = args.stage {
        action.insert("stage".into(), serde_json::to_value(s).unwrap());
    }
    if let Some(s) = args.status {
        action.insert("status".into(), serde_json::to_value(s).unwrap());
    }
    if let Some(next_action) = &args.next_action {
        action.insert("nextAction".into(), json!(next_action));
    }
    if args.clear_blocker {
        action.insert("blocker".into(), json!(""));
    } else if let Some(blocker) = &args.blocker {
        action.insert("blocker".into(), json!(blocker));
    }
    if let Some(notes) = &args.notes {
        action.insert("notes".into(), json!(notes));
    }
    if args.stage_progress.is_some() || args.stage_note.is_some() || args.clear_stage_note {
        let stage = args.stage.expect("validated above");
        // Only explicit fields identify the request. Merge omissions inside the server transaction.
        let mut patch = json!({ "stage": stage });
        if let Some(progress) = args.stage_progress {
            patch["progress"] = json!(progress);
        }
        if args.clear_stage_note {
            patch["note"] = json!("");
        } else if let Some(note) = &args.stage_note {
            patch["note"] = json!(note);
        }
        action.insert("stageRecord".into(), patch);
    }

    let mut payload = json!({
        "expectedRevision": args.expected_revision.unwrap_or(0),
        "requestId": args.request_id,
        "action": Value::Object(action),
    });
    let outcome = if let Some(prior) = matched_receipt(direct, &args.request_id, &payload)? {
        prior
    } else {
        if args.expected_revision.is_none() {
            let current = direct.call(&format!("/api/specs/{encoded}/status"), None)?;
            let revision = current["revision"]
                .as_u64()
                .ok_or_else(|| YssError::new(ErrorCode::Io, "无法读取规格当前修订号"))?;
            payload["expectedRevision"] = json!(revision);
        }
        submit_command(direct, &payload)?
    };
    // The command is committed. A failing refresh cannot turn it into a failed write.
    let refreshed = direct
        .call(&format!("/api/specs/{encoded}/status"), None)
        .ok();
    let active_team_round = refreshed.as_ref().is_some_and(|view| {
        let progress = &view["effective"];
        progress["source"] == "team"
            && !matches!(progress["status"].as_str(), Some("done" | "canceled"))
    });
    let warning = if active_team_round {
        Some(
            "当前 Spec 存在在办团队轮次，本机个人态不影响团队主进度；共享步骤进展请通过 yss workbench team report 上报。",
        )
    } else {
        None
    };

    Ok(json!({
        "scope": "personal",
        "scopeNotice": "本机个人设备态，不跨主机同步",
        "specId": spec_id,
        "requestId": args.request_id,
        "revision": outcome.get("revision"),
        "changed": outcome.get("changed").and_then(Value::as_bool),
        "currentRevision": refreshed.as_ref().and_then(|v| v.get("revision")),
        "refreshFailed": refreshed.is_none(),
        "personal": refreshed.as_ref().and_then(|v| v.get("personal")),
        "effective": refreshed.as_ref().and_then(|v| v.get("effective")),
        "warning": warning,
    }))
}

fn run_respond_direct(
    direct: &DirectNodeSession,
    spec_id: &str,
    r: &WorkbenchResponseArgs,
) -> Result<Value> {
    let request_id = match &r.request_id {
        Some(id) => {
            if !valid_identifier(id) {
                return Err(YssError::new(
                    ErrorCode::Argument,
                    "request-id 格式无效（须为字母数字开头的 1~128 位标识）",
                ));
            }
            id.clone()
        }
        None => random_hex_id()?,
    };
    let expected_rev = match r.expected_revision {
        Some(rev) => rev,
        None => read_spec_revision(direct, spec_id)?,
    };
    let payload = json!({
        "expectedRevision": expected_rev,
        "requestId": request_id,
        "action": {
            "kind": "respondQuestion",
            "specId": spec_id,
            "questionId": r.question_id,
            "questionDigest": r.question_digest,
            "responseKind": r.response_kind,
            "answer": r.answer,
            "reason": r.reason,
            "impact": r.impact,
            "excludedScope": r.excluded_scope,
            "reviewAt": r.review_at,
            "reviewWhen": r.review_when,
            "reviewUtcOffsetMinutes": r.review_utc_offset_minutes,
        }
    });
    submit_command(direct, &payload)
}

pub(super) fn execute_direct_http(
    direct: &DirectNodeSession,
    command: &WorkbenchCommand,
    pre_normalized_source: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<Value> {
    let resolve_id = |selector: &WorkbenchSpecSelector| -> Result<String> {
        resolve_spec_id_on_session(
            direct,
            selector,
            pre_normalized_source,
            other_live_instances,
        )
    };
    match command {
        WorkbenchCommand::Snapshot { .. } => direct.call("/api/snapshot", None),
        WorkbenchCommand::ProjectList { .. } => direct.call("/api/projects", None),
        WorkbenchCommand::Register {
            root,
            source,
            refresh_only,
            request_id,
        } => {
            let abs_root = resolve_explicit_root(root)?;
            let req_id = match request_id {
                Some(id) => id.clone(),
                None => random_hex_id()?,
            };
            let mut payload = json!({
                "root": canonical_string(&abs_root),
                "source": source,
                "requestId": req_id,
            });
            if *refresh_only {
                payload["refreshOnly"] = json!(true);
            }
            direct.call("/api/register", Some(&payload))
        }
        WorkbenchCommand::Query(q) => run_query_direct(direct, q),
        WorkbenchCommand::Clauses(c) => {
            run_clauses_direct(direct, c, pre_normalized_source, other_live_instances)
        }
        WorkbenchCommand::SpecStatus { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/status", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::SpecSource { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/source", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::SpecCheckout { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/checkout", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::Lifecycle { spec, source, root } => {
            let selector = WorkbenchSpecSelector {
                spec_id: spec.clone(),
                source: source.clone(),
                root: root.clone(),
            };
            let spec_id = resolve_id(&selector)?;
            direct.call(
                &format!("/api/specs/{}/lifecycle", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::LifecycleStatus { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/lifecycle", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::RecommendStatus { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!(
                    "/api/specs/{}/recommend-status",
                    encode_uri_segment(&spec_id)
                ),
                None,
            )
        }
        WorkbenchCommand::Request { selector } => {
            let spec_id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/request", encode_uri_segment(&spec_id)),
                None,
            )
        }
        WorkbenchCommand::LifecycleIssue {
            selector,
            round,
            input: None,
        } => {
            let spec_id = resolve_id(selector)?;
            let suffix = match round {
                Some(r) => format!("?round={}", encode_uri_segment(r)),
                None => String::new(),
            };
            direct.call(
                &format!(
                    "/api/specs/{}/lifecycle-issue{suffix}",
                    encode_uri_segment(&spec_id)
                ),
                None,
            )
        }
        WorkbenchCommand::SpecAdvance(args) => {
            let spec_id = resolve_id(&args.selector)?;
            run_spec_advance_direct(direct, &spec_id, args)
        }
        WorkbenchCommand::ConfirmContent {
            selector,
            scope,
            artifact_digest,
            request_id,
            expected_revision,
        } => {
            let spec_id = resolve_id(selector)?;
            let expected_rev = match expected_revision {
                Some(rev) => *rev,
                None => read_spec_revision(direct, &spec_id)?,
            };
            let payload = json!({
                "expectedRevision": expected_rev,
                "requestId": request_id,
                "action": {
                    "kind": "confirmContent",
                    "specId": spec_id,
                    "scope": scope,
                    "artifactDigest": artifact_digest,
                }
            });
            submit_command(direct, &payload)
        }
        WorkbenchCommand::Respond(r) => {
            let spec_id = resolve_id(&r.selector)?;
            run_respond_direct(direct, &spec_id, r)
        }
        WorkbenchCommand::LedgerExport {
            selector,
            request_id,
            expected_revision,
        } => {
            let spec_id = resolve_id(selector)?;
            let expected_rev = match expected_revision {
                Some(rev) => *rev,
                None => read_spec_revision(direct, &spec_id)?,
            };
            let payload = json!({
                "expectedRevision": expected_rev,
                "requestId": request_id,
                "action": {
                    "kind": "exportSpecLedger",
                    "specId": spec_id,
                }
            });
            submit_command(direct, &payload)
        }
        WorkbenchCommand::LedgerRetry {
            selector,
            request_id,
            expected_revision,
        } => {
            let spec_id = resolve_id(selector)?;
            let req_id = match request_id {
                Some(id) => {
                    if !valid_identifier(id) {
                        return Err(YssError::new(
                            ErrorCode::Argument,
                            "request-id 格式无效（须为字母数字开头的 1~128 位标识）",
                        ));
                    }
                    id.clone()
                }
                None => random_hex_id()?,
            };
            let expected_rev = match expected_revision {
                Some(rev) => *rev,
                None => read_spec_revision(direct, &spec_id)?,
            };
            let payload = json!({
                "expectedRevision": expected_rev,
                "requestId": req_id,
                "action": {
                    "kind": "retryLedgerFlush",
                    "specId": spec_id,
                }
            });
            submit_command(direct, &payload)
        }
        WorkbenchCommand::SpecRuns {
            selector,
            request_id,
            dsh_session_id,
        } => {
            let id = resolve_id(selector)?;
            let mut query = vec![];
            add_query(&mut query, "requestId", request_id.as_deref());
            add_query(&mut query, "sessionId", dsh_session_id.as_deref());
            direct.call(
                &format!(
                    "/api/specs/{}/runs{}",
                    encode_uri_segment(&id),
                    query_suffix(query)
                ),
                None,
            )
        }
        WorkbenchCommand::SpecChange {
            action,
            selector,
            operation_id,
            team,
        } => {
            let id = resolve_id(selector)?;
            direct.require_capability("spec-change")?;
            let mut url = format!("/api/specs/{}/changes", encode_uri_segment(&id));
            if let Some(op) = operation_id {
                if action != "status" || !valid_identifier(op) {
                    return Err(YssError::new(
                        ErrorCode::InvalidInput,
                        "仅 status 支持有效的 --operation-id",
                    ));
                }
                url.push('/');
                url.push_str(&encode_uri_segment(op));
                if *team {
                    url.push_str("?team=1");
                }
            }
            if action == "status" {
                direct.call(&url, None)
            } else {
                if action == "preview" {
                    url.push_str("/preview");
                }
                let input = read_json_input("-", 256 * 1024)?;
                let value: Value = serde_json::from_slice(&input)
                    .map_err(|_| YssError::new(ErrorCode::InvalidInput, "变更须为 JSON 对象"))?;
                direct.call(&url, Some(&value))
            }
        }
        WorkbenchCommand::SpecEdit {
            selector,
            path,
            dry_run,
            request_id,
            authorization,
            dsh_session_id,
        } => {
            let id = resolve_id(selector)?;
            direct.require_capability("spec-file-edit")?;
            const LIMIT: u64 = 2 * 1024 * 1024;
            let mut bytes = Vec::new();
            std::io::stdin().take(LIMIT + 1).read_to_end(&mut bytes)?;
            let text = std::str::from_utf8(&bytes)
                .ok()
                .filter(|s| s.len() <= LIMIT as usize && !s.contains('\0'))
                .ok_or_else(|| {
                    YssError::new(ErrorCode::InvalidInput, "仅支持不超过 2 MiB 的 UTF-8 文本")
                })?;
            let mut body = json!({"specId":id,"path":path,"text":text});
            if let Some(session) = dsh_session_id {
                body["dshSessionId"] = json!(session);
            }
            if *dry_run {
                body["action"] = json!("preview");
            } else {
                body["action"] = json!("execute");
                body["requestId"] = json!(request_id);
                body["authorization"] = json!(authorization);
            }
            direct.call("/api/spec-edit", Some(&body))
        }
        WorkbenchCommand::SpecEditResolve {
            selector,
            request_id,
            dsh_session_id,
        } => {
            let id = resolve_id(selector)?;
            direct.require_capability("spec-file-edit")?;
            let mut body = json!({"action":"resolve","specId":id,"requestId":request_id});
            if let Some(session) = dsh_session_id {
                body["dshSessionId"] = json!(session);
            }
            direct.call("/api/spec-edit", Some(&body))
        }
        WorkbenchCommand::SpecReview {
            selector,
            request_id,
            spec_digest,
            checkout_digest,
            dsh_session_id,
        } => {
            let id = resolve_id(selector)?;
            direct.require_capability("dsh-review")?;
            direct.call(
                "/api/spec-review",
                Some(&json!({
                    "specId":id,"requestId":request_id,"specDigest":spec_digest,
                    "checkoutDigest":checkout_digest,"dshSessionId":dsh_session_id,
                })),
            )
        }
        WorkbenchCommand::Queue {
            project,
            request_id,
            include_terminal,
        } => {
            let mut query = vec![];
            if *include_terminal {
                query.push("includeTerminal=1".to_owned());
            }
            add_query(&mut query, "projectCanonicalKey", project.as_deref());
            add_query(&mut query, "requestId", request_id.as_deref());
            direct.call(&format!("/api/queue{}", query_suffix(query)), None)
        }
        WorkbenchCommand::Delivery { delivery_id } => direct.call(
            &format!("/api/bots/deliveries/{}", opaque_id(delivery_id)?),
            None,
        ),
        WorkbenchCommand::Mandates { delivery_id } => direct.call(
            &format!("/api/bots/deliveries/{}/mandates", opaque_id(delivery_id)?),
            None,
        ),
        WorkbenchCommand::Mandate { mandate_id } => {
            direct.call(&format!("/api/mandates/{}", opaque_id(mandate_id)?), None)
        }
        WorkbenchCommand::VerifierCapability => direct.call("/api/verifier/capability", None),
        WorkbenchCommand::VerifierCredential { credential_id } => direct.call(
            &format!("/api/verifiers/credentials/{}", opaque_id(credential_id)?),
            None,
        ),
        WorkbenchCommand::DeliveryFrozen {
            delivery_id,
            version_id,
            require_passed,
            patch,
        } => {
            let suffix = if *patch { "/patch" } else { "" };
            let query = if *require_passed {
                "?requirePassed=1"
            } else {
                ""
            };
            direct.call(
                &format!(
                    "/api/bots/deliveries/{}/frozen/{}{suffix}{query}",
                    opaque_id(delivery_id)?,
                    opaque_id(version_id)?
                ),
                None,
            )
        }
        WorkbenchCommand::Triage { delivery_id } => direct.call(
            &format!("/api/bots/deliveries/{}/triage", opaque_id(delivery_id)?),
            None,
        ),
        WorkbenchCommand::DshView { input } => dsh_view(direct, dsh_input(input)?),
        WorkbenchCommand::DshProposal { input } => {
            direct.require_capability("dsh-proposal")?;
            direct.call("/api/dsh-proposal", Some(&dsh_input(input)?))
        }
        _ => Err(YssError::new(ErrorCode::NotReady, "工作台未提供此操作")),
    }
}

fn opaque_id(id: &str) -> Result<&str> {
    if !is_hex(id, 32) {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "工作台标识须为 32 位小写十六进制",
        ));
    }
    Ok(id)
}

fn add_query(query: &mut Vec<String>, name: &str, value: Option<&str>) {
    if let Some(value) = value.filter(|s| !s.is_empty()) {
        query.push(format!("{name}={}", encode_uri_segment(value)));
    }
}
fn query_suffix(query: Vec<String>) -> String {
    if query.is_empty() {
        String::new()
    } else {
        format!("?{}", query.join("&"))
    }
}

fn dsh_input(path: &str) -> Result<Value> {
    const LIMIT: u64 = 256 * 1024;
    crate::codec::decode_json(
        &read_json_input(path, LIMIT)?,
        crate::codec::Limits {
            bytes: LIMIT,
            ..crate::codec::Limits::manifest()
        },
    )
}

fn dsh_view(session: &DirectNodeSession, input: Value) -> Result<Value> {
    session.require_capability("dsh-view")?;
    let (operation, fields): (&str, &[&str]) = match input["action"].as_str() {
        Some("take") => ("take", &["bridge"]),
        Some("close") => ("close", &["bridge"]),
        Some("notices") => ("notices", &["after", "notificationId"]),
        Some("draftLinks") => (
            "draft-links",
            &["specId", "specDigest", "checkoutDigest", "sessionId"],
        ),
        Some("grant") => ("grant", &["specId", "jobId", "notificationId", "readOnly"]),
        _ => {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "不支持的 DSH 页面操作",
            ));
        }
    };
    let mut body = json!({});
    for key in fields {
        if let Some(value) = input.get(*key) {
            body[*key] = value.clone();
        }
    }
    session.call_with_timeout(
        &format!("/api/dsh-view/{operation}"),
        Some(&body),
        (operation == "take").then_some(Duration::from_secs(18)),
    )
}
