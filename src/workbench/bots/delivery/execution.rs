use super::*;
use crate::workbench::{
    activities,
    agent::{self, AgentRuntime, ProjectMode},
    dsh,
    jobs::{BotAdmission, JobContext, JobFailure},
};
use std::path::PathBuf;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    round: Round,
    assistant_version: u64,
    scope: settings::Scope,
    runtime_identity: String,
    actual_model: Option<PiModel>,
    revision: u64,
    paths: Vec<String>,
    project: Checkout,
    baseline: String,
    candidate_path: Option<PathBuf>,
    candidate_digest: Option<String>,
    frozen_id: Option<String>,
    materials: BTreeMap<String, Sha256>,
    prompt: String,
}

fn target(task: &Task, role: Role) -> Result<&Assignment> {
    match role {
        Role::Implement => Ok(&task.current().implement),
        Role::Review => task
            .current()
            .review
            .as_ref()
            .ok_or_else(|| conflict("请先在当前修订指定只读核对 Bot")),
    }
}

fn effective_scope(
    store: &mut Store,
    assignment: &Assignment,
    bot: &Assistant,
    paths: &[String],
    edit: bool,
) -> Result<(settings::Options, settings::Scope)> {
    let options = settings::options(store, &bot.id)?;
    let folders = settings::scope(
        &options,
        &assignment.checkout.project_id,
        Path::new(&assignment.checkout.path),
    );
    if edit {
        settings::edit_allowed(&options, &folders)?;
    }
    if !paths.is_empty()
        && (!folders.permits_files()
            || folders.mode == settings::FolderMode::Selected
                && paths.iter().any(|path| {
                    !folders
                        .directories
                        .keys()
                        .any(|allowed| agent_workspace::path_in_folder(path, allowed))
                }))
    {
        return Err(conflict("当前 Bot 的工程访问范围无法覆盖本轮所选路径"));
    }
    Ok((options, folders))
}

fn bot_runtime(
    store: &mut Store,
    task: &Task,
    request: &RoundInput,
    cancel: &Cancellation,
) -> Result<runtime::Prepared> {
    let bot = assistant(store, &target(task, request.role)?.assistant_id)?;
    if bot.settings.runtime.host != AgentHost::Dsh {
        return Err(conflict(
            "此 Bot 未配置已验证的 DSH ACP 接入，请核对 Bot 的运行提供方",
        ));
    }
    let prepared = bot.settings.runtime.prepare(
        store.data_dir(),
        &agent::pi_protected_paths(store),
        None,
        cancel,
    )?;
    let AgentRuntime::Dsh(runtime) = &prepared.backend else {
        return Err(conflict("工程任务要求 DSH ACP"));
    };
    runtime.require_delivery_profile()?;
    Ok(prepared)
}

