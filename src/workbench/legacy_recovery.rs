use super::{agent::queue, drafts::Draft, jobs::JobRecord, sources, store};
use crate::{cancel::Cancellation, error::Result};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

pub(crate) fn inventory(data_dir: &Path, cancel: &Cancellation) -> Result<Value> {
    let data_root = if data_dir.is_dir() {
        data_dir.canonicalize()?
    } else {
        data_dir.to_owned()
    };
    let (state, records, identity) =
        store::read_state_with_identity(&data_root, &["job", queue::KIND, "draft"])?;
    let titles: BTreeMap<_, _> = state
        .specs
        .iter()
        .map(|spec| (spec.id.as_str(), spec.title.as_str()))
        .collect();
    let mut jobs = Vec::new();
    for (_, payload) in records.get("job").into_iter().flatten() {
        cancel.check()?;
        let job: JobRecord =
            serde_json::from_str(payload).map_err(|_| sources::invalid("原作业记录无效"))?;
        if job.terminal() && !matches!(job.status.as_str(), "interrupted" | "recoveryRequired") {
            continue;
        }
        let spec_title = job.agent_spec_id.as_deref().and_then(|id| titles.get(id));
        jobs.push(json!({
            "id": job.id, "runId": job.session_run_id(), "requestId": job.request_id,
            "kind": job.kind, "specId": job.agent_spec_id, "specTitle": spec_title,
            "status": job.status,
            "dispatchUncertain": job.agent_dispatch_uncertain && job.agent_started_at.is_none(),
            "updatedAt": job.updated_at
        }));
    }
    jobs.sort_by(|a, b| b["updatedAt"].as_str().cmp(&a["updatedAt"].as_str()));

    let mut queues = Vec::new();
    for (_, payload) in records.get(queue::KIND).into_iter().flatten() {
        cancel.check()?;
        let queue: queue::Queue =
            serde_json::from_str(payload).map_err(|_| sources::invalid("原队列记录无效"))?;
        if let Some(mut view) = queue.recovery_view() {
            view["specTitle"] = json!(view["specId"].as_str().and_then(|id| titles.get(id)));
            queues.push(view);
        }
    }

    let editors = desktop_drafts(records.get("draft").into_iter().flatten(), cancel)?
        .into_iter()
        .map(|draft| json!({"id": draft.id, "updatedAt": draft.updated_at, "revision": draft.revision}))
        .collect::<Vec<_>>();
    Ok(json!({
        "dataDir": data_root,
        "workspaceId": identity,
        "revision": state.revision,
        "jobs": jobs,
        "queues": queues,
        "desktopDrafts": editors
    }))
}

pub(crate) fn desktop_draft(data_dir: &Path, editor: &str, cancel: &Cancellation) -> Result<Value> {
    if !valid_editor(editor) {
        return Err(sources::invalid("原桌面编辑器标识无效"));
    }
    let (_, records) = store::read_state_with_records(data_dir, &["draft"])?;
    let draft = desktop_drafts(
        records
            .get("draft")
            .into_iter()
            .flatten()
            .filter(|(key, _)| key == editor),
        cancel,
    )?
    .into_iter()
    .next()
    .ok_or_else(|| sources::invalid("原桌面编辑器没有可取回的已保存草稿"))?;
    let mut entries = draft.payload.as_object().cloned().unwrap_or_default();
    entries.retain(|key, value| key.starts_with("yss:pi:") && value.is_string());
    Ok(json!({
        "id": draft.id, "revision": draft.revision, "updatedAt": draft.updated_at, "entries": entries
    }))
}

fn valid_editor(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn desktop_drafts<'a>(
    records: impl Iterator<Item = &'a (String, String)>,
    cancel: &Cancellation,
) -> Result<Vec<Draft>> {
    let mut drafts = Vec::new();
    for (key, payload) in records {
        cancel.check()?;
        let draft: Draft =
            serde_json::from_str(payload).map_err(|_| sources::invalid("旧草稿记录无效"))?;
        if draft.target_type != "desktopPi" {
            continue;
        }
        if !valid_editor(key)
            || draft.id != *key
            || draft.target_id != *key
            || draft.editor_session_id != *key
        {
            return Err(sources::invalid("旧桌面草稿记录的身份不一致"));
        }
        let fields = draft
            .payload
            .as_object()
            .ok_or_else(|| sources::invalid("旧桌面草稿内容格式无效"))?;
        if fields
            .iter()
            .any(|(key, value)| key.starts_with("yss:pi:") && value.is_string())
        {
            drafts.push(draft);
        }
    }
    Ok(drafts)
}
