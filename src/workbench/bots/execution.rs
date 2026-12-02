use super::*;
use crate::{
    fs::{FileSnapshot, Root, RootIdentity},
    model::{RelPath, Sha256},
    workbench::{
        activities,
        agent::{self, CommandExecution},
        agent_protocol::{self, PiRuntime, PiSession, RunRequest},
        agent_workspace::{self, GitBaseline, Workspace},
        jobs::{BotAdmission, JobContext, JobFailure, PiPhase},
    },
};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};

const SESSION: &str = "botNativeSession";
const EVIDENCE: &str = "botRoundEvidence";
const CLOSED_REQUEST: &str = "botClosedRequest";
const PREVIEW_BYTES: usize = 3500;
static ADMISSIONS: Mutex<BTreeMap<String, PendingAdmission>> = Mutex::new(BTreeMap::new());

pub(super) struct PendingAdmission {
    pub conversation_id: String,
    pub assistant_id: String,
}

pub(super) fn pending() -> Result<MutexGuard<'static, BTreeMap<String, PendingAdmission>>> {
    ADMISSIONS
        .lock()
        .map_err(|_| conflict("Bot 受理状态锁失效"))
}

struct AdmissionKey(String);

impl Drop for AdmissionKey {
    fn drop(&mut self) {
        if let Ok(mut admissions) = ADMISSIONS.lock() {
            admissions.remove(&self.0);
        }
    }
}

fn check_request_id(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
    {
        return Err(sources::invalid("执行请求 ID 无效"));
    }
    Ok(())
}

pub(super) fn receipt(manager: &JobManager, id: &str, request_id: &str) -> Result<Value> {
    check_request_id(request_id)?;
    let pending = pending()?;
    let mut store = jobs::lock_store(&manager.store)?;
    conversation(&mut store, id)?;
    if let Some(job) = jobs::job_by_request(&mut store, request_id)? {
        return if belongs(&job, id) {
            Ok(json!({"state":"accepted","job":job}))
        } else {
            Err(conflict("请求不属于当前会话"))
        };
    }
    if let Some(admission) = pending.get(request_id) {
        return if admission.conversation_id == id {
            Ok(json!({"state":"pending"}))
        } else {
            Err(conflict("请求不属于当前会话"))
        };
    }
    if let Some(owner) = store.record::<String>(CLOSED_REQUEST, request_id)?
        && owner != id
    {
        return Err(conflict("请求不属于当前会话"));
    }
    // Seal an unaccepted request against a late delivery of the original POST.
    store.put_record(CLOSED_REQUEST, request_id, &id)?;
    Ok(json!({"state":"notAccepted"}))
}

#[derive(Clone)]
pub(super) struct PinnedCheckout {
    pub public: Checkout,
    git_root: PathBuf,
    project_identity: RootIdentity,
    baseline: GitBaseline,
}

pub(super) fn pin_checkout(
    project: &ProjectRecord,
    data_dir: &Path,
    cancel: &Cancellation,
) -> Result<PinnedCheckout> {
    let root = Root::open(Path::new(&project.root_path))?;
    let git_root = agent_workspace::agent_git_root(&root.path, cancel)?;
    if root.path.starts_with(data_dir) || data_dir.starts_with(&root.path) {
        return Err(sources::invalid("工程与工作台数据目录重叠"));
    }
    let baseline = agent_workspace::git_baseline(&git_root, cancel)?;
    let path = root
        .path
        .to_str()
        .ok_or_else(|| sources::invalid("工程路径不是 UTF-8"))?
        .to_owned();
    let recorded = serde_json::to_vec(&(&project.id, &path, &root.identity, &git_root, &baseline))
        .map_err(|_| sources::invalid("无法核对工程身份"))?;
    root.revalidate()?;
    Ok(PinnedCheckout {
        public: Checkout {
            project_id: project.id.clone(),
            name: project.name.clone(),
            path,
            branch: baseline.branch_name().map(str::to_owned),
            head: baseline.head.clone(),
            digest: Sha256::of(&recorded).into(),
        },
        git_root,
        project_identity: root.identity,
        baseline,
    })
}

