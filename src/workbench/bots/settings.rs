use super::*;
use crate::{
    fs::{FileSnapshot, Root, RootIdentity},
    model::{RelPath, Sha256},
    workbench::agent_workspace::protected_file_name,
};
use std::{collections::BTreeSet, path::Path};
mod skills;
pub(super) use skills::{Skill, usable_skills};

pub(super) const OPTIONS: &str = "botAssistantOptions";
const MAX_MEMORY: usize = 64;
const MAX_MEMORY_TEXT: usize = 600;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Permission {
    ReadOnly,
    #[default]
    RequestEdit,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum FolderMode {
    #[default]
    Default,
    Selected,
    Blocked,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct FolderRule {
    pub mode: FolderMode,
    pub directories: BTreeMap<String, RootIdentity>,
    pub review: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum MemoryState {
    Candidate,
    Saved,
    Ignored,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Memory {
    id: String,
    text: String,
    state: MemoryState,
    conversation_id: Option<String>,
    round_id: Option<String>,
    updated_at: String,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct SkillChoice {
    pub fingerprint: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Options {
    revision: u64,
    memories: Vec<Memory>,
    memory_enabled: bool,
    pub skills: BTreeMap<String, SkillChoice>,
    pub permission: Permission,
    pub folders: BTreeMap<String, FolderRule>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            revision: 0,
            memories: Vec::new(),
            memory_enabled: true,
            skills: BTreeMap::new(),
            permission: Permission::default(),
            folders: BTreeMap::new(),
        }
    }
}

impl Options {
    pub(super) fn memory_context(&self, solo: bool) -> Vec<&str> {
        if !solo || !self.memory_enabled {
            return Vec::new();
        }
        self.memories
            .iter()
            .filter(|row| row.state == MemoryState::Saved)
            .map(|row| row.text.as_str())
            .collect()
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Scope {
    pub mode: FolderMode,
    pub directories: BTreeMap<String, RootIdentity>,
    pub unavailable: Vec<String>,
    pub reason: Option<String>,
}

impl Scope {
    pub(super) fn permits_files(&self) -> bool {
        self.mode != FolderMode::Blocked
            && (self.mode != FolderMode::Selected || !self.directories.is_empty())
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Update {
    MemoryEnabled {
        enabled: bool,
    },
    SaveMemory {
        id: String,
        text: String,
    },
    ConfirmMemory {
        id: String,
        text: String,
    },
    ForgetMemory {
        id: String,
    },
    Permission {
        permission: Permission,
    },
    Folders {
        project_id: String,
        mode: FolderMode,
        directories: Vec<String>,
    },
    Skills {
        choices: BTreeMap<String, SkillChoice>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Request {
    revision: u64,
    #[serde(flatten)]
    update: Update,
}

pub(super) fn options(store: &mut Store, assistant_id: &str) -> Result<Options> {
    Ok(store.record(OPTIONS, assistant_id)?.unwrap_or_default())
}

pub(super) fn copy_options(
    store: &mut Store,
    id: &str,
    source: &str,
    expected: Option<u64>,
) -> Result<RecordWrite> {
    let source = options(store, source)?;
    if expected.is_some_and(|revision| revision != source.revision) {
        return Err(conflict(
            "来源助手的权限或技能配置已有更新，请重新核对复用范围",
        ));
    }
    write(
        OPTIONS,
        id,
        &Options {
            permission: source.permission,
            skills: source.skills,
            folders: source
                .folders
                .into_iter()
                .map(|(project, mut rule)| {
                    rule.review = true;
                    (project, rule)
                })
                .collect(),
            ..Options::default()
        },
    )
}

fn directory(root: &Root, path: &str) -> Result<RootIdentity> {
    let relative = RelPath::new(path)?;
    if relative.as_str().split('/').any(protected_file_name) {
        return Err(sources::invalid("该目录属于工作台保护范围"));
    }
    match root.inspect(&relative)? {
        FileSnapshot::Directory { identity } => Ok(identity),
        _ => Err(sources::invalid("请选择工程内现有的普通目录")),
    }
}

pub(super) fn scope(options: &Options, project_id: &str, path: &Path) -> Scope {
    let Some(rule) = options.folders.get(project_id) else {
        return Scope::default();
    };
    if rule.review {
        return Scope {
            mode: FolderMode::Blocked,
            reason: Some("复制的目录范围需重新核对".into()),
            ..Scope::default()
        };
    }
    if rule.mode != FolderMode::Selected {
        return Scope {
            mode: rule.mode,
            reason: (rule.mode == FolderMode::Blocked).then(|| "助手禁止访问该工程的文件".into()),
            ..Scope::default()
        };
    }
    let root = Root::open(path).ok();
    let mut result = Scope {
        mode: FolderMode::Selected,
        ..Scope::default()
    };
    for (path, identity) in &rule.directories {
        if root
            .as_ref()
            .and_then(|root| directory(root, path).ok())
            .as_ref()
            == Some(identity)
        {
            result.directories.insert(path.clone(), identity.clone());
        } else {
            result.unavailable.push(path.clone());
        }
    }
    if result.directories.is_empty() {
        result.reason = Some("当前没有已核对且有效的允许目录".into());
    }
    result
}

pub(super) fn edit_allowed(options: &Options, scope: &Scope) -> Result<()> {
    if let Some(reason) = &scope.reason {
        return Err(conflict(reason));
    }
    if options.permission == Permission::ReadOnly {
        return Err(conflict("助手的工程权限上限为仅只读"));
    }
    Ok(())
}

pub(super) fn context_key(
    memory: &[&str],
    scope: &Scope,
    skills: &[String],
) -> Result<Option<String>> {
    if memory.is_empty() && scope.mode == FolderMode::Default && skills.is_empty() {
        return Ok(None);
    }
    let bytes = serde_json::to_vec(&(memory, scope, skills))
        .map_err(|_| sources::invalid("无法记录助手生效设置"))?;
    Ok(Some(Sha256::of(&bytes).into()))
}

fn memory_text(text: &str) -> Result<String> {
    let text = bounded(text, MAX_MEMORY_TEXT, true)?;
    let lower = text.to_ascii_lowercase();
    if text.lines().count() > 4
        || [
            "bearer ",
            "password",
            "api_key",
            "api-key",
            "secret",
            "private key",
            "token=",
            "http://",
            "https://",
            "凭据",
            "密钥",
            "密码",
            ".env",
            ".git/",
            "授权码",
            "日志原文",
            "sk-",
        ]
        .iter()
        .any(|part| lower.contains(part))
    {
        return Err(sources::invalid(
            "记忆只接受通用偏好和工作约定，请移除凭据、链接和原始日志",
        ));
    }
    Ok(text)
}

pub(super) fn propose(context: &jobs::JobContext, round: &Round) -> Result<bool> {
    let preference = round
        .prompt
        .trim()
        .split(['\n', '。', '！', '？'])
        .next()
        .unwrap_or_default()
        .trim();
    if preference.len() > MEM_CANDIDATE_BYTES
        || !["以后", "今后", "往后", "从现在起", "请记住"]
            .iter()
            .any(|part| preference.starts_with(part))
        || ![
            "结论", "清单", "语言", "格式", "简要", "详细", "依据", "步骤",
        ]
        .iter()
        .any(|part| preference.contains(part))
    {
        return Ok(false);
    }
    let Ok(text) = memory_text(preference) else {
        return Ok(false);
    };
    let mut store = jobs::lock_store(&context.store)?;
    let mut options = options(&mut store, &round.assistant_id)?;
    if options.memories.len() >= MAX_MEMORY
        || options
            .memories
            .iter()
            .any(|row| row.id == context.id || row.text == text)
    {
        return Ok(false);
    }
    options.memories.push(Memory {
        id: context.id.clone(),
        text,
        state: MemoryState::Candidate,
        conversation_id: Some(round.conversation_id.clone()),
        round_id: Some(context.id.clone()),
        updated_at: sources::now(),
    });
    options.revision += 1;
    store.put_record(OPTIONS, &round.assistant_id, &options)?;
    Ok(true)
}

const MEM_CANDIDATE_BYTES: usize = 240;

pub(super) fn get(
    manager: &JobManager,
    id: &str,
    project: Option<&str>,
    path: Option<&str>,
    channel_view: bool,
    cancel: &Cancellation,
) -> Result<Value> {
    let (mut options, project, profile) = {
        let mut store = jobs::lock_store(&manager.store)?;
        let config = catalog(&mut store)?;
        let profile = assistant(&config, id)?.settings.profile.clone();
        let project = project.map(|id| checked_project(&store, id)).transpose()?;
        (options(&mut store, id)?, project, profile)
    };
    if channel_view {
        options.memories.clear();
    }
    let mut entries = Vec::new();
    let mut effective_scope = Scope::default();
    if let Some(project) = &project {
        let project_path = Path::new(&project.root_path);
        effective_scope = scope(&options, &project.id, project_path);
        if let Some(path) = path {
            let root = Root::open(project_path)?;
            let path = if path.is_empty() {
                None
            } else {
                directory(&root, path)?;
                Some(RelPath::new(path)?)
            };
            let mut budget = 256;
            let (rows, _) = root.source_entries(path.as_ref(), &mut budget, cancel)?;
            for (name, metadata) in rows {
                if metadata.is_dir() && !protected_file_name(&name) {
                    entries.push(
                        path.as_ref()
                            .map_or_else(|| name.clone(), |parent| format!("{parent}/{name}")),
                    );
                }
            }
            entries.sort();
        }
    }
    let skills = skills::catalog(
        &options,
        &profile,
        project.as_ref(),
        &effective_scope,
        cancel,
    )?;
    Ok(
        json!({"options": options, "scope": effective_scope, "directories": entries, "skills": skills}),
    )
}

pub(super) fn change(manager: &JobManager, id: &str, request: Request) -> Result<Value> {
    let admissions = execution::pending()?;
    let mut store = jobs::lock_store(&manager.store)?;
    if assistant(&catalog(&mut store)?, id)?.archived {
        return Err(conflict("请先恢复助手"));
    }
    let mut options = options(&mut store, id)?;
    let mut records = Vec::new();
    if let Update::ConfirmMemory { id, text } = &request.update
        && options
            .memories
            .iter()
            .any(|row| row.id == *id && row.state == MemoryState::Saved && row.text == text.trim())
    {
        return encode(options);
    }
    version(options.revision, request.revision)?;
    match request.update {
        Update::MemoryEnabled { enabled } => options.memory_enabled = enabled,
        Update::SaveMemory { id, text } => {
            let text = memory_text(&text)?;
            if let Some(row) = options
                .memories
                .iter_mut()
                .find(|row| row.id == id && row.state == MemoryState::Saved)
            {
                row.text = text;
                row.updated_at = sources::now();
            } else {
                if id.len() > 64
                    || id.is_empty()
                    || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || options.memories.len() >= MAX_MEMORY
                    || options.memories.iter().any(|row| row.id == id)
                {
                    return Err(sources::invalid("新增记忆标识无效，或已达到记忆数量上限"));
                }
                options.memories.push(Memory {
                    id,
                    text,
                    state: MemoryState::Saved,
                    conversation_id: None,
                    round_id: None,
                    updated_at: sources::now(),
                });
            }
        }
        Update::ConfirmMemory { id, text } => {
            let text = memory_text(&text)?;
            let row = options
                .memories
                .iter_mut()
                .find(|row| row.id == id && row.state == MemoryState::Candidate)
                .ok_or_else(|| conflict("该候选已处理，请重新核对"))?;
            row.state = MemoryState::Saved;
            row.text = text;
            row.updated_at = sources::now();
        }
        Update::ForgetMemory { id } => {
            if let Some(row) = options
                .memories
                .iter_mut()
                .find(|row| row.id == id && row.round_id.is_some())
            {
                row.state = MemoryState::Ignored;
                row.text.clear();
                row.updated_at = sources::now();
            } else {
                options.memories.retain(|row| row.id != id);
            }
        }
        Update::Permission { permission } => {
            if options.permission != permission {
                records.extend(revoke_scopes(&mut store, &admissions, id, None)?);
                options.permission = permission;
            }
        }
        Update::Folders {
            project_id,
            mode,
            directories,
        } => {
            let project = checked_project(&store, &project_id)?;
            let mut rule = FolderRule {
                mode,
                ..FolderRule::default()
            };
            if mode == FolderMode::Selected {
                if directories.len() > 64 {
                    return Err(sources::invalid("最多选择 64 个目录"));
                }
                let root = Root::open(Path::new(&project.root_path))?;
                for path in directories {
                    rule.directories
                        .insert(path.clone(), directory(&root, &path)?);
                }
            }
            if options.folders.get(&project_id) != Some(&rule) {
                records.extend(revoke_scopes(
                    &mut store,
                    &admissions,
                    id,
                    Some(&project_id),
                )?);
                options.folders.insert(project_id, rule);
            }
        }
        Update::Skills { choices } => {
            if choices.len() > 256
                || choices.iter().any(|(key, value)| {
                    key.len() > 512
                        || value.fingerprint.len() != 64
                        || !value.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
                })
            {
                return Err(sources::invalid("技能来源或版本无效"));
            }
            options.skills = choices;
        }
    }
    options.revision += 1;
    records.push(write(OPTIONS, id, &options)?);
    store.write_extensions(&CommitEffects {
        records,
        blobs: Vec::new(),
    })?;
    encode(options)
}

fn revoke_scopes(
    store: &mut Store,
    admissions: &BTreeMap<String, execution::PendingAdmission>,
    id: &str,
    project: Option<&str>,
) -> Result<Vec<RecordWrite>> {
    let applies = |scope: Option<&Checkout>| {
        scope.is_some_and(|scope| project.is_none_or(|id| id == scope.project_id))
    };
    let mut blocked = BTreeSet::new();
    for admission in admissions.values().filter(|turn| turn.assistant_id == id) {
        let conv = conversation(store, &admission.conversation_id)?;
        if applies(conv.checkout.as_ref()) {
            blocked.insert(conv.id);
        }
    }
    for job in store.records::<JobRecord>("job")? {
        if !job.terminal()
            && let Some(turn) = job.bot
            && turn.assistant_id == id
            && applies(turn.checkout.as_ref())
        {
            blocked.insert(turn.conversation_id);
        }
    }
    if !blocked.is_empty() {
        return Err(
            conflict("范围仍用于未结束的轮次，请在原会话等待结果或停止运行").context(
                "conversations",
                blocked.into_iter().collect::<Vec<_>>().join(","),
            ),
        );
    }
    let mut records = Vec::new();
    for mut conv in store.records::<Conversation>(CONVERSATION)? {
        if applies(conv.checkout.as_ref())
            && conv
                .grant
                .as_ref()
                .is_some_and(|grant| grant.assistant_id == id)
        {
            conv.grant = None;
            conv.version += 1;
            records.push(write(CONVERSATION, &conv.id, &conv)?);
        }
    }
    Ok(records)
}
