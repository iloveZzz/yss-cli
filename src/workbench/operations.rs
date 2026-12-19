//! Translate CLI arguments to the existing Workbench HTTP contract.
use super::{
    connection::{DirectNodeSession, is_hex, random_hex_id},
    instance_registry::{
        LiveInstance, NormalizedSpecSource, canonical_string, format_other_instances_hint,
        instance_has_spec_source, normalize_spec_source_path, resolve_explicit_root,
        shell_quote_data_dir,
    },
};
use crate::{
    cli::{WorkbenchClausesArgs, WorkbenchCommand, WorkbenchQueryArgs, WorkbenchSpecSelector},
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
        opaque_id(id)?;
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
            return Ok(opaque_id(spec_id)?.to_owned());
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

// An empty project list means all projects. A missing or mismatched root
// must therefore fail locally instead of widening the requested scope.
fn scoped_projects(
    direct: &DirectNodeSession,
    root: Option<&Path>,
    ids: &[String],
) -> Result<Vec<String>> {
    let Some(root) = root else {
        return Ok(ids.to_vec());
    };
    let target = canonical_string(&resolve_explicit_root(root)?);
    let projects = direct.call("/api/projects", None)?;
    let matching: Vec<_> = projects["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = item["id"].as_str()?;
            let path = item["rootPath"].as_str()?;
            (canonical_string(Path::new(path)) == target
                && (ids.is_empty() || ids.iter().any(|p| p == id)))
            .then(|| id.to_owned())
        })
        .collect();
    match matching.len() {
        1 => Ok(matching),
        0 => Err(YssError::new(
            ErrorCode::NotFound,
            "当前工作台没有与 --root 及工程筛选匹配的启用工程",
        )
        .at(root.display())),
        _ => Err(YssError::new(
            ErrorCode::Conflict,
            "当前路径匹配多个工程，请指定 --project",
        )
        .at(root.display())),
    }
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
        if matches!(team_id.trim(), "." | "..") {
            return Err(YssError::new(ErrorCode::Argument, "团队规格标识无效"));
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
            "/api/specs/{}/clauses?includeInactive={}",
            encode_uri_segment(&spec_id),
            if c.include_inactive { "true" } else { "false" },
        );
        return direct.call(&url, None);
    }

    let project_ids = scoped_projects(direct, c.root.as_deref(), &c.project_ids)?;
    let payload = json!({
        "dimension": c.dimension,
        "q": c.q,
        "projectIds": project_ids,
        "teamProjectIds": c.team_project_ids,
        "specIds": c.spec_ids,
        "activity": c.activity,
        "offset": c.offset,
        "limit": c.limit,
    });
    direct.call("/api/clauses/query", Some(&payload))
}

fn run_query_direct(direct: &DirectNodeSession, q: &WorkbenchQueryArgs) -> Result<Value> {
    let payload = json!({
        "query": {
            "entity": "spec",
            "q": q.q,
            "projectIds": scoped_projects(direct, q.root.as_deref(), &q.project_ids)?,
            "specIds": q.spec_ids,
            "activity": q.activity,
            "sourceProblemsOnly": q.source_problems_only,
            "sort": q.sort,
        },
        "offset": 0,
        "limit": 200,
    });
    direct.call("/api/work-items", Some(&payload))
}

pub(super) fn execute_direct_http(
    direct: &DirectNodeSession,
    command: &WorkbenchCommand,
    pre_normalized_source: Option<&NormalizedSpecSource>,
    other_live_instances: &[LiveInstance],
) -> Result<Value> {
    if matches!(
        command,
        WorkbenchCommand::Register { .. }
            | WorkbenchCommand::Snapshot { .. }
            | WorkbenchCommand::Query(_)
            | WorkbenchCommand::Clauses(_)
            | WorkbenchCommand::SpecReader { .. }
            | WorkbenchCommand::SpecSource { .. }
            | WorkbenchCommand::DshView { .. }
    ) {
        direct.require_capability("spec-reader")?;
    }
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
        WorkbenchCommand::SpecReader { selector } => {
            let id = resolve_id(selector)?;
            direct.call(
                &format!("/api/specs/{}/reader", encode_uri_segment(&id)),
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