fn plan(
    store: &mut Store,
    task: &Task,
    id: &str,
    request_id: &str,
    input: &RoundInput,
    runtime: &RuntimeParameters,
    cancel: &Cancellation,
) -> Result<Plan> {
    let source_text = verify_source(store, task, cancel)?;
    let scope = task.current();
    let assignment = target(task, input.role)?;
    let checkout = assignment.recheck(store, cancel)?;
    scope.implement.recheck(store, cancel)?;
    if let Some(review) = &scope.review {
        review.recheck(store, cancel)?;
    }
    let bot = assistant(store, &assignment.assistant_id)?;
    if bot.settings.runtime.host != AgentHost::Dsh {
        return Err(conflict("Bot 的 DSH ACP 接入已变化"));
    }
    if input.edit && input.role == Role::Review {
        return Err(conflict("核对轮只允许读取所选资料"));
    }
    if input.materials.len() > 16 {
        return Err(sources::invalid("本轮最多选入 16 个工程文件"));
    }
    let candidate = if input.role == Role::Implement {
        task.candidate(store)?
    } else {
        None
    };
    if input.edit && candidate.is_none() {
        return Err(conflict("请先创建候选工作区，再预览编辑授权"));
    }
    let candidate_digest = candidate
        .as_ref()
        .map(|candidate| candidate.inventory_digest(cancel))
        .transpose()?;
    let mut permitted = if candidate.is_some() {
        assignment.paths.clone()
    } else {
        vec![]
    };
    permitted.extend(input.materials.iter().cloned());
    let (options, folders) = effective_scope(store, assignment, &bot, &permitted, input.edit)?;
    let project = checked_project(store, &assignment.checkout.project_id)?;
    let skills = settings::usable_skills(
        &options,
        &bot.settings.profile,
        Some(&project),
        &folders,
        cancel,
    )?;
    let role = bot.settings.profile.instruction();
    let note = bounded(&input.note, 8 * 1024, false)?;
    let mut prompt = format!(
        "YSS Bot 工程任务 {}，修订 {}，轮次 {}\n角色：{}\n{}\n{}\n目标：{}\n预期交付：{}\n登记工程：{}\n提交：{}\n",
        task.id,
        scope.revision,
        id,
        bot.settings.name,
        role,
        bot.settings.instruction,
        scope.draft.goal,
        scope.draft.deliverable,
        assignment.checkout.name,
        assignment.base,
    );
    for skill in &skills {
        prompt.push_str(&format!(
            "\n已采用技能「{}」：\n{}\n",
            skill.name, skill.content
        ));
    }
    prompt.push_str("\n本轮选定的验收条款：\n");
    for item in &scope.items {
        prompt.push_str(&item.text);
        prompt.push('\n');
    }
    if input.include_spec {
        prompt.push_str("\n选入的原 Spec 正文：\n");
        prompt.push_str(&source_text);
    }
    if !note.is_empty() {
        prompt.push_str("\n本轮指令：\n");
        prompt.push_str(&note);
    }
    let frozen_id = if input.role == Role::Review {
        let frozen = task
            .frozen(store)?
            .ok_or_else(|| conflict("请先冻结当前实现候选"))?;
        let frozen = task.live_frozen(store, &frozen.version.id, cancel)?;
        prompt.push_str("\n本次一层交接。以选入材料独立只读核对，按验收项报告依据、未验证项和阻塞意见。\n核对问题：\n");
        prompt.push_str(scope.draft.review_question.as_deref().unwrap_or_default());
        prompt.push_str(&format!(
            "\n冻结版本 {}，摘要 {}，实现基线 {}。\n完整差异（路径、修改前及修改后的文本）：\n",
            frozen.version.id, frozen.version.digest, frozen.baseline
        ));
        prompt.push_str(
            &serde_json::to_string(&frozen.changes).map_err(|_| conflict("冻结差异无法编码"))?,
        );
        Some(frozen.version.id)
    } else if !input.edit {
        task.frozen(store)?
            .map(|frozen| {
                task.live_frozen(store, &frozen.version.id, cancel)
                    .map(|frozen| frozen.version.id)
            })
            .transpose()?
    } else {
        None
    };
    let directory = candidate
        .as_ref()
        .map_or(Path::new(&assignment.checkout.path), |candidate| {
            &candidate.project_path
        });
    let root = Root::open(directory)?;
    let mut materials = BTreeMap::new();
    for value in input.materials.iter().collect::<BTreeSet<_>>() {
        if !assignment.permits(value) {
            return Err(conflict("选入文件超出该子任务所允许的路径").at(value));
        }
        let path = worktree::allowed_path(value)?;
        let text = worktree::text(&root, &path, 40 * 1024)?;
        materials.insert(path.as_str().to_owned(), Sha256::of(text.as_bytes()));
        prompt.push_str(&format!("\n选入的工程文件 {}（正文）：\n{}\n", path, text));
    }
    if candidate.is_some() {
        prompt.push_str(&format!("\n候选文件权限：{}。相对路径范围为 {}。通过 yss MCP 工具读取，编辑前先读取目标文件。\n", if input.edit { "本轮可编辑" } else { "本轮只读" }, assignment.paths.join("、")));
    } else {
        prompt.push_str("\n只读。使用选入的资料核对，工程文件和宿主命令工具不可用。\n");
    }
    prompt.push_str(
        "实际执行的验证附凭证。无法执行或确认的验收项请明确指出。报告归此任务、子任务和轮次。\n",
    );
    if prompt.len() > 512 * 1024 {
        return Err(conflict("所选投递材料过大，请缩小本轮资料范围"));
    }
    if let Some(candidate) = &candidate {
        candidate.check(cancel)?;
    }
    checkout_check(&checkout, cancel)?;
    Ok(Plan {
        round: Round {
            conversation_id: id.into(),
            assistant_id: bot.id.clone(),
            assistant_name: bot.settings.name,
            assistant_profile: bot.settings.profile,
            prompt: note,
            draft_version: scope.revision,
            checkout: Some(assignment.checkout.clone()),
            edit: input.edit,
            grant_id: input.edit.then(|| request_id.into()),
            runtime: bot.settings.runtime,
            effective_settings: Some(EffectiveSettings {
                profile_instruction: role.into(),
                assistant_instruction: bot.settings.instruction,
                channel_instruction: None,
                memory_count: 0,
                scope: folders.clone(),
                skills: skills.iter().map(|skill| skill.name.clone()).collect(),
                channel_purpose: String::new(),
                member_duty: String::new(),
            }),
            reference: None,
            expected_delivery: scope.items.iter().map(|item| item.id.clone()).collect(),
        },
        assistant_version: bot.version,
        scope: folders,
        runtime_identity: runtime.identity.clone(),
        actual_model: runtime.model.clone(),
        revision: scope.revision,
        paths: permitted,
        project: assignment.checkout.clone(),
        baseline: assignment.base.clone(),
        candidate_path: candidate
            .as_ref()
            .map(|candidate| candidate.project_path.clone()),
        candidate_digest,
        frozen_id,
        materials,
        prompt,
    })
}

