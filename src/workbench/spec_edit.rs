use super::{
    agent_workspace, content, sources,
    sqlite::{CommitEffects, RecordWrite},
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root},
    model::{RelPath, RenderedFile, Sha256},
    transaction::{self, Operation},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    io::Read,
    path::Path,
    sync::{Arc, Mutex},
};

pub(super) mod proposal;

pub(super) const RECORD: &str = "specFileEdit";
pub(super) const REVIEW_RECORD: &str = "specReadOnlyReview";
const UNACCEPTED_RECORD: &str = "specFileEditUnaccepted";
const TEXT_LIMIT: u64 = 16 * 1024;

pub(super) fn prepare_history_deletion(
    store: &mut Store,
    specs: &BTreeSet<String>,
    effects: &mut CommitEffects,
) -> Result<()> {
    if specs.is_empty() {
        return Ok(());
    }
    for kind in [RECORD, REVIEW_RECORD, UNACCEPTED_RECORD, proposal::RECORD] {
        for (id, value) in store.record_entries::<Value>(kind)? {
            let spec_id = if kind == proposal::RECORD {
                value["basis"]["specId"].as_str()
            } else {
                value["specId"].as_str()
            };
            if !spec_id.is_some_and(|id| specs.contains(id)) {
                continue;
            }
            if kind == proposal::RECORD && value["status"] == "generating" {
                return Err(
                    YssError::new(ErrorCode::Locked, "工程还有正在生成的 DSH 修改建议")
                        .context("requestId", id),
                );
            }
            if kind == RECORD && value["status"] == "recoveryRequired" {
                let receipt: Receipt = serde_json::from_value(value)
                    .map_err(|_| sources::invalid("工程写入回执格式无效"))?;
                if receipt.effective_status() == "recoveryRequired" {
                    return Err(YssError::new(ErrorCode::Conflict, "请先核对工程的写入结果")
                        .context("requestId", id));
                }
            }
            effects.records.push(RecordWrite {
                kind: kind.into(),
                id,
                payload: None,
            });
        }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Authorization<'a> {
    spec_id: &'a str,
    spec_digest: &'a str,
    project_id: &'a str,
    project_root: &'a Path,
    project_identity: &'a fs::RootIdentity,
    git_root: &'a Path,
    checkout: &'a agent_workspace::GitBaseline,
    path: &'a RelPath,
    baseline: &'a FileSnapshot,
    after_digest: &'a Sha256,
    #[serde(skip_serializing_if = "Option::is_none")]
    dsh_session_id: Option<&'a str>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransactionBinding {
    id: String,
    root_identity: fs::RootIdentity,
    plan_digest: Sha256,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Receipt {
    id: String,
    pub(super) spec_id: String,
    project_id: String,
    project_root: String,
    spec_digest: String,
    checkout: agent_workspace::GitBaseline,
    path: RelPath,
    authorization: Sha256,
    before_digest: Sha256,
    after_digest: Sha256,
    before: String,
    after: String,
    status: String,
    pub(super) created_at: String,
    updated_at: String,
    recorded_at: Option<String>,
    transaction_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) dsh_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transaction: Option<TransactionBinding>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReviewReceipt {
    id: String,
    pub(super) spec_id: String,
    pub(super) dsh_session_id: Option<String>,
    pub(super) created_at: String,
    checkout: Value,
}

impl ReviewReceipt {
    pub(super) fn history(&self) -> Value {
        json!({
            "id": self.id, "runId": self.id, "specDigest": self.checkout["specDigest"],
            "host": if self.dsh_session_id.is_some() { "dsh-desktop" } else { "yss-cli" },
            "status": "completed", "updatedAt": self.created_at,
            "mode": "readOnly", "sessionId": self.dsh_session_id,
            "projectRoot": self.checkout["projectRoot"], "checkout": self.checkout["checkout"],
            "checkoutDigest": self.checkout["checkoutDigest"],
            "writes": { "items": [], "truncated": false }
        })
    }
}

impl Receipt {
    fn effective_status(&self) -> &str {
        if self.status != "recoveryRequired" {
            return &self.status;
        }
        let Some(binding) = &self.transaction else {
            return &self.status;
        };
        match transaction::recorded_file_phase(
            Path::new(&self.project_root),
            &binding.root_identity,
            &binding.id,
            &binding.plan_digest,
        ) {
            Ok(Some(transaction::TransactionPhase::Committed)) => "completed",
            Ok(Some(transaction::TransactionPhase::RolledBack)) => "stopped",
            _ => &self.status,
        }
    }

    pub(super) fn history(&self) -> Value {
        let status = self.effective_status();
        let writes = (status == "completed").then(|| {
            json!({
                "eventId": self.id, "recordedAt": self.recorded_at, "projectId": self.project_id,
                "path": self.path, "beforeDigest": self.before_digest, "afterDigest": self.after_digest,
                "before": self.before, "after": self.after
            })
        });
        let mut result = json!({
            "id": self.id, "runId": self.id, "specDigest": self.spec_digest, "host": "yss-cli",
            "status": status, "updatedAt": self.updated_at, "projectRoot": self.project_root,
            "checkout": {"branch": self.checkout.branch_name(), "head": self.checkout.head},
            "authorizedPath": self.path,
            "writes": {"items": writes.into_iter().collect::<Vec<_>>(), "truncated": false}
        });
        if let Some(session_id) = &self.dsh_session_id {
            result["host"] = json!("dsh-desktop");
            result["sessionId"] = json!(session_id);
        }
        if let Some(binding) = &self.transaction {
            result["transactionId"] = json!(binding.id);
            if self.dsh_session_id.is_some()
                && let Ok(digest) = checkout_digest(&self.checkout, &binding.root_identity)
            {
                result["checkoutDigest"] = json!(digest);
            }
        }
        result
    }
}

fn checkout_digest(
    checkout: &agent_workspace::GitBaseline,
    identity: &fs::RootIdentity,
) -> Result<Sha256> {
    Ok(Sha256::of(&crate::codec::encode_json(&(
        checkout, identity,
    ))?))
}

pub(crate) struct Edit<'a> {
    pub spec_id: &'a str,
    pub path: &'a str,
    pub request_id: Option<&'a str>,
    pub authorization: Option<&'a Sha256>,
    pub dsh_session_id: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum ServiceEdit {
    Execute {
        spec_id: String,
        path: String,
        request_id: String,
        authorization: Sha256,
        dsh_session_id: Option<String>,
        text: String,
    },
    Resolve {
        spec_id: String,
        request_id: String,
        dsh_session_id: Option<String>,
    },
    Review {
        spec_id: String,
        request_id: String,
        spec_digest: Sha256,
        checkout_digest: Sha256,
        dsh_session_id: Option<String>,
    },
}

pub(super) fn service_edit(
    store: &Arc<Mutex<Store>>,
    request: ServiceEdit,
    cancel: &Cancellation,
) -> Result<Value> {
    let mut store = super::jobs::lock_store(store)?;
    cancel.check()?;
    match request {
        ServiceEdit::Execute {
            spec_id,
            path,
            request_id,
            authorization,
            dsh_session_id,
            text,
        } => {
            reject_proposal_edit(&mut store, &request_id)?;
            let data_dir = store.data_dir().to_path_buf();
            execute_with_writer(
                &data_dir,
                Edit {
                    spec_id: &spec_id,
                    path: &path,
                    request_id: Some(&request_id),
                    authorization: Some(&authorization),
                    dsh_session_id: dsh_session_id.as_deref(),
                },
                Some(&mut store),
                text,
                cancel,
            )
        }
        ServiceEdit::Resolve {
            spec_id,
            request_id,
            dsh_session_id,
        } => resolve_with_writer(
            &mut store,
            &spec_id,
            &request_id,
            dsh_session_id.as_deref(),
            cancel,
        ),
        ServiceEdit::Review {
            spec_id,
            request_id,
            spec_digest,
            checkout_digest,
            dsh_session_id,
        } => review_with_writer(
            &mut store,
            &spec_id,
            &request_id,
            &spec_digest,
            &checkout_digest,
            dsh_session_id.as_deref(),
            cancel,
        ),
    }
}

pub(super) fn valid_dsh_session_id(id: &str, spec_id: &str) -> bool {
    let Some(uuid) = id
        .strip_prefix("yss-local-draft-")
        .and_then(|id| id.strip_prefix(spec_id))
        .and_then(|id| id.strip_prefix('-'))
    else {
        return false;
    };
    uuid.len() == 36
        && uuid.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => byte == b'4',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

fn validate_request_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err(sources::invalid("请求 ID 无效"));
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Unaccepted {
    spec_id: String,
    dsh_session_id: Option<String>,
}

pub(crate) fn resolve(
    data_dir: &Path,
    spec_id: &str,
    request_id: &str,
    dsh_session_id: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    let body = json!({"action":"resolve","specId":spec_id,"requestId":request_id,"dshSessionId":dsh_session_id});
    if let Some(result) = super::session::dsh_request(data_dir, "/api/dsh-edit", body)? {
        return Ok(result);
    }
    resolve_with_writer(
        &mut Store::open(data_dir)?,
        spec_id,
        request_id,
        dsh_session_id,
        cancel,
    )
}

fn resolve_with_writer(
    store: &mut Store,
    spec_id: &str,
    request_id: &str,
    dsh_session_id: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    validate_request_id(request_id)?;
    if dsh_session_id.is_some_and(|id| !valid_dsh_session_id(id, spec_id)) {
        return Err(sources::invalid("DSH 原生草稿会话与 Spec 不匹配"));
    }
    reject_proposal_edit(store, request_id)?;

    sources::spec(store.state(), spec_id)?;
    if store
        .record::<ReviewReceipt>(REVIEW_RECORD, request_id)?
        .is_some()
    {
        return Err(YssError::new(ErrorCode::Conflict, "请求 ID 已绑定只读轮次"));
    }
    if let Some(receipt) = store.record::<Receipt>(RECORD, request_id)? {
        if receipt.spec_id != spec_id || receipt.dsh_session_id.as_deref() != dsh_session_id {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "请求 ID 属于另一办理轮次",
            ));
        }
        return Ok(receipt.history());
    }
    if let Some(prior) = store.record::<Unaccepted>(UNACCEPTED_RECORD, request_id)? {
        if prior.spec_id != spec_id || prior.dsh_session_id.as_deref() != dsh_session_id {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "请求 ID 属于另一办理轮次",
            ));
        }
    } else {
        // The same writer lock guards acceptance. A delayed arrival with this ID may
        // no longer create a transaction after the user has checked the outcome.
        cancel.check()?;
        store.put_record(
            UNACCEPTED_RECORD,
            request_id,
            &Unaccepted {
                spec_id: spec_id.into(),
                dsh_session_id: dsh_session_id.map(str::to_owned),
            },
        )?;
    }
    Ok(json!({ "id": request_id, "status": "notAccepted", "sessionId": dsh_session_id }))
}