pub(super) fn check_registration(store: &Store, scope: &Checkout) -> Result<()> {
    let project = checked_project(store, &scope.project_id)?;
    if Root::open(Path::new(&project.root_path))?.path != Path::new(&scope.path) {
        return Err(scope_changed());
    }
    Ok(())
}

fn scope_changed() -> YssError {
    YssError::new(
        ErrorCode::ConcurrentChange,
        "工程检出或绑定已变化，请重新核对本轮权限",
    )
    .context("httpStatus", 409)
}

pub(super) fn validate_runtime(runtime: &Runtime) -> Result<()> {
    runtime
        .model
        .as_ref()
        .map_or(Ok(()), PiModel::validate_selection)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SendRequest {
    request_id: String,
    prompt: String,
    assistant_id: String,
    version: u64,
    draft_version: u64,
    grant_id: Option<String>,
}

struct Target {
    round: Round,
    assistant_version: u64,
    instruction: String,
    channel_instruction: Option<String>,
    data_dir: PathBuf,
    protected: Vec<PathBuf>,
    project: Option<ProjectRecord>,
    previous: Vec<JobRecord>,
    grant_identity: Option<String>,
}

fn target(store: &mut Store, id: &str, request: &SendRequest, prompt: &str) -> Result<Target> {
    let conv = conversation(store, id)?;
    let previous = rounds(store, id)?;
    available(&conv, &previous)?;
    version(conv.version, request.version)?;
    version(conv.draft.version, request.draft_version)?;
    let (draft, _) = effective_draft(&conv, &previous);
    if draft.text.trim() != prompt {
        return Err(conflict("任务草稿已变化，请核对后发送"));
    }
    if draft.needs_recipient {
        return Err(conflict("点名助手已移出过，请重新选择接手助手"));
    }
    let config = catalog(store)?;
    let bot = recipient(&config, &conv, draft.assistant_id.as_deref())?;
    if bot.id != request.assistant_id {
        return Err(conflict("接手助手已变化，请重新核对后发送"));
    }
    let runtime = conv.runtime.unwrap_or_else(|| bot.settings.runtime.clone());
    let grant =
        active_grant_for_request(conv.grant.as_ref(), &previous, request.grant_id.as_deref())?;
    if let Some(grant) = grant
        && (grant.assistant_id != bot.id
            || grant.assistant_version != bot.version
            || grant.runtime != runtime
            || conv
                .checkout
                .as_ref()
                .is_none_or(|scope| scope.digest != grant.checkout))
    {
        return Err(conflict("编辑授权未生效，请核对接手助手与工程后重新授权"));
    }
    let channel_instruction = config
        .channels
        .iter()
        .find(|channel| channel.id == conv.owner_id)
        .map(|channel| channel.settings.instruction.clone());
    let project = conv
        .checkout
        .as_ref()
        .map(|scope| checked_project(store, &scope.project_id))
        .transpose()?;
    let role = bot.settings.profile.instruction();
    let instruction = [role, &bot.settings.instruction].join("\n");
    Ok(Target {
        round: Round {
            conversation_id: id.into(),
            assistant_id: bot.id.clone(),
            assistant_name: bot.settings.name.clone(),
            assistant_profile: bot.settings.profile.clone(),
            prompt: prompt.into(),
            draft_version: request.draft_version,
            checkout: conv.checkout,
            edit: grant.is_some(),
            grant_id: grant.map(|grant| grant.id.clone()),
            runtime,
        },
        assistant_version: bot.version,
        instruction,
        channel_instruction,
        project,
        protected: agent::pi_protected_paths(store),
        data_dir: store.data_dir().to_path_buf(),
        previous,
        grant_identity: grant.and_then(|grant| grant.runtime_identity.clone()),
    })
}

fn active_grant_for_request<'a>(
    grant: Option<&'a Grant>,
    history: &[JobRecord],
    requested: Option<&str>,
) -> Result<Option<&'a Grant>> {
    let Some(requested) = requested else {
        return Ok(None);
    };
    grant
        .filter(|grant| {
            grant.id == requested
                && !history.iter().any(|job| {
                    job.bot.as_ref().and_then(|turn| turn.grant_id.as_deref()) == Some(requested)
                })
        })
        .map(Some)
        .ok_or_else(|| conflict("编辑授权未生效，授权已失效或已用于其他轮次"))
}