fn checkout_check(checkout: &bot_execution::PinnedCheckout, cancel: &Cancellation) -> Result<()> {
    if Root::open(Path::new(&checkout.public.path))?.identity != checkout.project_identity {
        return Err(conflict("登记工程在核对期间发生变化"));
    }
    agent_workspace::check_baseline(&checkout.git_root, &checkout.baseline, cancel)
}

fn fingerprint(task: &Task, attempt: &Attempt) -> Result<String> {
    digest(&(
        &task.id,
        &attempt.id,
        &attempt.request_id,
        &attempt.preview_digest,
    ))
}

fn check_unreserved(store: &mut Store, request: &str) -> Result<()> {
    jobs::ensure_request_not_deleted(store, request)?;
    if store.job_by_request(request)?.is_some()
        || store.has_record("jobRequest", request)?
        || store.has_record("mutationReceipt", request)?
        || store.has_record(bot_execution::CLOSED_REQUEST, request)?
    {
        return Err(conflict("请求标识已使用，请关闭原授权并重新预览"));
    }
    Ok(())
}

fn reserve_existing(store: &mut Store, task: &Task, attempt: &Attempt) -> Result<String> {
    let request = &attempt.request_id;
    let fingerprint = fingerprint(task, attempt)?;
    match store.record::<String>(jobs::DELIVERY_REQUEST, request)? {
        Some(reserved) if reserved == fingerprint => {}
        Some(_) => return Err(conflict("请求标识已用于其他轮次，请关闭原授权并重新预览")),
        None => {
            check_unreserved(store, request)?;
            store.put_record(jobs::DELIVERY_REQUEST, request, &fingerprint)?;
        }
    }
    Ok(fingerprint)
}

fn preview_response(attempt: &Attempt, plan: Plan) -> Value {
    json!({"id":attempt.id,"requestId":attempt.request_id,"previewDigest":attempt.preview_digest,"plan":plan})
}