fn reject_proposal_edit(store: &mut Store, id: &str) -> Result<()> {
    if store
        .record::<proposal::Proposal>(proposal::RECORD, id)?
        .is_some()
    {
        return Err(YssError::new(
            ErrorCode::Conflict,
            "该轮有已登记的修改建议，请从原生建议入口核对",
        ));
    }
    Ok(())
}

fn adopted_version(state: &super::model::WorkbenchState, spec_id: &str) -> Result<String> {
    let content = content::read_view(state, spec_id)?;
    content
        .confirmed_version
        .as_ref()
        .filter(|version| {
            content.observed_artifact_digest.as_deref() == Some(version.artifact_digest.as_str())
        })
        .map(|version| version.artifact_digest.clone())
        .ok_or_else(|| sources::invalid("当前采用版本无法确认，请先核对 Spec 及其材料"))
}

pub(crate) fn checkout(data_dir: &Path, spec_id: &str, cancel: &Cancellation) -> Result<Value> {
    let state = super::store::read_state(data_dir)?;
    checkout_for_state(&state, spec_id, cancel)
}

const DSH_DRAFT_LINK: &str = "specDshDraftLink";

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct DshDraftLink {
    spec_id: String,
    spec_digest: Sha256,
    checkout_digest: Sha256,
    session_id: Option<String>,
}