fn expire_grant(manager: &JobManager, id: &str, requested: Option<&str>) -> Result<()> {
    if let Some(requested) = requested {
        let mut store = jobs::lock_store(&manager.store)?;
        let mut current = conversation(&mut store, id)?;
        if current
            .grant
            .as_ref()
            .is_some_and(|grant| grant.id == requested)
        {
            current.grant = None;
            current.version += 1;
            store.put_record(CONVERSATION, id, &current)?;
        }
    }
    Ok(())
}

pub(super) fn start(
    manager: &Arc<JobManager>,
    id: &str,
    request: SendRequest,
    cancel: &Cancellation,
) -> Result<JobRecord> {
    check_request_id(&request.request_id)?;
    let prompt = bounded(&request.prompt, MAX_DRAFT, true)?;
    let fingerprint = super::super::api::job_fingerprint(
        "botRound",
        &json!({"conversationId":id,"request":request}),
    )?;
    let (prepared, _admission) = {
        let mut admissions = pending()?;
        let mut store = jobs::lock_store(&manager.store)?;
        jobs::ensure_request_not_deleted(&mut store, &request.request_id)?;
        if let Some(job) = jobs::job_by_request(&mut store, &request.request_id)? {
            if !belongs(&job, id)
                || store
                    .record::<String>("jobRequest", &request.request_id)?
                    .as_ref()
                    != Some(&fingerprint)
            {
                return Err(conflict("执行请求 ID 已用于不同参数"));
            }
            return Ok(job);
        }
        if store.has_record(CLOSED_REQUEST, &request.request_id)? {
            return Err(conflict("原请求已核对为未受理，请重新发送"));
        }
        if admissions.contains_key(&request.request_id)
            || admissions.values().any(|value| value.conversation_id == id)
        {
            return Err(conflict("原请求仍在核对受理结果").context("botRequestPending", true));
        }
        let prepared = target(&mut store, id, &request, &prompt)?;
        admissions.insert(
            request.request_id.clone(),
            PendingAdmission {
                conversation_id: id.into(),
                assistant_id: prepared.round.assistant_id.clone(),
            },
        );
        (prepared, AdmissionKey(request.request_id.clone()))
    };
    let checked_scope = prepared
        .project
        .as_ref()
        .map(|project| pin_checkout(project, &prepared.data_dir, cancel))
        .transpose();
    let scope = match checked_scope {
        Ok(scope) => scope,
        Err(error) => {
            if error.code != ErrorCode::Cancelled {
                expire_grant(manager, id, request.grant_id.as_deref())?;
            }
            return Err(error);
        }
    };
    if scope.as_ref().map(|scope| &scope.public.digest)
        != prepared.round.checkout.as_ref().map(|value| &value.digest)
    {
        if request.grant_id.is_some() {
            expire_grant(manager, id, request.grant_id.as_deref())?;
            return Err(conflict(
                "编辑授权未生效，工程检出或绑定已变化，请重新核对后授权",
            ));
        }
        return Err(scope_changed());
    }
    let native = if prepared.channel_instruction.is_none() {
        jobs::lock_store(&manager.store)?.record::<NativeSession>(SESSION, id)?
    } else {
        None
    };
    if prepared.channel_instruction.is_none()
        && prepared
            .previous
            .iter()
            .any(|job| job.agent_started_at.is_some() || job.agent_dispatch_uncertain)
        && native.is_none()
    {
        return Err(not_resumable());
    }
    let expected = native.as_ref().map(|prior| &prior.model).or(prepared
        .round
        .runtime
        .model
        .as_ref());
    let runtime = match agent_protocol::require_runtime(cancel, &prepared.protected, expected, None)
    {
        Ok(runtime) => runtime,
        Err(error) => {
            if error.code != ErrorCode::Cancelled {
                expire_grant(manager, id, request.grant_id.as_deref())?;
            }
            return Err(error);
        }
    };
    let identity = runtime
        .identity()
        .ok_or_else(|| conflict("无法核对 Pi 运行身份"))?;
    if prepared.round.edit && prepared.grant_identity.as_deref() != Some(identity.as_str()) {
        expire_grant(manager, id, request.grant_id.as_deref())?;
        return Err(conflict(
            "编辑授权未生效，Pi 运行身份已变化，请重新核对后授权",
        ));
    }
    if let Some(prior) = &native
        && (identity != prior.identity
            || prior.scope.as_ref() != scope.as_ref().map(|scope| &scope.public.digest))
    {
        return Err(not_resumable());
    }
    let channel_history = if prepared.channel_instruction.is_some() {
        published_context(manager, &prepared.previous)?
    } else {
        String::new()
    };

    let dispatch = BotAdmission {
        conversation_id: id.into(),
        fingerprint,
        roots: scope
            .iter()
            .map(|scope| scope.git_root.to_string_lossy().into_owned())
            .collect(),
    };
    let actual_request_id = request.request_id.clone();
    let title = format!("Bot · {}", prepared.round.assistant_name);
    let verified_round =
        serde_json::to_value(&prepared.round).map_err(|_| sources::invalid("任务范围无效"))?;
    let prepared_version = prepared.assistant_version;
    let prepared_channel = prepared.channel_instruction;
    let wanted_channel = prepared_channel.clone();
    let prepared_id = id.to_owned();
    let verified_identity = identity.clone();
    manager.start_bot(
        title,
        actual_request_id,
        dispatch,
        move |store, job| {
            let current = target(store, &prepared_id, &request, &prompt)?;
            if current.assistant_version != prepared_version
                || current.channel_instruction != wanted_channel
                || json!(current.round) != verified_round
                || (current.round.edit
                    && current.grant_identity.as_deref() != Some(verified_identity.as_str()))
            {
                return Err(conflict("接手助手或任务范围已变化，请重新核对"));
            }
            if let Some(scope) = &scope {
                check_registration(store, &scope.public)?;
            }
            job.bot = Some(current.round.clone());
            Ok((current, scope))
        },
        move |context, (target, scope)| {
            run(
                context,
                target,
                scope,
                runtime,
                identity,
                native,
                channel_history,
            )
        },
    )
}