pub(super) fn prepare(
    store: &mut Store,
    task: &mut Task,
    request_id: String,
    input: RoundInput,
    cancel: &Cancellation,
) -> Result<Value> {
    bot_execution::check_request_id(&request_id)?;
    if let Some(attempt) = task
        .attempts
        .iter()
        .find(|attempt| attempt.request_id == request_id)
    {
        if digest(&attempt.input)? != digest(&input)? {
            return Err(conflict("原请求已用于不同范围"));
        }
        return recover_preview(store, task, attempt, cancel);
    }
    check_unreserved(store, &request_id)?;
    if store.has_record(jobs::DELIVERY_REQUEST, &request_id)? {
        return Err(conflict("请求标识已使用，请重新预览"));
    }
    if task.attempts.len() >= MAX_ROUNDS {
        return Err(conflict("此工程任务已达到首版轮次数上限"));
    }
    task.idle(store)?;
    let id = fs::unique_id()?;
    let runtime = bot_runtime(store, task, &input, cancel)?;
    let plan = plan(
        store,
        task,
        &id,
        &request_id,
        &input,
        &RuntimeParameters::from(&runtime),
        cancel,
    )?;
    let preview_digest = digest(&plan)?;
    let attempt = Attempt {
        id,
        request_id,
        revision: task.current().revision,
        input,
        preview_digest,
        runtime_identity: plan.runtime_identity.clone(),
        frozen_id: plan.frozen_id.clone(),
        materials: plan.materials.clone(),
        assistant: Some(plan.round.assistant_name.clone()),
        created_at: sources::now(),
        withdrawn: false,
        stop_requested: false,
        settled_locally_at: None,
    };
    let response = preview_response(&attempt, plan);
    let request_id = attempt.request_id.clone();
    let fingerprint = fingerprint(task, &attempt)?;
    task.attempts.push(attempt);
    task.version += 1;
    store.write_extensions(&CommitEffects {
        records: vec![
            RecordWrite {
                kind: TASK.into(),
                id: task.id.clone(),
                payload: Some(encode(task)?.to_string()),
            },
            RecordWrite {
                kind: jobs::DELIVERY_REQUEST.into(),
                id: request_id,
                payload: Some(json!(fingerprint).to_string()),
            },
        ],
        ..Default::default()
    })?;
    Ok(response)
}

pub(super) fn recheck_review(
    store: &mut Store,
    assignment: &Assignment,
    attempt: &Attempt,
    cancel: &Cancellation,
) -> Result<()> {
    assignment.recheck(store, cancel)?;
    let bot = assistant(store, &assignment.assistant_id)?;
    let paths = attempt.materials.keys().cloned().collect::<Vec<_>>();
    effective_scope(store, assignment, &bot, &paths, false)?;
    check_materials(Path::new(&assignment.checkout.path), attempt)
}

fn check_materials(directory: &Path, attempt: &Attempt) -> Result<()> {
    if attempt.materials.is_empty() {
        return Ok(());
    }
    let root = Root::open(directory)?;
    for (path, expected) in &attempt.materials {
        let relative = worktree::allowed_path(path)?;
        if Sha256::of(worktree::text(&root, &relative, 40 * 1024)?.as_bytes()) != *expected {
            return Err(conflict("本轮所选工程资料已变化，请重新核对").at(path));
        }
    }
    root.revalidate()
}

fn matched_plan(
    store: &mut Store,
    task: &Task,
    attempt: &Attempt,
    runtime: &RuntimeParameters,
    cancel: &Cancellation,
) -> Result<Plan> {
    check_open(task, attempt)?;
    if runtime.identity != attempt.runtime_identity {
        return Err(conflict("原派发授权已关闭或执行接入已变化，请重新预览"));
    }
    let plan = plan(
        store,
        task,
        &attempt.id,
        &attempt.request_id,
        &attempt.input,
        runtime,
        cancel,
    )?;
    if digest(&plan)? != attempt.preview_digest {
        return Err(conflict("任务资料、候选或 Bot 生效配置已变化，请重新预览"));
    }
    Ok(plan)
}