pub(super) fn dsh_draft_links(
    store: &mut Store,
    input: DshDraftLink,
    cancel: &Cancellation,
) -> Result<Value> {
    let checkout = checkout_for_state(store.state(), &input.spec_id, cancel)?;
    if checkout["specDigest"].as_str() != Some(input.spec_digest.as_str())
        || checkout["checkoutDigest"].as_str() != Some(input.checkout_digest.as_str())
    {
        return Err(YssError::new(
            ErrorCode::Conflict,
            "Spec 采用版本或检出已变化，请重新核对原生草稿",
        ));
    }
    if let Some(id) = input.session_id.as_deref() {
        if !valid_dsh_session_id(id, &input.spec_id) {
            return Err(sources::invalid("DSH 原生草稿会话与 Spec 不匹配"));
        }
        if let Some(existing) = store.record::<DshDraftLink>(DSH_DRAFT_LINK, id)? {
            if existing != input {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "该原生草稿已关联其他检出",
                ));
            }
        } else {
            store.put_record(DSH_DRAFT_LINK, id, &input)?;
        }
        return Ok(json!({"sessionIds":[id]}));
    }
    let mut sessions = Vec::new();
    for saved in store.records::<DshDraftLink>(DSH_DRAFT_LINK)? {
        cancel.check()?;
        if saved.spec_id == input.spec_id
            && saved.spec_digest == input.spec_digest
            && saved.checkout_digest == input.checkout_digest
            && let Some(session) = saved.session_id
            && valid_dsh_session_id(&session, &input.spec_id)
        {
            sessions.push(session);
        }
    }
    Ok(json!({"sessionIds":sessions}))
}