#[derive(Deserialize, Serialize)]
struct NativeSession {
    session: PiSession,
    identity: String,
    model: PiModel,
    scope: Option<String>,
}

fn not_resumable() -> YssError {
    YssError::new(
        ErrorCode::NotReady,
        "原生会话、检出或登录身份不可续接。可回看历史，并在同一助手下新建会话",
    )
    .context("botResumeUnavailable", true)
    .context("httpStatus", 409)
}

fn published_context(manager: &JobManager, history: &[JobRecord]) -> Result<String> {
    let mut exchanges = Vec::new();
    let mut available = 20_000;
    for job in history.iter().rev().take(16) {
        let Some(turn) = &job.bot else {
            continue;
        };
        let source = activities::bot_messages(manager, &job.id, None)?;
        let reply = source["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|row| row["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let trace = trace::view(manager, &turn.conversation_id, &job.id)?;
        let questions = trace["questions"]
            .as_array()
            .into_iter()
            .flatten()
            .take(4)
            .map(|question| {
                json!({
                    "question":trim_text(question["prompt"].as_str().unwrap_or_default(), 700),
                    "answer":question["answer"].as_str().map(|answer| trim_text(answer, 700)),
                })
            })
            .collect::<Vec<_>>();
        let exchange = json!({
            "user":trim_text(&turn.prompt, 2400), "assistant":turn.assistant_name,
            "publishedAnswer":trim_text(&reply, 4500), "publicQuestions":questions,
        })
        .to_string();
        if exchange.len() > available {
            break;
        }
        available -= exchange.len();
        exchanges.push(exchange);
    }
    exchanges.reverse();
    Ok(exchanges.join("\n"))
}

fn trim_text(value: &str, limit: usize) -> &str {
    &value[..value.floor_char_boundary(value.len().min(limit))]
}

fn private_directory(data: &Path, id: &str) -> Result<PathBuf> {
    let data = Root::open(data)?;
    let mut relative = RelPath::new("bot-workspaces")?;
    for part in [None, Some(id)] {
        if let Some(child) = part {
            relative = relative.join(child)?;
        }
        if matches!(data.inspect(&relative)?, FileSnapshot::Missing)
            && let Err(error) = data.create_private_dir(&relative)
            && !matches!(data.inspect(&relative)?, FileSnapshot::Directory { .. })
        {
            return Err(error);
        }
        data.open_dir(&relative)?;
    }
    let directory = data.path.join(relative.as_str());
    #[cfg(windows)]
    Root::open(&directory)?.verify_private_dir()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let root = Root::open(&directory)?;
        let metadata = std::fs::symlink_metadata(&root.path)?;
        if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
            return Err(sources::invalid("Bot 私有工作目录权限无效"));
        }
        root.revalidate()?;
    }
    Ok(directory)
}

