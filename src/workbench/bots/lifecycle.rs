use super::*;
use crate::model::RelPath;
use std::collections::BTreeSet;

const CREATION: &str = "botCreationReceipt";
const ATTENTION: &str = "botAttentionReviewed";
const DELETED_ASSISTANT: &str = "deletedBotAssistant";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Reference {
    User { round_id: String },
    Message { round_id: String, message_id: u64 },
    Conclusion { round_id: String },
}

impl Reference {
    pub(super) fn round(&self) -> &str {
        match self {
            Self::User { round_id }
            | Self::Message { round_id, .. }
            | Self::Conclusion { round_id } => round_id,
        }
    }

    pub(super) fn source(&self, manager: &JobManager, conversation_id: &str) -> Result<String> {
        let job = {
            let mut store = jobs::lock_store(&manager.store)?;
            round_job(&mut store, conversation_id, self.round())
                .map_err(|_| conflict("引用来源已失效或不属于当前对话，请移除引用后继续"))?
        };
        let text = match self {
            Self::User { .. } => job
                .bot
                .as_ref()
                .map(|row| row.prompt.clone())
                .unwrap_or_default(),
            Self::Conclusion { .. } if !job.terminal() => {
                return Err(conflict("原轮结论尚未确认，请移除引用后继续"));
            }
            Self::Conclusion { .. } => latest_text(manager, &job.id)?,
            Self::Message { message_id, .. } => {
                let rows = super::super::activities::bot_messages(
                    manager,
                    &job.id,
                    Some(message_id.saturating_add(1)),
                )?;
                rows["items"]
                    .as_array()
                    .and_then(|items| {
                        items
                            .iter()
                            .find(|row| row["id"].as_u64() == Some(*message_id))
                    })
                    .and_then(|row| row["text"].as_str())
                    .filter(|text| !text.trim().is_empty())
                    .ok_or_else(|| conflict("原消息已不可读取，请移除引用后继续"))?
                    .to_owned()
            }
        };
        if text.is_empty() && !matches!(self, Self::Conclusion { .. }) {
            return Err(conflict("引用内容已不可读取，请移除引用后继续"));
        }
        Ok(public_answer(&text).chars().take(2400).collect())
    }
}

pub(super) fn delivery_requests(mut rows: Vec<String>, prompt: &str) -> Result<Vec<String>> {
    if rows.is_empty() {
        rows = prompt
            .lines()
            .find_map(|line| line.trim().strip_prefix("预期交付："))
            .into_iter()
            .flat_map(|line| line.split(['；', ';']))
            .map(str::to_owned)
            .collect();
    }
    if rows.len() > 16 {
        return Err(sources::invalid("本轮最多核对 16 项交付要求"));
    }
    let mut seen = BTreeSet::new();
    rows.iter()
        .filter(|line| !line.trim().is_empty())
        .map(|line| bounded(line, 1200, true))
        .filter(|row| {
            row.as_ref().is_err() || row.as_ref().is_ok_and(|row| seen.insert(row.clone()))
        })
        .collect()
}

fn latest_text(manager: &JobManager, id: &str) -> Result<String> {
    let page = super::super::activities::bot_messages(manager, id, None)?;
    Ok(page["items"]
        .as_array()
        .and_then(|rows| rows.last())
        .and_then(|row| row["text"].as_str())
        .unwrap_or_default()
        .to_owned())
}

fn public_answer(answer: &str) -> &str {
    answer
        .split_once("\n```bot-delivery")
        .map_or(answer, |(before, _)| before)
}