fn check_open(task: &Task, attempt: &Attempt) -> Result<()> {
    if attempt.withdrawn
        || task.cancel_requested
        || attempt.stop_requested
        || attempt.revision != task.current().revision
    {
        return Err(conflict("原派发授权已关闭，请重新预览"));
    }
    Ok(())
}

pub(super) fn preview(
    manager: &JobManager,
    id: &str,
    request: &str,
    cancel: &Cancellation,
) -> Result<Value> {
    let mut store = jobs::lock_store(&manager.store)?;
    let task = load(&mut store, id)?;
    let attempt = task.attempt(request)?;
    recover_preview(&mut store, &task, attempt, cancel)
}

fn recover_preview(
    store: &mut Store,
    task: &Task,
    attempt: &Attempt,
    cancel: &Cancellation,
) -> Result<Value> {
    if task.job(store, attempt)?.is_some() {
        return Err(conflict("此请求已受理，请查看原轮"));
    }
    check_open(task, attempt)?;
    let runtime = bot_runtime(store, task, &attempt.input, cancel)?;
    let plan = matched_plan(
        store,
        task,
        attempt,
        &RuntimeParameters::from(&runtime),
        cancel,
    )?;
    reserve_existing(store, task, attempt)?;
    Ok(preview_response(attempt, plan))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Confirm {
    preview_digest: String,
    edit: bool,
}

pub(super) fn send(
    manager: &Arc<JobManager>,
    id: &str,
    request: &str,
    confirm: Confirm,
    cancel: &Cancellation,
) -> Result<Value> {
    let (attempt, fingerprint, prepared, plan, data_dir) = {
        let mut store = jobs::lock_store(&manager.store)?;
        let task = load(&mut store, id)?;
        let attempt = task.attempt(request)?.clone();
        if confirm.preview_digest != attempt.preview_digest || confirm.edit != attempt.input.edit {
            return Err(conflict("原请求标识只能提交其确认过的预览和权限"));
        }
        if let Some(job) = task.job(&store, &attempt)? {
            return Ok(json!({"state":"accepted","jobId":job.id}));
        }
        check_open(&task, &attempt)?;
        let runtime = bot_runtime(&mut store, &task, &attempt.input, cancel)?;
        let plan = matched_plan(
            &mut store,
            &task,
            &attempt,
            &RuntimeParameters::from(&runtime),
            cancel,
        )?;
        let fingerprint = reserve_existing(&mut store, &task, &attempt)?;
        (
            attempt,
            fingerprint,
            runtime,
            plan,
            store.data_dir().to_path_buf(),
        )
    };
    let parameters = RuntimeParameters::from(&prepared);
    let task_id = id.to_owned();
    let worker_task_id = task_id.clone();
    let worker_attempt = attempt.clone();
    let request_id = request.to_owned();
    let working_roots = vec![plan.candidate_path.as_deref().map_or_else(
        || plan.project.path.clone(),
        |path| path.to_string_lossy().into_owned(),
    )];
    let check_cancel = cancel.clone();
    let job = manager.start_bot(
        format!("Bot 工程任务 · {}", plan.round.assistant_name), request_id.clone(),
        BotAdmission { conversation_id: attempt.id.clone(), host: AgentHost::Dsh, roots: working_roots,
            fingerprint },
        move |store, job| {
            let task = load(store, &task_id)?;
            let recorded = task.attempt(&request_id)?;
            if recorded.id != attempt.id || recorded.withdrawn || recorded.stop_requested
                || task.cancel_requested || task.current().revision != attempt.revision
                || task.job(store, recorded)?.is_some()
            { return Err(conflict("原请求已关闭或任务修订已变化")); }
            let plan = matched_plan(store, &task, recorded, &parameters, &check_cancel)?;
            job.bot = Some(plan.round.clone());
            job.agent_spec_id = Some(task.source.spec_id.clone());
            job.agent_selection = Some(json!({"deliveryId":task.id,"deliveryRoundId":attempt.id,"provider":parameters.model,"runtimeIdentity":parameters.identity}));
            Ok(plan)
        },
        move |context, plan| run(context, worker_task_id, worker_attempt, data_dir, prepared, plan),
    )?;
    Ok(json!({"state":"accepted","jobId":job.id}))
}

struct RuntimeParameters {
    identity: String,
    model: Option<PiModel>,
}
impl From<&runtime::Prepared> for RuntimeParameters {
    fn from(runtime: &runtime::Prepared) -> Self {
        Self {
            identity: runtime.identity.clone(),
            model: runtime.model.clone(),
        }
    }
}

fn run(
    context: JobContext,
    id: String,
    attempt: Attempt,
    data_dir: PathBuf,
    prepared: runtime::Prepared,
    plan: Plan,
) -> std::result::Result<Value, JobFailure> {
    let cancel = &context.cancel;
    let workspaces = {
        let mut store = jobs::lock_store(&context.store)?;
        let task = load(&mut store, &id)?;
        matched_plan(
            &mut store,
            &task,
            task.attempt(&attempt.request_id)?,
            &RuntimeParameters::from(&prepared),
            cancel,
        )?;
        if plan.candidate_path.is_some() {
            let candidate = task
                .candidate(&mut store)?
                .ok_or_else(|| conflict("候选已缺失"))?;
            vec![candidate.workspace(&task.current().implement, !attempt.input.edit, cancel)?]
        } else {
            vec![]
        }
    };
    let AgentRuntime::Dsh(backend) = prepared.backend else {
        return Err(conflict("工程任务要求 DSH ACP").into());
    };
    let directory = bot_execution::private_directory(&data_dir, &attempt.id)?;
    let verify = {
        let store = context.store.clone();
        let request_id = attempt.request_id.clone();
        let job_id = context.id.clone();
        let cancel = cancel.clone();
        let expected_scope = plan.scope.clone();
        let expected_version = plan.assistant_version;
        let paths = plan.paths.clone();
        let candidate_digest = plan.candidate_digest.clone();
        let id = id.clone();
        move |verify_files: bool| -> Result<()> {
            cancel.check()?;
            let mut store = jobs::lock_store(&store)?;
            let task = load(&mut store, &id)?;
            let attempt = task.attempt(&request_id)?;
            if task.cancel_requested
                || attempt.stop_requested
                || task.current().revision != attempt.revision
                || task
                    .job(&store, attempt)?
                    .is_none_or(|job| job.id != job_id || job.terminal())
            {
                return Err(conflict("本轮工程授权已关闭"));
            }
            verify_source(&mut store, &task, &cancel)?;
            let assignment = target(&task, attempt.input.role)?;
            assignment.recheck(&store, &cancel)?;
            let bot = assistant(&mut store, &assignment.assistant_id)?;
            let (_, folders) =
                effective_scope(&mut store, assignment, &bot, &paths, attempt.input.edit)?;
            if folders != expected_scope || bot.version != expected_version {
                return Err(conflict("Bot 的生效配置已变化，本轮工程授权已关闭"));
            }
            if let Some(digest) = &candidate_digest {
                let candidate = task
                    .candidate(&mut store)?
                    .ok_or_else(|| conflict("候选已缺失"))?;
                candidate.check(&cancel)?;
                if verify_files && candidate.inventory_digest(&cancel)? != *digest {
                    return Err(conflict("候选在派发前发生变化"));
                }
                if verify_files {
                    check_materials(&candidate.project_path, attempt)?;
                }
            } else if verify_files {
                check_materials(Path::new(&assignment.checkout.path), attempt)?;
            }
            if let Some(frozen) = &attempt.frozen_id {
                task.live_frozen(&mut store, frozen, &cancel)?;
            }
            Ok(())
        }
    };
    let before_prompt = verify.clone();
    let access = dsh::DeliveryAccess {
        paths: plan.paths,
        verify: Arc::new(move || verify(false)),
    };
    let session_key = &attempt.id;
    let excluded = {
        let store = jobs::lock_store(&context.store)?;
        agent::pi_protected_paths(&store)
            .into_iter()
            .filter(|path| !directory.starts_with(path) && path != &data_dir)
            .collect::<Vec<_>>()
    };
    let files = (!workspaces.is_empty()).then_some((
        workspaces.as_slice(),
        plan.project.project_id.as_str(),
        if attempt.input.edit {
            ProjectMode::Edit
        } else {
            ProjectMode::Read
        },
    ));
    dsh::run(
        backend,
        dsh::Turn {
            data_dir: &data_dir,
            run_id: &attempt.id,
            project: &directory,
            excluded: &excluded,
            files,
            scope_identity: &attempt.preview_digest,
            prompt: &plan.prompt,
            resume: None,
            effort: None,
            context: &context,
            delivery: Some(&access),
        },
        |session, settings| {
            jobs::lock_store(&context.store)?.put_record(SESSION, session_key, &session)?;
            context.emit("acpConfiguration", settings)
        },
        || before_prompt(true),
    )?;
    Ok(json!({"deliveryId":id,"deliveryRoundId":attempt.id,"host":"dsh","transport":"acp"}))
}

pub(super) fn reconcile(
    manager: &JobManager,
    id: &str,
    request: &str,
    stop: bool,
) -> Result<Value> {
    let (job, cleanup_pending) = {
        let mut store = jobs::lock_store(&manager.store)?;
        let mut task = load(&mut store, id)?;
        let attempt = task.attempt(request)?;
        let job = task.job(&store, attempt)?;
        let attempt = task
            .attempts
            .iter_mut()
            .find(|row| row.request_id == request)
            .expect("checked attempt");
        let mut cleanup_pending = false;
        if job.is_none() {
            // Admission rechecks this durable fence under the same Store lock.
            attempt.withdrawn = true;
        } else if let Some(job) = job.as_ref().filter(|job| job.status == "recoveryRequired") {
            cleanup_pending = !jobs::reconcile_delivery_cleanup(&mut store, job, stop)?;
            if !cleanup_pending {
                attempt.settled_locally_at.get_or_insert_with(sources::now);
            } else if stop {
                attempt.stop_requested = true;
            }
        } else if stop && job.as_ref().is_some_and(|job| !job.terminal()) {
            attempt.stop_requested = true;
        }
        task.save(&mut store)?;
        (job, cleanup_pending)
    };
    match job {
        Some(job) if cleanup_pending => Ok(json!({"state":"stopPending","jobId":job.id})),
        Some(job) if stop && !job.terminal() => {
            Ok(json!({"state":"stopPending","jobId":manager.cancel(&job.id)?.id}))
        }
        Some(job) => Ok(json!({"state":"accepted","jobId":job.id})),
        None => Ok(json!({"state":"notAccepted"})),
    }
}

pub(super) fn round(
    manager: &JobManager,
    id: &str,
    round_id: &str,
    _cancel: &Cancellation,
) -> Result<Value> {
    let (job, session, available) = {
        let mut store = jobs::lock_store(&manager.store)?;
        let task = load(&mut store, id)?;
        let attempt = task
            .attempts
            .iter()
            .find(|attempt| attempt.id == round_id)
            .ok_or_else(|| sources::missing("此轮不属于当前 Bot 工程任务"))?;
        if !access(&store, &task, attempt.revision).round(attempt.input.role) {
            return Err(conflict("原轮所关联的工程已不可访问"));
        }
        let job = task
            .job(&store, attempt)?
            .ok_or_else(|| sources::missing("原请求没有已受理作业"))?;
        let session: Option<dsh::Session> = store.record(SESSION, &attempt.id)?;
        let available = session.as_ref().is_some_and(|session| {
            dsh::session_available(store.data_dir(), &attempt.id, &session.id)
        });
        (job, session, available)
    };
    let messages = activities::bot_messages(manager, &job.id, None)?;
    let trace = trace::view(manager, round_id, &job.id)?;
    Ok(
        json!({"job":job,"sessionId":session.map(|session| session.id),"sessionAvailable":available,"messages":messages,"trace":trace}),
    )
}