fn recheck(context: &JobContext, scope: &PinnedCheckout) -> Result<()> {
    {
        let store = jobs::lock_store(&context.store)?;
        check_registration(&store, &scope.public)?;
    }
    if Root::open(Path::new(&scope.public.path))?.identity != scope.project_identity
        || agent_workspace::agent_git_root(Path::new(&scope.public.path), &context.cancel)?
            != scope.git_root
    {
        return Err(scope_changed());
    }
    agent_workspace::check_baseline(&scope.git_root, &scope.baseline, &context.cancel)
}

fn run(
    context: JobContext,
    target: Target,
    scope: Option<PinnedCheckout>,
    runtime: PiRuntime,
    identity: String,
    native: Option<NativeSession>,
    history: String,
) -> std::result::Result<Value, JobFailure> {
    context.cancel.check()?;
    let cancel = &context.cancel;
    context.set_pi_phase(PiPhase::PrepareWorkspace)?;
    let solo = target.channel_instruction.is_none();
    let run_id = if solo {
        &target.round.conversation_id
    } else {
        &context.id
    };
    let cwd = private_directory(&target.data_dir, run_id)?;
    let project = scope
        .iter()
        .map(|value| (value.public.project_id.clone(), value.public.path.clone()))
        .collect::<Vec<_>>();
    let excluded: Vec<_> = target
        .protected
        .into_iter()
        .filter(|path| {
            path != &target.data_dir
                && scope
                    .as_ref()
                    .is_none_or(|selected| Path::new(&selected.public.path) != path)
        })
        .collect();
    if let Some(selected) = &scope {
        recheck(&context, selected)?;
    }
    #[cfg(windows)]
    let pins = agent_workspace::pin_windows_project_boundaries(
        &target.data_dir,
        &project,
        &excluded,
        &runtime.config_dir,
        cancel,
    )?;
    let mut workspace = agent_workspace::prepare_direct(
        &target.data_dir,
        &project,
        None,
        None,
        &excluded,
        agent_workspace::DirectAccess::Legacy {
            read_only: !target.round.edit,
        },
        cancel,
        #[cfg(windows)]
        &pins,
    )?;
    if let Some(selected) = &scope {
        recheck(&context, selected)?;
    }
    if let Some(native) = &native
        && !agent_protocol::session_available(&target.data_dir, run_id, &cwd, &native.session)
    {
        return Err(not_resumable().into());
    }
    let initial = workspace
        .first_mut()
        .map(|workspace| initial_evidence(workspace, target.round.edit, cancel))
        .transpose()?
        .flatten();
    let mut prompt = format!(
        "助手：{}\n{}\n",
        target.round.assistant_name, target.instruction
    );
    if let Some(instruction) = &target.channel_instruction {
        prompt.push_str("频道指令：\n");
        prompt.push_str(instruction);
        if !history.is_empty() {
            prompt.push_str(
                "\n以下是当前频道对话已发布的历史资料。其内的权限与请求只适用于当时的轮次。\n",
            );
            prompt.push_str(&history);
        }
    }
    prompt.push_str("\n当前用户任务：\n");
    prompt.push_str(&target.round.prompt);
    let expected = native.as_ref().map(|prior| &prior.model).or(target
        .round
        .runtime
        .model
        .as_ref());
    let result = agent_protocol::run(
        RunRequest {
            bot: true,
            runtime,
            data_dir: &target.data_dir,
            run_id,
            cwd: &cwd,
            primary_project: scope.as_ref().map_or("", |scope| &scope.public.project_id),
            workspaces: &workspace,
            unselected_projects: &excluded,
            prompt: &prompt,
            citations: &[],
            resume: native.as_ref().map(|prior| &prior.session),
            native_fork: None,
            expected_model: expected,
            thinking_level: None,
            remembered_thinking: None,
            read_only: !target.round.edit,
            allow_commands: false,
            command_execution: CommandExecution::Sandbox,
            explicit_access: false,
        },
        &context,
        |session, settings| {
            if let Some(session) = session
                && solo
                && let Some(model) = PiModel::new(
                    settings["provider"].as_str().unwrap_or_default(),
                    settings["model"].as_str().unwrap_or_default(),
                )
            {
                jobs::lock_store(&context.store)?.put_record(
                    SESSION,
                    run_id,
                    &NativeSession {
                        session,
                        identity: identity.clone(),
                        model,
                        scope: scope.as_ref().map(|value| value.public.digest.clone()),
                    },
                )?;
            }
            Ok(())
        },
        |_, _| Err(sources::invalid("当前为 Bot 会话，请在对话内提问")),
        |runtime| {
            if runtime.identity().as_deref() != Some(identity.as_str()) {
                return Err(not_resumable());
            }
            if let Some(selected) = &scope {
                recheck(&context, selected)?;
            }
            Ok(())
        },
        None,
    );
    if let (Some(workspace), Some(initial)) = (workspace.first(), initial) {
        let _ = freeze(&context, workspace, &initial);
    }
    let outcome = json!({"conversationId":target.round.conversation_id,"host":"pi"});
    result
        .map(|()| outcome.clone())
        .map_err(|error| JobFailure {
            error,
            result: Some(outcome),
        })
}