pub(super) fn delivery(
    manager: &JobManager,
    id: &str,
    expected: &[String],
    evidence: &Value,
) -> Result<Vec<Value>> {
    if expected.is_empty() {
        return Ok(Vec::new());
    }
    let answer = latest_text(manager, id)?;
    let rows = answer
        .split_once("\n```bot-delivery\n")
        .and_then(|(_, tail)| tail.split_once("\n```"))
        .and_then(|(body, _)| serde_json::from_str::<Vec<Value>>(body).ok())
        .unwrap_or_default();
    let mut results = Vec::new();
    for (index, label) in expected.iter().enumerate() {
        let claim = rows
            .iter()
            .find(|row| row["item"].as_u64() == Some(index as u64 + 1));
        let status = claim
            .and_then(|row| row["status"].as_str())
            .unwrap_or_default();
        let kind = claim
            .and_then(|row| row["kind"].as_str())
            .unwrap_or_default();
        let source = claim
            .and_then(|row| row["evidence"].as_str())
            .unwrap_or_default();
        let files = evidence["files"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let paths = label
            .split(|c: char| !(c.is_ascii_alphanumeric() || "-_./".contains(c)))
            .filter(|token| token.contains('.') && RelPath::new(*token).is_ok())
            .collect::<Vec<_>>();
        let file_request = kind == "file"
            || !paths.is_empty()
                && ["修改", "写入", "新增", "生成", "编辑", "删除"]
                    .iter()
                    .any(|action| label.contains(action));
        let verification = kind == "verification"
            || ["运行测试", "运行构建", "窄屏验证", "执行验收", "复验结果"]
                .iter()
                .any(|action| label.contains(action));
        let matched = if file_request {
            files.iter().find(|file| {
                file["path"].as_str().is_some_and(|path| {
                    if paths.is_empty() {
                        path == source
                    } else {
                        paths.iter().any(|wanted| {
                            path == *wanted
                                || !wanted.contains('/') && path.rsplit('/').next() == Some(*wanted)
                        })
                    }
                })
            })
        } else {
            None
        };
        let (state, detail) = if let Some(file) = matched {
            if file["confirmed"] == true {
                (
                    "delivered",
                    format!("已核对写入 · {}", file["path"].as_str().unwrap_or_default()),
                )
            } else {
                (
                    "unverified",
                    format!(
                        "文件发生变化，来源待核对 · {}",
                        file["path"].as_str().unwrap_or_default()
                    ),
                )
            }
        } else if file_request && evidence["captured"] == true {
            ("incomplete", "工程记录中没有对应的确认写入".into())
        } else if verification && status == "notRun" {
            ("notRun", "原轮结论记录此项尚未执行".into())
        } else if !file_request
            && !verification
            && kind == "response"
            && matches!(status, "delivered" | "partial")
            && source.chars().count() >= 4
            && public_answer(&answer).contains(source)
        {
            (status, source.chars().take(240).collect())
        } else if status == "incomplete" {
            ("incomplete", "原轮结论记录此项未完成".into())
        } else {
            ("unverified", "当前记录不足以确认结果".into())
        };
        results.push(json!({"label":label,"state":state,"detail":detail}));
    }
    Ok(results)
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Creation {
    Saved {
        fingerprint: String,
        selected_id: String,
    },
    NotSaved,
}

pub(super) fn creation_record(
    request: &str,
    fingerprint: &str,
    selected_id: &str,
) -> Result<RecordWrite> {
    write(
        CREATION,
        request,
        &Creation::Saved {
            fingerprint: fingerprint.into(),
            selected_id: selected_id.into(),
        },
    )
}

pub(super) fn create(manager: &JobManager, request: &str, bytes: &[u8]) -> Result<Value> {
    execution::check_request_id(request)?;
    let command: Command = decode(bytes)?;
    if !matches!(
        command,
        Command::SaveAssistant { id: None, .. } | Command::SaveChannel { id: None, .. }
    ) {
        return Err(sources::invalid("该请求只接受新建助手或频道"));
    }
    let fingerprint = super::super::api::job_fingerprint("botCreation", &decode::<Value>(bytes)?)?;
    let pending = execution::pending()?;
    let mut store = jobs::lock_store(&manager.store)?;
    match store.record::<Creation>(CREATION, request)? {
        Some(Creation::Saved {
            fingerprint: old,
            selected_id,
        }) if old == fingerprint => {
            if !store.has_record(CONVERSATION, &selected_id)? {
                return Err(conflict("原请求创建的助手已删除").context("httpStatus", 410));
            }
            Ok(json!({"selectedId": selected_id}))
        }
        Some(Creation::Saved { .. }) => Err(conflict("新建请求已用于其他配置，请核对原请求")),
        Some(Creation::NotSaved) => Err(conflict("原请求已确认未保存，请从原草稿重新提交")),
        None => change_catalog(&mut store, command, &pending, Some((request, fingerprint))),
    }
}

pub(super) fn creation_receipt(manager: &JobManager, request: &str) -> Result<Value> {
    execution::check_request_id(request)?;
    let mut store = jobs::lock_store(&manager.store)?;
    match store.record::<Creation>(CREATION, request)? {
        Some(Creation::Saved { selected_id, .. }) => {
            Ok(if store.has_record(CONVERSATION, &selected_id)? {
                json!({"state":"saved","selectedId":selected_id})
            } else {
                json!({"state":"deleted"})
            })
        }
        Some(Creation::NotSaved) => Ok(json!({"state":"notSaved"})),
        None => {
            store.put_record(CREATION, request, &Creation::NotSaved)?;
            Ok(json!({"state":"notSaved"}))
        }
    }
}

pub(super) fn owner_archived(catalog: &Catalog, id: &str) -> bool {
    catalog
        .channels
        .iter()
        .any(|row| row.id == id && row.archived)
        || catalog
            .assistants
            .iter()
            .any(|row| row.id == id && row.archived)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveImpact {
    channels: Vec<(String, String)>,
    default_for: Vec<(String, String)>,
    conversations: BTreeSet<String>,
}

fn impact(
    store: &mut Store,
    catalog: &Catalog,
    pending: &BTreeMap<String, execution::PendingAdmission>,
    id: &str,
) -> Result<(ArchiveImpact, Vec<Conversation>)> {
    let channel = catalog.channels.iter().any(|row| row.id == id);
    if !channel {
        assistant(catalog, id)?;
    }
    let linked = catalog
        .channels
        .iter()
        .filter(|row| !row.archived && row.settings.member_ids.iter().any(|member| member == id));
    let channels = linked
        .clone()
        .map(|row| (row.id.clone(), row.settings.name.clone()))
        .collect();
    let default_for = linked
        .filter(|row| row.settings.default_assistant_id == id)
        .map(|row| (row.id.clone(), row.settings.name.clone()))
        .collect();
    let all = store.records::<Conversation>(CONVERSATION)?;
    let matching = |conversation: &str, assistant: &str| {
        (!channel && assistant == id)
            || all
                .iter()
                .any(|row| row.id == conversation && row.owner_id == id)
    };
    let mut blocked = BTreeSet::new();
    for admission in pending
        .values()
        .filter(|turn| matching(&turn.conversation_id, &turn.assistant_id))
    {
        blocked.insert(admission.conversation_id.clone());
    }
    for job in store
        .records::<JobRecord>("job")?
        .into_iter()
        .filter(|job| !job.terminal())
    {
        if let Some(turn) = job.bot
            && matching(&turn.conversation_id, &turn.assistant_id)
        {
            blocked.insert(turn.conversation_id);
        }
    }
    Ok((
        ArchiveImpact {
            channels,
            default_for,
            conversations: blocked,
        },
        all,
    ))
}

pub(super) fn archive_impact(manager: &JobManager, id: &str) -> Result<Value> {
    let pending = execution::pending()?;
    let mut store = jobs::lock_store(&manager.store)?;
    let catalog = catalog(&mut store)?;
    encode(impact(&mut store, &catalog, &pending, id)?.0)
}

pub(super) fn archive(
    store: &mut Store,
    catalog: &mut Catalog,
    pending: &BTreeMap<String, execution::PendingAdmission>,
    id: &str,
    archived: bool,
) -> Result<Vec<RecordWrite>> {
    let (impact, conversations) = impact(store, catalog, pending, id)?;
    if archived && !impact.default_for.is_empty() {
        return Err(conflict("请先为受影响频道选择另一位默认助手").context(
            "channels",
            impact
                .default_for
                .into_iter()
                .map(|(_, name)| name)
                .collect::<Vec<_>>()
                .join("、"),
        ));
    }
    if archived && !impact.conversations.is_empty() {
        return Err(
            conflict("还有未结束的任务，请回到原会话等待或停止后再归档").context(
                "conversations",
                impact
                    .conversations
                    .into_iter()
                    .collect::<Vec<_>>()
                    .join(","),
            ),
        );
    }
    if let Some(channel) = catalog.channels.iter_mut().find(|row| row.id == id) {
        channel.archived = archived;
    } else if let Some(bot) = catalog.assistants.iter_mut().find(|row| row.id == id) {
        bot.archived = archived;
    }
    let mut records = Vec::new();
    if !archived {
        return Ok(records);
    }
    for mut conv in conversations {
        let has_grant = conv
            .grant
            .as_ref()
            .is_some_and(|grant| conv.owner_id == id || grant.assistant_id == id);
        let has_mention = conv.draft.assistant_id.as_deref() == Some(id);
        if has_grant || has_mention {
            let history = rounds(store, &conv.id)?;
            conv.draft = effective_draft(&conv, &history).0;
            if conv.draft.assistant_id.as_deref() == Some(id) {
                conv.draft.needs_recipient = true;
                conv.draft.version += 1;
            }
            conv.grant = None;
            conv.version += 1;
            records.push(write(CONVERSATION, &conv.id, &conv)?);
        }
    }
    Ok(records)
}

pub(super) fn delete_assistant(
    store: &mut Store,
    catalog: &mut Catalog,
    pending: &BTreeMap<String, execution::PendingAdmission>,
    id: &str,
    expected_version: u64,
) -> Result<Value> {
    if let Some(conversations) = store.record::<Vec<String>>(DELETED_ASSISTANT, id)? {
        return Ok(json!({"selectedId":null,"deletedConversationIds":conversations}));
    }
    version(catalog.version, expected_version)?;
    if !assistant(catalog, id)?.archived {
        return Err(conflict("只能删除已归档的助手"));
    }
    let (impact, conversations) = impact(store, catalog, pending, id)?;
    if !impact.conversations.is_empty() {
        return Err(conflict("助手还有结果待确认的任务，请处理后再删除"));
    }

    let remove = |kind: &str, id: &str| RecordWrite {
        kind: kind.into(),
        id: id.into(),
        payload: None,
    };
    let mut records = vec![remove(settings::OPTIONS, id)];
    let owned: BTreeSet<_> = conversations
        .iter()
        .filter(|row| row.owner_id == id)
        .map(|row| row.id.clone())
        .collect();
    for mut conversation in conversations {
        if owned.contains(&conversation.id) {
            records.push(remove(CONVERSATION, &conversation.id));
            records.push(remove(runtime::SESSION, &conversation.id));
            continue;
        }
        let had_recipient = conversation.draft.assistant_id.as_deref() == Some(id);
        let had_grant = conversation
            .grant
            .as_ref()
            .is_some_and(|grant| grant.assistant_id == id);
        if had_recipient || had_grant {
            let history = rounds(store, &conversation.id)?;
            conversation.draft = effective_draft(&conversation, &history).0;
            if conversation.draft.assistant_id.as_deref() == Some(id) {
                conversation.draft.assistant_id = None;
                conversation.draft.needs_recipient = true;
                conversation.draft.version += 1;
            }
            conversation.grant = None;
            conversation.version += 1;
            records.push(write(CONVERSATION, &conversation.id, &conversation)?);
        }
    }
    let mut job_ids = BTreeSet::new();
    for job in store.records::<JobRecord>("job")? {
        if job
            .bot
            .as_ref()
            .is_some_and(|turn| owned.contains(&turn.conversation_id))
        {
            if job.status == "recoveryRequired" && !store.has_record(ATTENTION, &job.id)? {
                return Err(conflict(
                    "单聊有尚待核对的执行结果，请在待处理中核对后再删除",
                ));
            }
            job_ids.insert(job.id.clone());
            records.extend([
                remove("job", &job.id),
                remove(execution::EVIDENCE, &job.id),
                remove(ATTENTION, &job.id),
                remove("jobRequest", &job.request_id),
                remove("requestAck", &job.request_id),
                write(jobs::DELETED_REQUEST, &job.request_id, &true)?,
            ]);
        }
    }
    for (request, conversation) in store.record_entries::<String>(execution::CLOSED_REQUEST)? {
        if owned.contains(&conversation) {
            records.push(remove(execution::CLOSED_REQUEST, &request));
            records.push(write(jobs::DELETED_REQUEST, &request, &true)?);
        }
    }
    for channel in &mut catalog.channels {
        channel.settings.member_ids.retain(|member| member != id);
        channel.settings.member_duties.remove(id);
        if channel.settings.default_assistant_id == id {
            channel.settings.default_assistant_id.clear();
        }
    }
    catalog.assistants.retain(|row| row.id != id);
    catalog.version += 1;
    records.push(write(CATALOG, "main", catalog)?);
    records.push(write(DELETED_ASSISTANT, id, &owned)?);
    store.delete_job_history(None, &job_ids, records)?;
    Ok(json!({"selectedId":null,"deletedConversationIds":owned}))
}

pub(super) fn attention(manager: &JobManager) -> Result<Value> {
    let admissions = execution::pending()?;
    let mut store = jobs::lock_store(&manager.store)?;
    let catalog = catalog(&mut store)?;
    let conversations = store.records::<Conversation>(CONVERSATION)?;
    let identify = |id: &str| {
        let conversation = conversations.iter().find(|row| row.id == id)?;
        let owner = catalog
            .channels
            .iter()
            .find(|row| row.id == conversation.owner_id)
            .map(|row| row.settings.name.as_str())
            .or_else(|| {
                assistant(&catalog, &conversation.owner_id)
                    .ok()
                    .map(|row| row.settings.name.as_str())
            })?;
        Some(owner)
    };
    let mut rows = Vec::new();
    for job in store.records::<JobRecord>("job")?.into_iter().rev() {
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        if super::check_delivery_job_visibility(&mut store, &job).is_err() {
            continue;
        }
        let Some(turn) = job.bot else { continue };
        let state = match job.status.as_str() {
            "waitingInput" => "answer",
            "stopping" => "stop",
            "interrupted" | "recoveryRequired" if !store.has_record(ATTENTION, &job.id)? => {
                "interrupted"
            }
            _ => continue,
        };
        rows.push(json!({"conversationId":turn.conversation_id,"owner":identify(&turn.conversation_id),
            "assistant":turn.assistant_name,"prompt":turn.prompt.chars().take(160).collect::<String>(),
            "jobId":job.id,"requestId":job.request_id,"state":state}));
    }
    for (id, pending) in admissions.iter() {
        if rows.iter().any(|row| row["requestId"] == id.as_str()) {
            continue;
        }
        let conv = conversation(&mut store, &pending.conversation_id)?;
        rows.push(json!({"conversationId":conv.id,"owner":identify(&conv.id),
            "assistant":assistant(&catalog, &pending.assistant_id).ok().map(|row| &row.settings.name),
            "prompt":conv.draft.text.chars().take(160).collect::<String>(),"jobId":null,"requestId":id,"state":"receipt"}));
    }
    Ok(json!(rows))
}

pub(super) fn mark_reviewed(manager: &JobManager, id: &str) -> Result<Value> {
    let mut store = jobs::lock_store(&manager.store)?;
    let job = store
        .record::<JobRecord>("job", id)?
        .ok_or_else(|| sources::missing("轮次不存在"))?;
    if job.bot.is_none() || !matches!(job.status.as_str(), "interrupted" | "recoveryRequired") {
        return Err(conflict("只可关闭已经到达中断终态的提醒"));
    }
    store.put_record(ATTENTION, id, &true)?;
    Ok(json!({"reviewed":true}))
}
