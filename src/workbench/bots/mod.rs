#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod delivery;
mod execution;
mod lifecycle;
mod runtime;
mod settings;
mod trace;
pub(super) use execution::ask_question;

use super::{
    agent::AgentHost,
    agent_protocol::PiModel,
    api::{decode, encode},
    jobs::{self, JobManager, JobRecord},
    model::ProjectRecord,
    sources,
    sqlite::{CommitEffects, RecordWrite},
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};

const CATALOG: &str = "botCatalog";
const CONVERSATION: &str = "botConversation";
const MAX_NAME: usize = 120;
const MAX_INSTRUCTION: usize = 16 * 1024;
const MAX_DRAFT: usize = 32 * 1024;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Profile {
    #[default]
    Custom,
    Spec,
    Frontend,
    Backend,
}

impl Profile {
    fn instruction(&self) -> &'static str {
        match self {
            Self::Custom => "",
            Self::Spec => "负责梳理业务规格、待决定的问题和可验证的验收条件。",
            Self::Frontend => "负责页面、组件、交互、可访问性与前端工程证据。",
            Self::Backend => "负责领域行为、应用服务、接口与数据边界。",
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Runtime {
    host: AgentHost,
    model: Option<PiModel>,
}

impl Default for Runtime {
    fn default() -> Self {
        Self {
            host: AgentHost::Pi,
            model: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssistantSettings {
    name: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    instruction: String,
    #[serde(default)]
    profile: Profile,
    #[serde(default)]
    runtime: Runtime,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Assistant {
    id: String,
    version: u64,
    folder_id: Option<String>,
    settings: AssistantSettings,
    #[serde(default)]
    archived: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChannelSettings {
    name: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    instruction: String,
    #[serde(default)]
    purpose: String,
    #[serde(default)]
    expected_delivery: String,
    #[serde(default)]
    member_duties: BTreeMap<String, String>,
    member_ids: Vec<String>,
    default_assistant_id: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Channel {
    id: String,
    folder_id: Option<String>,
    settings: ChannelSettings,
    current_id: String,
    #[serde(default)]
    archived: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Folder {
    id: String,
    name: String,
    collapsed: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    version: u64,
    assistants: Vec<Assistant>,
    channels: Vec<Channel>,
    folders: Vec<Folder>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    version: u64,
    text: String,
    assistant_id: Option<String>,
    #[serde(default)]
    needs_recipient: bool,
    #[serde(default)]
    reference: Option<lifecycle::Reference>,
    #[serde(default)]
    expected_delivery: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Checkout {
    project_id: String,
    name: String,
    path: String,
    branch: Option<String>,
    head: String,
    digest: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Grant {
    id: String,
    assistant_id: String,
    assistant_version: u64,
    checkout: String,
    runtime: Runtime,
    #[serde(default)]
    runtime_identity: Option<String>,
    #[serde(default)]
    expected_model: Option<PiModel>,
    #[serde(default)]
    folder_scope: settings::Scope,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Conversation {
    id: String,
    owner_id: String,
    title: String,
    archived: bool,
    created_at: String,
    version: u64,
    runtime: Option<Runtime>,
    checkout: Option<Checkout>,
    draft: Draft,
    grant: Option<Grant>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Round {
    conversation_id: String,
    assistant_id: String,
    assistant_name: String,
    assistant_profile: Profile,
    prompt: String,
    draft_version: u64,
    checkout: Option<Checkout>,
    edit: bool,
    grant_id: Option<String>,
    runtime: Runtime,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    effective_settings: Option<EffectiveSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reference: Option<lifecycle::Reference>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    expected_delivery: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct EffectiveSettings {
    profile_instruction: String,
    assistant_instruction: String,
    channel_instruction: Option<String>,
    #[serde(default)]
    memory_count: usize,
    #[serde(default)]
    scope: settings::Scope,
    #[serde(default)]
    skills: Vec<String>,
    #[serde(default)]
    channel_purpose: String,
    #[serde(default)]
    member_duty: String,
}

impl Round {
    pub(super) fn has_checkout(&self) -> bool {
        self.checkout.is_some()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GrantBasis {
    assistant_version: u64,
    runtime: Runtime,
    model: Option<PiModel>,
    #[serde(default)]
    folder_scope: Option<settings::Scope>,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    SaveAssistant {
        version: u64,
        id: Option<String>,
        settings: AssistantSettings,
        #[serde(default)]
        preserve_instruction: bool,
        #[serde(default)]
        source_id: Option<String>,
        #[serde(default)]
        source_revision: Option<u64>,
    },
    SaveAssistantInstruction {
        version: u64,
        id: String,
        expected_instruction: String,
        instruction: String,
    },
    SaveChannel {
        version: u64,
        id: Option<String>,
        settings: ChannelSettings,
    },
    SetObjectArchived {
        version: u64,
        id: String,
        archived: bool,
    },
    DeleteArchivedAssistant {
        version: u64,
        id: String,
    },
    SaveFolder {
        version: u64,
        id: Option<String>,
        name: String,
    },
    FoldFolder {
        version: u64,
        id: String,
        collapsed: bool,
    },
    DeleteFolder {
        version: u64,
        id: String,
    },
    Move {
        version: u64,
        id: String,
        folder_id: Option<String>,
    },
    NewConversation {
        version: u64,
        owner_id: String,
    },
    SaveConversation {
        id: String,
        version: u64,
        title: String,
        archived: bool,
    },
    SaveDraft {
        id: String,
        version: u64,
        text: String,
        assistant_id: Option<String>,
        #[serde(default)]
        select_recipient: bool,
        #[serde(default)]
        reference: Option<lifecycle::Reference>,
        #[serde(default)]
        expected_delivery: Vec<String>,
    },
    SetRuntime {
        id: String,
        version: u64,
        runtime: Runtime,
    },
    SetCheckout {
        id: String,
        version: u64,
        project_id: Option<String>,
        checkout: Option<String>,
    },
    GrantEdit {
        id: String,
        version: u64,
        assistant_id: String,
        checkout: String,
        basis: Option<GrantBasis>,
    },
    RevokeEdit {
        id: String,
        version: u64,
    },
}

fn conflict(message: &str) -> YssError {
    YssError::new(ErrorCode::Conflict, message)
}

fn bounded(text: &str, maximum: usize, required: bool) -> Result<String> {
    let text = text.trim();
    if (required && text.is_empty()) || text.len() > maximum || text.contains('\0') {
        return Err(sources::invalid("请填写非空名称并核对内容长度"));
    }
    Ok(text.into())
}

fn label(text: &str) -> Result<String> {
    if text.trim().chars().any(char::is_control) {
        return Err(sources::invalid("名称须使用单行文字"));
    }
    bounded(text, MAX_NAME, true)
}

fn version(actual: u64, expected: u64) -> Result<()> {
    if actual == expected {
        return Ok(());
    }
    Err(conflict("记录已更新，请重新加载后核对"))
}

fn write(kind: &str, id: &str, value: &impl Serialize) -> Result<RecordWrite> {
    Ok(RecordWrite {
        kind: kind.into(),
        id: id.into(),
        payload: Some(
            serde_json::to_string(value).map_err(|_| sources::invalid("Bot 记录编码失败"))?,
        ),
    })
}

fn fresh(owner_id: &str, title: &str, runtime: Option<Runtime>) -> Result<Conversation> {
    Ok(Conversation {
        id: fs::unique_id()?,
        owner_id: owner_id.into(),
        title: title.into(),
        archived: false,
        created_at: sources::now(),
        version: 0,
        runtime,
        checkout: None,
        draft: Draft::default(),
        grant: None,
    })
}

fn catalog(store: &mut Store) -> Result<Catalog> {
    Ok(store.record(CATALOG, "main")?.unwrap_or_default())
}

fn conversation(store: &mut Store, id: &str) -> Result<Conversation> {
    store
        .record(CONVERSATION, id)?
        .ok_or_else(|| sources::missing("Bot 会话不存在"))
}

fn rounds(store: &mut Store, id: &str) -> Result<Vec<JobRecord>> {
    let mut rounds: Vec<_> = store
        .records::<JobRecord>("job")?
        .into_iter()
        .filter(|job| {
            job.bot
                .as_ref()
                .is_some_and(|round| round.conversation_id == id)
        })
        .collect();
    rounds.sort_by(|a, b| {
        a.created_at
            .cmp(&b.created_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(rounds)
}

fn available(conv: &Conversation, rounds: &[JobRecord]) -> Result<()> {
    if conv.archived {
        return Err(conflict("历史对话只读"));
    }
    if rounds.iter().any(|job| !job.terminal()) {
        return Err(conflict("当前任务结果尚未明确"));
    }
    Ok(())
}

fn active_grant<'a>(conv: &'a Conversation, history: &[JobRecord]) -> Option<&'a Grant> {
    conv.grant.as_ref().filter(|grant| {
        !history.iter().any(|job| {
            job.bot.as_ref().and_then(|turn| turn.grant_id.as_deref()) == Some(grant.id.as_str())
        })
    })
}

fn effective_draft(conv: &Conversation, history: &[JobRecord]) -> (Draft, bool) {
    let mut draft = conv.draft.clone();
    let consumed = history.iter().any(|job| {
        job.bot.as_ref().is_some_and(|turn| {
            turn.draft_version == conv.draft.version && turn.prompt == conv.draft.text.trim()
        })
    });
    if consumed {
        draft.text.clear();
        draft.assistant_id = None;
        draft.needs_recipient = false;
        draft.reference = None;
        draft.expected_delivery.clear();
    }
    (draft, consumed)
}

fn view(mut conv: Conversation, history: &[JobRecord], config: &Catalog) -> Value {
    conv.draft = effective_draft(&conv, history).0;
    conv.archived |= lifecycle::owner_archived(config, &conv.owner_id);
    conv.grant = active_grant(&conv, history)
        .filter(|grant| {
            recipient(config, &conv, conv.draft.assistant_id.as_deref()).is_ok_and(|bot| {
                bot.id == grant.assistant_id && bot.version == grant.assistant_version
            })
        })
        .cloned();
    json!({"conversation":conv,"rounds":history})
}

fn assistant<'a>(catalog: &'a Catalog, id: &str) -> Result<&'a Assistant> {
    catalog
        .assistants
        .iter()
        .find(|bot| bot.id == id)
        .ok_or_else(|| sources::missing("助手不存在"))
}

fn recipient<'a>(
    catalog: &'a Catalog,
    conv: &Conversation,
    named: Option<&str>,
) -> Result<&'a Assistant> {
    if let Some(channel) = catalog
        .channels
        .iter()
        .find(|channel| channel.id == conv.owner_id)
    {
        let id = named.unwrap_or(&channel.settings.default_assistant_id);
        if !channel
            .settings
            .member_ids
            .iter()
            .any(|member| member == id)
        {
            return Err(conflict("点名助手已移出频道，请重新选择"));
        }
        if channel.archived {
            return Err(conflict("此频道已归档，请恢复后发送"));
        }
        let member = assistant(catalog, id)?;
        if member.archived {
            return Err(conflict("接手助手已归档，请重新选择在用成员"));
        }
        return Ok(member);
    }
    if named.is_some() {
        return Err(sources::invalid("单聊的接手助手由会话决定"));
    }
    let bot = assistant(catalog, &conv.owner_id)?;
    if bot.archived {
        return Err(conflict("此助手已归档，请恢复后发送"));
    }
    Ok(bot)
}

fn catalog_view(store: &mut Store) -> Result<Value> {
    let rows = store.records::<Conversation>(CONVERSATION)?;
    let mut summaries = rows.iter().map(|conv| json!({
        "id":conv.id,"ownerId":conv.owner_id,"title":conv.title,"archived":conv.archived,"createdAt":conv.created_at,
    })).collect::<Vec<_>>();
    summaries.sort_by(|a, b| b["createdAt"].as_str().cmp(&a["createdAt"].as_str()));
    let catalog = catalog(store)?;
    let projects = store
        .state()
        .projects
        .iter()
        .filter(|p| p.active)
        .collect::<Vec<_>>();
    Ok(json!({"catalog":catalog,"conversations":summaries,"projects":projects}))
}

fn checked_project(store: &Store, id: &str) -> Result<ProjectRecord> {
    let project = sources::project(store.state(), id)?;
    if !project.active {
        return Err(conflict("登记工程已停用"));
    }
    Ok(project.clone())
}

fn checked_checkout(
    manager: &JobManager,
    project_id: &str,
    cancel: &Cancellation,
) -> Result<Checkout> {
    let (project, data_dir) = {
        let store = jobs::lock_store(&manager.store)?;
        (
            checked_project(&store, project_id)?,
            store.data_dir().to_path_buf(),
        )
    };
    Ok(execution::pin_checkout(&project, &data_dir, cancel)?.public)
}

fn change_catalog(
    store: &mut Store,
    command: Command,
    pending: &BTreeMap<String, execution::PendingAdmission>,
    creation: Option<(&str, String)>,
) -> Result<Value> {
    let mut state = catalog(store)?;
    if let Command::DeleteArchivedAssistant { id, version } = command {
        return lifecycle::delete_assistant(store, &mut state, pending, &id, version);
    }
    let mut records = Vec::new();
    let mut selected = None;
    let expected_version = match command {
        Command::SaveAssistant { version, .. }
        | Command::SaveAssistantInstruction { version, .. }
        | Command::SaveChannel { version, .. }
        | Command::SetObjectArchived { version, .. }
        | Command::SaveFolder { version, .. }
        | Command::FoldFolder { version, .. }
        | Command::DeleteFolder { version, .. }
        | Command::Move { version, .. }
        | Command::NewConversation { version, .. } => version,
        _ => return Err(sources::invalid("无效的 Bot 配置操作")),
    };
    version(state.version, expected_version)?;
    match command {
        Command::SaveAssistant {
            id,
            mut settings,
            preserve_instruction,
            source_id,
            source_revision,
            ..
        } => {
            settings.name = label(&settings.name)?;
            settings.title = bounded(&settings.title, MAX_NAME, false)?;
            settings.instruction = bounded(&settings.instruction, MAX_INSTRUCTION, false)?;
            settings.runtime.validate()?;
            if let Some(id) = id {
                let bot = state
                    .assistants
                    .iter_mut()
                    .find(|bot| bot.id == id)
                    .ok_or_else(|| sources::missing("助手不存在"))?;
                if bot.archived {
                    return Err(conflict("请先恢复助手"));
                }
                if preserve_instruction {
                    settings.instruction.clone_from(&bot.settings.instruction);
                }
                bot.settings = settings;
                bot.version += 1;
            } else {
                let id = fs::unique_id()?;
                if let Some(source) = source_id {
                    assistant(&state, &source)?;
                    records.push(settings::copy_options(
                        store,
                        &id,
                        &source,
                        source_revision,
                    )?);
                }
                let conv = fresh(&id, "新会话", Some(settings.runtime.clone()))?;
                selected = Some(conv.id.clone());
                records.push(write(CONVERSATION, &conv.id, &conv)?);
                state.assistants.push(Assistant {
                    id,
                    settings,
                    version: 0,
                    folder_id: None,
                    archived: false,
                });
            }
        }
        Command::SaveAssistantInstruction {
            id,
            expected_instruction,
            instruction,
            ..
        } => {
            let bot = state
                .assistants
                .iter_mut()
                .find(|bot| bot.id == id)
                .ok_or_else(|| sources::missing("助手不存在"))?;
            if bot.settings.instruction != expected_instruction {
                return Err(conflict("角色指令已有更新，请核对已保存内容和当前草稿"));
            }
            if bot.archived {
                return Err(conflict("请先恢复助手"));
            }
            bot.settings.instruction = bounded(&instruction, MAX_INSTRUCTION, false)?;
            bot.version += 1;
        }
        Command::SaveChannel {
            id, mut settings, ..
        } => {
            settings.name = label(&settings.name)?;
            settings.title = bounded(&settings.title, MAX_NAME, false)?;
            settings.instruction = bounded(&settings.instruction, MAX_INSTRUCTION, false)?;
            settings.purpose = bounded(&settings.purpose, MAX_INSTRUCTION, false)?;
            settings.expected_delivery =
                bounded(&settings.expected_delivery, MAX_INSTRUCTION, false)?;
            settings
                .member_duties
                .retain(|id, _| settings.member_ids.contains(id));
            for duty in settings.member_duties.values_mut() {
                *duty = bounded(duty, 2048, false)?;
            }
            let previous = state
                .channels
                .iter()
                .find(|channel| Some(&channel.id) == id.as_ref());
            let mut seen = std::collections::BTreeSet::new();
            if settings.member_ids.is_empty()
                || settings.member_ids.len() > 100
                || !settings.member_ids.iter().all(|id| {
                    seen.insert(id)
                        && assistant(&state, id).is_ok_and(|member| {
                            !member.archived
                                || previous
                                    .is_some_and(|channel| channel.settings.member_ids.contains(id))
                        })
                })
            {
                return Err(sources::invalid(
                    "请至少选择一位助手，每位助手只占一个成员席位",
                ));
            }
            if !settings.member_ids.contains(&settings.default_assistant_id)
                || assistant(&state, &settings.default_assistant_id).is_ok_and(|bot| bot.archived)
            {
                return Err(sources::invalid("请选择一位当前成员作为默认助手"));
            }
            if let Some(id) = id {
                let channel = state
                    .channels
                    .iter_mut()
                    .find(|channel| channel.id == id)
                    .ok_or_else(|| sources::missing("频道不存在"))?;
                if channel.archived {
                    return Err(conflict("请先恢复频道"));
                }
                let history = rounds(store, &channel.current_id)?;
                if pending.values().any(|turn| {
                    turn.conversation_id == channel.current_id
                        && !settings.member_ids.contains(&turn.assistant_id)
                }) || history.iter().any(|job| {
                    !job.terminal()
                        && job
                            .bot
                            .as_ref()
                            .is_some_and(|turn| !settings.member_ids.contains(&turn.assistant_id))
                }) {
                    return Err(conflict("待移出助手仍有未结束任务，请等待结果或停止运行"));
                }
                let mut current = conversation(store, &channel.current_id)?;
                let (mut draft, _) = effective_draft(&current, &history);
                let removed_recipient = draft.assistant_id.as_ref().is_some_and(|id| {
                    channel.settings.member_ids.contains(id) && !settings.member_ids.contains(id)
                });
                let changed_grant = current.grant.as_ref().is_some_and(|grant| {
                    let next = draft
                        .assistant_id
                        .as_ref()
                        .unwrap_or(&settings.default_assistant_id);
                    grant.assistant_id != *next || removed_recipient
                });
                if removed_recipient || changed_grant {
                    draft.needs_recipient |= removed_recipient;
                    current.draft = draft;
                    // Keep the consumed draft version reserved for the accepted round.
                    current.draft.version += 1;
                    current.grant = None;
                    current.version += 1;
                    records.push(write(CONVERSATION, &current.id, &current)?);
                }
                channel.settings = settings;
            } else {
                let id = fs::unique_id()?;
                let conv = fresh(&id, "对话 1", None)?;
                selected = Some(conv.id.clone());
                records.push(write(CONVERSATION, &conv.id, &conv)?);
                state.channels.push(Channel {
                    id,
                    current_id: conv.id,
                    settings,
                    folder_id: None,
                    archived: false,
                });
            }
        }
        Command::SetObjectArchived { id, archived, .. } => {
            records.extend(lifecycle::archive(
                store, &mut state, pending, &id, archived,
            )?);
        }
        Command::SaveFolder { id, name, .. } => {
            let name = label(&name)?;
            if state.folders.iter().any(|folder| {
                Some(&folder.id) != id.as_ref() && folder.name.to_lowercase() == name.to_lowercase()
            }) {
                return Err(conflict("已有同名文件夹"));
            }
            if let Some(id) = id {
                state
                    .folders
                    .iter_mut()
                    .find(|folder| folder.id == id)
                    .ok_or_else(|| sources::missing("文件夹不存在"))?
                    .name = name;
            } else {
                state.folders.push(Folder {
                    id: fs::unique_id()?,
                    name,
                    collapsed: false,
                });
            }
        }
        Command::FoldFolder { id, collapsed, .. } => {
            state
                .folders
                .iter_mut()
                .find(|folder| folder.id == id)
                .ok_or_else(|| sources::missing("文件夹不存在"))?
                .collapsed = collapsed;
        }
        Command::DeleteFolder { id, .. } => {
            state.folders.retain(|folder| folder.id != id);
            for folder in state
                .assistants
                .iter_mut()
                .map(|bot| &mut bot.folder_id)
                .chain(
                    state
                        .channels
                        .iter_mut()
                        .map(|channel| &mut channel.folder_id),
                )
            {
                if folder.as_deref() == Some(&id) {
                    *folder = None;
                }
            }
        }
        Command::Move { id, folder_id, .. } => {
            if folder_id
                .as_ref()
                .is_some_and(|id| !state.folders.iter().any(|folder| &folder.id == id))
            {
                return Err(sources::missing("文件夹不存在"));
            }
            if let Some(bot) = state.assistants.iter_mut().find(|bot| bot.id == id) {
                bot.folder_id = folder_id;
            } else if let Some(channel) = state.channels.iter_mut().find(|channel| channel.id == id)
            {
                channel.folder_id = folder_id;
            } else {
                return Err(sources::missing("助手或频道不存在"));
            }
        }
        Command::NewConversation { owner_id, .. } => {
            if lifecycle::owner_archived(&state, &owner_id) {
                return Err(conflict("请先恢复已归档对象"));
            }
            let conv = if let Some(channel) = state
                .channels
                .iter_mut()
                .find(|channel| channel.id == owner_id)
            {
                let mut old = conversation(store, &channel.current_id)?;
                if pending.values().any(|turn| turn.conversation_id == old.id) {
                    return Err(conflict("原请求仍在核对受理结果"));
                }
                available(&old, &rounds(store, &old.id)?)?;
                old.archived = true;
                old.version += 1;
                old.grant = None;
                records.push(write(CONVERSATION, &old.id, &old)?);
                let count = store
                    .records::<Conversation>(CONVERSATION)?
                    .iter()
                    .filter(|conv| conv.owner_id == owner_id)
                    .count();
                let conv = fresh(&owner_id, &format!("对话 {}", count + 1), None)?;
                channel.current_id.clone_from(&conv.id);
                conv
            } else {
                fresh(
                    &owner_id,
                    "新会话",
                    Some(assistant(&state, &owner_id)?.settings.runtime.clone()),
                )?
            };
            selected = Some(conv.id.clone());
            records.push(write(CONVERSATION, &conv.id, &conv)?);
        }
        _ => unreachable!("catalog commands validated above"),
    }
    state.version += 1;
    records.push(write(CATALOG, "main", &state)?);
    if let Some((request, fingerprint)) = creation {
        let id = selected
            .as_deref()
            .ok_or_else(|| sources::invalid("创建请求没有初始会话"))?;
        records.push(lifecycle::creation_record(request, &fingerprint, id)?);
    }
    store.write_extensions(&CommitEffects {
        records,
        blobs: Vec::new(),
    })?;
    Ok(json!({"selectedId":selected}))
}

fn apply(manager: &JobManager, command: Command, cancel: &Cancellation) -> Result<Value> {
    // Git verification runs outside the store lock.
    let mut verified_grant = None;
    let checked = match &command {
        Command::SetCheckout {
            project_id: Some(id),
            ..
        } => Some(checked_checkout(manager, id, cancel)?),
        Command::GrantEdit {
            id,
            version: expected,
            assistant_id,
            basis,
            ..
        } => {
            let (scope, settings, native, protected, data_dir, assistant_version, folders) = {
                let mut store = jobs::lock_store(&manager.store)?;
                let conv = conversation(&mut store, id)?;
                let history = rounds(&mut store, id)?;
                available(&conv, &history)?;
                version(conv.version, *expected)?;
                let config = catalog(&mut store)?;
                let bot = recipient(
                    &config,
                    &conv,
                    effective_draft(&conv, &history).0.assistant_id.as_deref(),
                )?;
                if &bot.id != assistant_id {
                    return Err(conflict("接手助手已变化，请重新核对"));
                }
                let checkout = conv
                    .checkout
                    .as_ref()
                    .ok_or_else(|| sources::invalid("请先关联登记工程"))?;
                let options = settings::options(&mut store, &bot.id)?;
                let folders = settings::scope(
                    &options,
                    &checkout.project_id,
                    std::path::Path::new(&checkout.path),
                );
                settings::edit_allowed(&options, &folders)?;
                if basis
                    .as_ref()
                    .and_then(|basis| basis.folder_scope.as_ref())
                    .is_some_and(|seen| seen != &folders)
                    || folders.mode == settings::FolderMode::Selected
                        && basis
                            .as_ref()
                            .and_then(|basis| basis.folder_scope.as_ref())
                            .is_none()
                {
                    return Err(conflict("允许目录已变化，请按当前目录核对后授权"));
                }
                let settings = conv
                    .runtime
                    .clone()
                    .unwrap_or_else(|| bot.settings.runtime.clone());
                if basis.as_ref().is_some_and(|basis| {
                    basis.assistant_version != bot.version || basis.runtime != settings
                }) {
                    return Err(conflict("接手助手或宿主设置已变化，请重新授权"));
                }
                let native = if conv.runtime.is_some() {
                    runtime::load(&mut store, id)?
                } else {
                    None
                };
                (
                    conv.checkout
                        .ok_or_else(|| sources::invalid("请先关联登记工程"))?,
                    settings,
                    native,
                    super::agent::pi_protected_paths(&store),
                    store.data_dir().to_owned(),
                    bot.version,
                    folders,
                )
            };
            let prepared = settings.prepare(
                &data_dir,
                &protected,
                native.as_ref().map(|session| &session.model),
                cancel,
            )?;
            if basis
                .as_ref()
                .and_then(|basis| basis.model.as_ref())
                .is_some_and(|model| Some(model) != prepared.model.as_ref())
            {
                return Err(conflict("实际模型已变化，请重新核对后授权"));
            }
            verified_grant = Some((assistant_version, settings, prepared, folders));
            Some(checked_checkout(manager, &scope.project_id, cancel)?)
        }
        _ => None,
    };
    let id = match &command {
        Command::SaveConversation { id, .. }
        | Command::SaveDraft { id, .. }
        | Command::SetRuntime { id, .. }
        | Command::SetCheckout { id, .. }
        | Command::GrantEdit { id, .. }
        | Command::RevokeEdit { id, .. } => id.clone(),
        _ => {
            let pending = execution::pending()?;
            let mut store = jobs::lock_store(&manager.store)?;
            return change_catalog(&mut store, command, &pending, None);
        }
    };
    let pending = execution::pending()?;
    if !command_is_draft(&command) && pending.values().any(|turn| turn.conversation_id == id) {
        return Err(conflict("原请求仍在核对受理结果"));
    }
    let mut store = jobs::lock_store(&manager.store)?;
    let mut conv = conversation(&mut store, &id)?;
    let history = rounds(&mut store, &id)?;
    conv.draft = effective_draft(&conv, &history).0;
    let config = catalog(&mut store)?;
    if lifecycle::owner_archived(&config, &conv.owner_id) {
        return Err(conflict("对象已归档，只能回看历史"));
    }
    if command_is_draft(&command) {
        if conv.archived {
            return Err(conflict("历史对话只读"));
        }
    } else if !matches!(
        command,
        Command::SaveConversation {
            archived: false,
            ..
        }
    ) {
        available(&conv, &history)?;
    } else if history.iter().any(|job| !job.terminal()) {
        return Err(conflict("当前任务结果尚未明确"));
    }
    match command {
        Command::SaveConversation {
            version: expected,
            title,
            archived,
            ..
        } => {
            version(conv.version, expected)?;
            if config
                .channels
                .iter()
                .any(|channel| channel.id == conv.owner_id)
            {
                return Err(sources::invalid("请从频道设置开始新对话"));
            }
            conv.title = label(&title)?;
            conv.archived = archived;
            if archived {
                conv.grant = None;
            }
        }
        Command::SaveDraft {
            version: expected,
            text,
            assistant_id,
            select_recipient,
            reference,
            expected_delivery,
            ..
        } => {
            version(conv.draft.version, expected)?;
            if text.len() > MAX_DRAFT || text.contains('\0') {
                return Err(sources::invalid("任务草稿过长或格式无效"));
            }
            let selected_recipient = select_recipient || assistant_id != conv.draft.assistant_id;
            if selected_recipient {
                recipient(&config, &conv, assistant_id.as_deref())?;
                conv.grant = None;
            }
            conv.draft = Draft {
                version: expected + 1,
                text,
                assistant_id,
                needs_recipient: conv.draft.needs_recipient && !selected_recipient,
                reference,
                expected_delivery: lifecycle::delivery_requests(expected_delivery, "")?,
            };
            store.put_record(CONVERSATION, &id, &conv)?;
            return Ok(view(conv, &history, &config));
        }
        Command::SetRuntime {
            version: expected,
            runtime,
            ..
        } => {
            version(conv.version, expected)?;
            if !history.is_empty() || conv.runtime.is_none() {
                return Err(conflict("请新建助手会话后选择宿主和模型"));
            }
            runtime.validate()?;
            conv.runtime = Some(runtime);
            conv.grant = None;
        }
        Command::SetCheckout {
            version: expected,
            checkout,
            ..
        } => {
            version(conv.version, expected)?;
            if !history.is_empty()
                && checked.as_ref().map(|x| &x.project_id)
                    != conv.checkout.as_ref().map(|x| &x.project_id)
            {
                return Err(conflict("本段已经受理任务，换工程请开始新对话"));
            }
            if checkout.as_ref() != checked.as_ref().map(|x| &x.digest) {
                return Err(conflict("工程检出已变化，请重新核对"));
            }
            if let Some(scope) = &checked {
                execution::check_registration(&store, scope)?;
            }
            conv.checkout = checked;
            conv.grant = None;
        }
        Command::GrantEdit {
            version: expected,
            assistant_id,
            checkout,
            ..
        } => {
            version(conv.version, expected)?;
            if conv.draft.needs_recipient {
                return Err(conflict("点名助手已移出过，请重新选择接手助手"));
            }
            let scope = checked.ok_or_else(|| sources::invalid("请先关联登记工程"))?;
            execution::check_registration(&store, &scope)?;
            let stored = conv
                .checkout
                .as_ref()
                .ok_or_else(|| sources::invalid("请先关联登记工程"))?;
            if checkout != scope.digest || stored.digest != scope.digest {
                return Err(conflict("编辑授权未生效，检出已变化，请重新核对"));
            }
            let bot = recipient(&config, &conv, conv.draft.assistant_id.as_deref())?;
            if bot.id != assistant_id {
                return Err(conflict("接手助手已变化，请重新核对"));
            }
            let (assistant_version, verified_runtime, prepared, verified_folders) =
                verified_grant.ok_or_else(|| conflict("无法核对 Bot 编辑授权"))?;
            let options = settings::options(&mut store, &bot.id)?;
            let folders = settings::scope(
                &options,
                &scope.project_id,
                std::path::Path::new(&scope.path),
            );
            settings::edit_allowed(&options, &folders)?;
            let runtime = conv
                .runtime
                .clone()
                .unwrap_or_else(|| bot.settings.runtime.clone());
            if assistant_version != bot.version
                || verified_runtime != runtime
                || verified_folders != folders
            {
                return Err(conflict("接手助手或宿主设置已变化，请重新授权"));
            }
            conv.grant = Some(Grant {
                id: fs::unique_id()?,
                assistant_id,
                assistant_version,
                checkout,
                runtime,
                runtime_identity: Some(prepared.identity),
                expected_model: prepared.model,
                folder_scope: folders,
            });
        }
        Command::RevokeEdit {
            version: expected, ..
        } => {
            version(conv.version, expected)?;
            conv.grant = None;
        }
        _ => unreachable!("conversation commands validated above"),
    }
    conv.version += 1;
    store.put_record(CONVERSATION, &id, &conv)?;
    Ok(view(conv, &history, &config))
}

fn command_is_draft(command: &Command) -> bool {
    matches!(command, Command::SaveDraft { .. })
}

pub(super) fn route(
    manager: &Arc<JobManager>,
    method: &str,
    route: &[&str],
    query: &BTreeMap<String, String>,
    bytes: &[u8],
    cancel: &Cancellation,
) -> Result<Value> {
    Ok(match (method, route) {
        (_, ["deliveries", path @ ..]) => {
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            {
                delivery::route(manager, method, path, query, bytes, cancel)?
            }
            #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
            {
                let _ = path;
                return Err(conflict("当前平台尚未验证 Bot 工程任务的 DSH 隔离"));
            }
        }
        ("GET", []) => catalog_view(&mut *jobs::lock_store(&manager.store)?)?,
        ("POST", []) => apply(manager, decode(bytes)?, cancel)?,
        ("POST", ["creations", request]) => lifecycle::create(manager, request, bytes)?,
        ("POST", ["creations", request, "receipt"]) => {
            lifecycle::creation_receipt(manager, request)?
        }
        ("GET", ["attention"]) => lifecycle::attention(manager)?,
        ("POST", ["attention", job]) => lifecycle::mark_reviewed(manager, job)?,
        ("GET", ["objects", id, "archive"]) => lifecycle::archive_impact(manager, id)?,
        ("GET", ["assistants", id, "configuration"]) => settings::get(
            manager,
            id,
            query.get("projectId").map(String::as_str),
            query.get("path").map(String::as_str),
            query.get("channel").is_some_and(|value| value == "1"),
            cancel,
        )?,
        ("POST", ["assistants", id, "configuration"]) => {
            settings::change(manager, id, decode(bytes)?)?
        }
        ("GET", ["checkout"]) => encode(checked_checkout(
            manager,
            query
                .get("projectId")
                .ok_or_else(|| sources::invalid("请选择登记工程"))?,
            cancel,
        )?)?,
        ("GET", [id]) => {
            let mut store = jobs::lock_store(&manager.store)?;
            view(
                conversation(&mut store, id)?,
                &rounds(&mut store, id)?,
                &catalog(&mut store)?,
            )
        }
        ("POST", [id, "rounds"]) => encode(execution::start(manager, id, decode(bytes)?, cancel)?)?,
        ("POST", [id, "receipt", request]) => execution::receipt(manager, id, request)?,
        ("GET", [id, "rounds", job_id, "messages"]) => {
            round_job(&mut *jobs::lock_store(&manager.store)?, id, job_id)?;
            let before = query
                .get("before")
                .map(|value| super::api::event_cursor(value))
                .transpose()?;
            super::activities::bot_messages(manager, job_id, before)?
        }
        ("GET", [id, "rounds", job_id, "trace"]) => trace::view(manager, id, job_id)?,
        ("GET", [id, "rounds", job_id, "evidence"]) => execution::evidence(manager, id, job_id)?,
        _ => return Err(sources::missing("Bot 接口不存在")),
    })
}

fn belongs(job: &JobRecord, id: &str) -> bool {
    job.bot
        .as_ref()
        .is_some_and(|turn| turn.conversation_id == id)
}

fn round_job(store: &mut Store, conversation_id: &str, job_id: &str) -> Result<JobRecord> {
    let job = store
        .record::<JobRecord>("job", job_id)?
        .filter(|job| belongs(job, conversation_id))
        .ok_or_else(|| sources::missing("未找到该会话的原轮"))?;
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    delivery::check_job_visibility(store, &job)?;
    Ok(job)
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) use delivery::check_job_visibility as check_delivery_job_visibility;

pub(super) fn input_value(request: &Value, value: &Value) -> Result<String> {
    let answer = value
        .as_str()
        .ok_or_else(|| sources::invalid("请填写答复"))?;
    let answer = bounded(answer, 2400, true)?;
    if request["protocolMethod"] != "bot/askQuestion" {
        return Err(sources::invalid("答复不属于本轮 Bot 提问"));
    }
    Ok(answer)
}