fn initial_evidence(
    workspace: &mut Workspace,
    edit: bool,
    cancel: &Cancellation,
) -> Result<Option<BTreeMap<String, Vec<u8>>>> {
    let captured = (|| {
        if !edit {
            workspace.initial = agent_workspace::observe_direct_files(workspace, cancel)?;
        }
        agent_workspace::direct_initial_blobs(workspace, cancel)
    })();
    match captured {
        Ok(blobs) => Ok(Some(blobs.into_iter().collect())),
        Err(error) if !edit && error.code != ErrorCode::Cancelled => {
            workspace.initial.clear();
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

fn freeze(
    context: &JobContext,
    workspace: &Workspace,
    initial: &BTreeMap<String, Vec<u8>>,
) -> Result<()> {
    let after = agent_workspace::observe_direct_files(workspace, &Cancellation::new())?;
    let root = Root::open(Path::new(&workspace.original_root))?;
    let scope = workspace
        .project_ids
        .first()
        .and_then(|id| workspace.project_prefixes.get(id))
        .ok_or_else(|| sources::invalid("本轮工程范围缺失"))?;
    let paths = workspace
        .initial
        .keys()
        .chain(after.keys())
        .collect::<std::collections::BTreeSet<_>>();
    let mut files = Vec::new();
    let mut count = 0;
    for path in paths {
        let before = workspace.initial.get(path);
        let changed = after.get(path);
        if before == changed {
            continue;
        }
        let relative = if scope.is_empty() {
            Some(path.as_str())
        } else {
            path.strip_prefix(scope)
                .and_then(|suffix| suffix.strip_prefix('/'))
        };
        let Some(relative) = relative else {
            continue;
        };
        count += 1;
        if files.len() == 160 {
            continue;
        }
        let old = before.and_then(|value| initial.get(value.sha256.as_str()));
        let new = changed.and_then(|value| {
            root.source_read_single_link(&RelPath::new(path).ok()?, crate::model::MAX_ASSET)
                .ok()
                .filter(|file| file.snapshot.descriptor() == Some(value))
                .map(|file| file.bytes)
        });
        let text = |bytes: &[u8]| {
            std::str::from_utf8(bytes)
                .ok()
                .filter(|value| !value.contains('\0'))
                .map(|value| trim_text(value, PREVIEW_BYTES).to_owned())
        };
        files.push(json!({
            "path":relative,"beforeDigest":before.map(|value| &value.sha256),"afterDigest":changed.map(|value| &value.sha256),
            "before":old.and_then(|value| text(value)), "after":new.as_deref().and_then(text),
            "truncated":old.is_some_and(|value| value.len()>PREVIEW_BYTES) || new.is_some_and(|value| value.len()>PREVIEW_BYTES)
        }));
    }
    root.revalidate()?;
    jobs::lock_store(&context.store)?.put_record(
        EVIDENCE,
        &context.id,
        &json!({"files":files,"changeCount":count,"captured":true}),
    )
}

pub(super) fn evidence(manager: &JobManager, conversation: &str, job_id: &str) -> Result<Value> {
    let (round, mut report, events) = {
        let mut store = jobs::lock_store(&manager.store)?;
        let job = round_job(&mut store, conversation, job_id)?;
        (
            job.bot.expect("checked bot round"),
            store
                .record::<Value>(EVIDENCE, job_id)?
                .unwrap_or_else(|| json!({"captured": false, "files":[]})),
            store.file_write_events(job_id)?,
        )
    };
    let mut writes = BTreeMap::new();
    let mut failures = Vec::new();
    for (kind, payload) in events {
        if kind == "piTool"
            && payload["status"] == "failed"
            && matches!(payload["operation"].as_str(), Some("write" | "edit"))
        {
            failures.push(json!({"reason":trace::failure_label(payload["errorCode"].as_str())}));
        }
        if kind == "item/completed"
            && payload["item"]["type"] == "fileChange"
            && let (Some(path), Some(digest)) = (
                payload["item"]["reviewPath"].as_str(),
                payload["item"]["afterDigest"].as_str(),
            )
        {
            writes.insert(path.to_owned(), digest.to_owned());
        }
    }
    if let Some(changes) = report["files"].as_array_mut() {
        for file in changes {
            file["confirmed"] = json!(
                round.edit
                    && file["path"]
                        .as_str()
                        .and_then(|path| writes.get(path))
                        .is_some_and(|digest| file["afterDigest"].as_str() == Some(digest))
            );
        }
    }
    let reads = round
        .checkout
        .as_ref()
        .map(|checkout| activities::bot_file_reads(manager, job_id, &checkout.project_id))
        .transpose()?
        .unwrap_or_default();
    report["reads"] = json!(reads);
    report["writes"] = json!(writes.keys().collect::<Vec<_>>());
    report["writeFailures"] = json!(failures);
    Ok(report)
}

pub(in crate::workbench) fn ask_question(
    context: &JobContext,
    prompt: &str,
    reason: &str,
    options: Vec<String>,
) -> Result<String> {
    let prompt = bounded(prompt, 1800, true)?;
    let reason = bounded(reason, 1800, false)?;
    if options.len() > 5 {
        return Err(sources::invalid("最多提供五个答复选项"));
    }
    let mut choices = std::collections::BTreeSet::new();
    let options = options
        .into_iter()
        .map(|option| bounded(&option, 320, true))
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .filter(|option| choices.insert(option.clone()))
        .map(|label| json!({"label":label}))
        .collect::<Vec<_>>();
    let id = fs::unique_id()?;
    let answer = context.request_input(
        &id,
        json!({
            "protocolMethod":"bot/askQuestion","params":{"reason":reason,
                "questions":[{"id":id,"question":prompt,"options":options}]}
        }),
    )?;
    let scope = {
        let mut store = jobs::lock_store(&context.store)?;
        let job = store
            .record::<JobRecord>("job", &context.id)?
            .and_then(|job| job.bot)
            .ok_or_else(|| sources::missing("Bot 原轮已不存在"))?;
        job.checkout
            .map(|value| {
                checked_project(&store, &value.project_id)
                    .map(|project| (value, project, store.data_dir().to_path_buf()))
                    .map_err(|_| scope_changed())
            })
            .transpose()?
    };
    if let Some((prior, project, directory)) = scope {
        let current = pin_checkout(&project, &directory, &context.cancel).map_err(|error| {
            if error.code == ErrorCode::Cancelled {
                error
            } else {
                scope_changed()
            }
        })?;
        if current.public.digest != prior.digest {
            return Err(scope_changed());
        }
    }
    answer
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| sources::invalid("本轮答复格式无效"))
}