fn checkout_for_state(
    state: &super::model::WorkbenchState,
    spec_id: &str,
    cancel: &Cancellation,
) -> Result<Value> {
    let spec = sources::spec(state, spec_id)?;
    let project = sources::project(state, &spec.project_id)?;
    if !spec.active || !project.active {
        return Err(sources::invalid("Spec 或所属工程已停用"));
    }
    let spec_digest = adopted_version(state, spec_id)?;
    let root = Root::open(Path::new(&project.root_path))?;
    let git_root = agent_workspace::agent_git_root(&root.path, cancel)?;
    let checkout = agent_workspace::git_baseline(&git_root, cancel)?;
    root.revalidate()?;
    Ok(json!({
        "specId": spec.id, "specDigest": spec_digest, "projectId": project.id,
        "projectRoot": root.path, "sourcePath": spec.source_path,
        "checkout": {"branch": checkout.branch_name(), "head": checkout.head},
        "checkoutDigest": checkout_digest(&checkout, &root.identity)?
    }))
}

pub(crate) fn complete_review(
    data_dir: &Path,
    spec_id: &str,
    request_id: &str,
    expected_spec: &Sha256,
    expected_checkout: &Sha256,
    dsh_session_id: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    let body = json!({
        "action":"review","specId":spec_id,"requestId":request_id,
        "specDigest":expected_spec,"checkoutDigest":expected_checkout,"dshSessionId":dsh_session_id,
    });
    if let Some(result) = super::session::dsh_request(data_dir, "/api/dsh-edit", body)? {
        return Ok(result);
    }
    review_with_writer(
        &mut Store::open(data_dir)?,
        spec_id,
        request_id,
        expected_spec,
        expected_checkout,
        dsh_session_id,
        cancel,
    )
}

fn review_with_writer(
    store: &mut Store,
    spec_id: &str,
    request_id: &str,
    expected_spec: &Sha256,
    expected_checkout: &Sha256,
    dsh_session_id: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    validate_request_id(request_id)?;
    if dsh_session_id.is_some_and(|id| !valid_dsh_session_id(id, spec_id)) {
        return Err(sources::invalid("DSH 原生草稿会话与 Spec 不匹配"));
    }
    if let Some(receipt) = store.record::<ReviewReceipt>(REVIEW_RECORD, request_id)? {
        if receipt.spec_id != spec_id
            || receipt.dsh_session_id.as_deref() != dsh_session_id
            || receipt.checkout["specDigest"].as_str() != Some(expected_spec.as_str())
            || receipt.checkout["checkoutDigest"].as_str() != Some(expected_checkout.as_str())
        {
            return Err(YssError::new(ErrorCode::Conflict, "请求 ID 已绑定其他轮次"));
        }
        return Ok(receipt.history());
    }
    if store.record::<Receipt>(RECORD, request_id)?.is_some()
        || store
            .record::<Unaccepted>(UNACCEPTED_RECORD, request_id)?
            .is_some()
    {
        return Err(YssError::new(ErrorCode::Conflict, "请求 ID 已绑定编辑轮次"));
    }
    let checkout = checkout_for_state(store.state(), spec_id, cancel)?;
    if checkout["specDigest"].as_str() != Some(expected_spec.as_str())
        || checkout["checkoutDigest"].as_str() != Some(expected_checkout.as_str())
    {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "采用版本或检出已变化，请重新核对",
        ));
    }
    cancel.check()?;
    let receipt = ReviewReceipt {
        id: request_id.into(),
        spec_id: spec_id.into(),
        dsh_session_id: dsh_session_id.map(str::to_owned),
        created_at: sources::now(),
        checkout,
    };
    store.put_record(REVIEW_RECORD, request_id, &receipt)?;
    Ok(receipt.history())
}

pub(crate) fn execute(data_dir: &Path, edit: Edit<'_>, cancel: &Cancellation) -> Result<Value> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .take(TEXT_LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > TEXT_LIMIT || bytes.contains(&0) {
        return Err(sources::invalid("仅支持不超过 16 KiB 的 UTF-8 文本"));
    }
    let after = String::from_utf8(bytes).map_err(|_| sources::invalid("新内容不是 UTF-8 文本"))?;
    let mut local_writer =
        if let Some((request_id, authorization)) = edit.request_id.zip(edit.authorization) {
            cancel.check()?;
            let body = json!({
                "action":"execute","specId":edit.spec_id,"path":edit.path,"requestId":request_id,
                "authorization":authorization,"dshSessionId":edit.dsh_session_id,"text":after,
            });
            if let Some(result) = super::session::dsh_request(data_dir, "/api/dsh-edit", body)? {
                return Ok(result);
            }
            let mut store = Store::open(data_dir)?;
            reject_proposal_edit(&mut store, request_id)?;
            Some(store)
        } else {
            None
        };
    execute_with_writer(data_dir, edit, local_writer.as_mut(), after, cancel)
}

fn execute_with_writer(
    data_dir: &Path,
    edit: Edit<'_>,
    supplied_writer: Option<&mut Store>,
    after: String,
    cancel: &Cancellation,
) -> Result<Value> {
    if edit
        .dsh_session_id
        .is_some_and(|id| !valid_dsh_session_id(id, edit.spec_id))
    {
        return Err(sources::invalid("DSH 原生草稿会话与 Spec 不匹配"));
    }
    let path = RelPath::new(edit.path)?;
    if path
        .as_str()
        .split('/')
        .any(agent_workspace::protected_file_name)
    {
        return Err(YssError::new(ErrorCode::UnsafePath, "当前路径受保护").at(path));
    }

    // A repeated authorization only reads its receipt. It can never dispatch another write.
    let mut writer = match edit.request_id.zip(edit.authorization) {
        Some((id, authorization)) => {
            validate_request_id(id)?;
            let writer = supplied_writer
                .ok_or_else(|| YssError::new(ErrorCode::Locked, "工作台写入者不可用"))?;
            if writer.record::<ReviewReceipt>(REVIEW_RECORD, id)?.is_some() {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "该轮为只读核对，不能写入",
                ));
            }
            if writer
                .record::<Unaccepted>(UNACCEPTED_RECORD, id)?
                .is_some()
            {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "该轮已核实未受理，请明确授权新一轮",
                ));
            }
            if let Some(prior) = writer.record::<Receipt>(RECORD, id)? {
                if prior.spec_id != edit.spec_id
                    || prior.path != path
                    || &prior.authorization != authorization
                    || prior.dsh_session_id.as_deref() != edit.dsh_session_id
                {
                    return Err(YssError::new(ErrorCode::Conflict, "请求 ID 已绑定其他授权"));
                }
                return Ok(prior.history());
            }
            Some((writer, id, authorization))
        }
        None => None,
    };
    let snapshot;
    let state = match &writer {
        Some((store, _, _)) => store.state(),
        None => {
            snapshot = super::store::read_state(data_dir)?;
            &snapshot
        }
    };
    let spec = sources::spec(state, edit.spec_id)?;
    let project = sources::project(state, &spec.project_id)?;
    if !spec.active || !project.active {
        return Err(sources::invalid("Spec 或所属工程已停用"));
    }
    let spec_digest = adopted_version(state, edit.spec_id)?;

    let root = Root::open(Path::new(&project.root_path))?;
    let target = root.path.join(path.as_str());
    for other in state.projects.iter().filter(|other| other.id != project.id) {
        let other_root = Path::new(&other.root_path);
        if other_root != root.path
            && other_root.starts_with(&root.path)
            && target.starts_with(other_root)
        {
            return Err(YssError::new(ErrorCode::UnsafePath, "目标属于另一登记工程").at(path));
        }
    }
    let git_root = agent_workspace::agent_git_root(&root.path, cancel)?;
    let parent = target
        .parent()
        .ok_or_else(|| sources::invalid("目标路径无父目录"))?;
    if agent_workspace::agent_git_root(parent, cancel)? != git_root {
        return Err(YssError::new(ErrorCode::UnsafePath, "目标属于另一 Git 工作树").at(path));
    }
    let checkout = agent_workspace::git_baseline(&git_root, cancel)?;
    let original = root.read_checked_single_link(&path, TEXT_LIMIT)?;
    let before_descriptor = original
        .snapshot
        .descriptor()
        .ok_or_else(|| sources::invalid("目标须为已有普通文件"))?
        .clone();
    let before =
        String::from_utf8(original.bytes).map_err(|_| sources::invalid("目标不是 UTF-8 文本"))?;
    if after.len() as u64 > TEXT_LIMIT || after.contains('\0') || before.contains('\0') {
        return Err(sources::invalid("仅支持不超过 16 KiB 的 UTF-8 文本"));
    }
    if before == after {
        return Err(sources::invalid("文件内容暂无变化"));
    }
    let after_digest = Sha256::of(after.as_bytes());
    let grant = Authorization {
        spec_id: edit.spec_id,
        spec_digest: &spec_digest,
        project_id: &project.id,
        project_root: &root.path,
        project_identity: &root.identity,
        git_root: &git_root,
        checkout: &checkout,
        path: &path,
        baseline: &original.snapshot,
        after_digest: &after_digest,
        dsh_session_id: edit.dsh_session_id,
    };
    let authorization = Sha256::of(&crate::codec::encode_json(&grant)?);
    let project_id = project.id.clone();
    let Some((store, id, expected)) = writer.as_mut() else {
        return Ok(json!({
            "authorization": authorization, "specId": edit.spec_id, "specDigest": spec_digest,
            "projectId": project_id, "projectRoot": root.path,
            "checkout": {"branch": checkout.branch_name(), "head": checkout.head},
            "authorizedPath": path, "before": before, "after": after,
            "checkoutDigest": checkout_digest(&checkout, &root.identity)?
        }));
    };
    if *expected != &authorization {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "版本、检出、文件基线或拟写内容已变化，请重新预览和授权",
        ));
    }
    let project_root = root.path.to_string_lossy().into_owned();
    let target_key = fs::alias_key(&target.to_string_lossy());
    for prior in store.records::<Receipt>(RECORD)? {
        if prior.status == "recoveryRequired"
            && fs::alias_key(
                &Path::new(&prior.project_root)
                    .join(prior.path.as_str())
                    .to_string_lossy(),
            ) == target_key
            && prior.effective_status() == "recoveryRequired"
        {
            return Err(
                YssError::new(ErrorCode::RecoveryRequired, "该文件有上一轮结果待核对")
                    .context("requestId", prior.id),
            );
        }
    }
    cancel.check()?;
    let at = sources::now();
    let mut receipt = Receipt {
        id: (*id).into(),
        spec_id: edit.spec_id.into(),
        project_id,
        project_root,
        spec_digest,
        checkout,
        path,
        authorization,
        before_digest: before_descriptor.sha256,
        after_digest,
        before,
        after,
        status: "recoveryRequired".into(),
        created_at: at.clone(),
        updated_at: at,
        recorded_at: None,
        transaction_id: None,
        dsh_session_id: edit.dsh_session_id.map(str::to_owned),
        transaction: None,
    };
    let identity = root.identity;
    let original_checkout = receipt.checkout.clone();
    let report = transaction::apply_recorded_file(
        &root.path,
        identity.clone(),
        Operation::Replace {
            path: receipt.path.clone(),
            before: original.snapshot,
            file: RenderedFile {
                bytes: receipt.after.as_bytes().to_vec(),
                mode: before_descriptor.mode,
            },
        },
        cancel,
        &|| agent_workspace::check_baseline(&git_root, &original_checkout, cancel),
        &mut |transaction_id, plan_digest| {
            receipt.transaction = Some(TransactionBinding {
                id: transaction_id.to_owned(),
                root_identity: identity.clone(),
                plan_digest: plan_digest.clone(),
            });
            store.put_record(RECORD, id, &receipt)
        },
    )?;
    let at = sources::now();
    receipt.status = "completed".into();
    receipt.updated_at.clone_from(&at);
    receipt.recorded_at = Some(at);
    receipt.transaction_id = report.id;
    store.put_record(RECORD, id, &receipt)?;
    Ok(receipt.history())
}
