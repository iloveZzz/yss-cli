//! Explicit creation keeps the original request when the platform response is unknown.
use super::*;

const CREATIONS: &str = "issueLifecycleCreation";
const REJECTIONS: &str = "issueLifecycleCreateRejection";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PreviewCreate {
    repository: Repository,
    title: String,
    scope: Scope,
    outcome: Outcome,
    token: String,
    can_write: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Creation {
    request_id: String,
    fingerprint: String,
    source_id: String,
    repository: Repository,
    project: u64,
    actor: u64,
    marker: String,
    number: Option<u64>,
    #[serde(default)]
    issue: Option<IssueKey>,
    #[serde(default)]
    approved: Option<ApprovedCreation>,
    binding_token: Option<String>,
    settled: bool,
}

#[derive(Clone, Serialize, Deserialize)]
struct ApprovedCreation {
    scope: Scope,
    outcome: Outcome,
}

#[derive(Serialize, Deserialize)]
struct Rejection {
    fingerprint: String,
    message: String,
    status: String,
}

impl Rejection {
    fn error(self) -> YssError {
        YssError::new(ErrorCode::NotReady, self.message)
            .context("httpResponseStatus", self.status)
            .context("issueCreateRejected", true)
    }
}

pub(super) struct CreateInput<'a> {
    pub source: &'a str,
    pub title: &'a str,
    pub token: &'a str,
    pub request_id: &'a str,
}

pub(super) fn is_pending(store: &mut Store, spec: &str) -> Result<bool> {
    match store.record::<Creation>(CREATIONS, spec)? {
        Some(attempt) if !attempt.settled => {
            Ok(!store.has_record(REJECTIONS, &attempt.request_id)?)
        }
        _ => Ok(false),
    }
}

fn title_text(title: &str) -> Result<String> {
    let value = explicit_reason(title)?;
    if value.chars().count() > 160 {
        return Err(sources::invalid("工单标题最多 160 字"));
    }
    Ok(value)
}

fn prepare(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    source: &str,
    title: &str,
    cancel: &Cancellation,
) -> Result<(PreviewCreate, u64, u64)> {
    let repo = repository(store, cache, spec, source, cancel)?;
    let snapshot = service::snapshot_for_spec(&mut *jobs::lock_store(store)?, spec, cancel)?;
    let progress = snapshot
        .progress
        .get(spec)
        .ok_or_else(|| sources::missing("Spec 不存在"))?;
    let scope = scope_of(&snapshot, spec, progress, cancel)?;
    let outcome = project_outcome(progress, &scope, &repo);
    let connection = Connection::open(&repo, cancel)?;
    let title = title_text(title)?;
    let token = hash(&(
        &scope,
        &outcome,
        &title,
        connection.project_id,
        connection.actor.id,
    ))?;
    let (actor, project, can_write) = (
        connection.actor.id,
        connection.project_id,
        connection.writable,
    );
    Ok((
        PreviewCreate {
            repository: repo,
            title,
            scope,
            outcome,
            token,
            can_write,
        },
        project,
        actor,
    ))
}

pub(super) fn preview(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    source: &str,
    title: &str,
    cancel: &Cancellation,
) -> Result<PreviewCreate> {
    if current_binding(&mut *jobs::lock_store(store)?, spec, None)?.is_some() {
        return Err(conflict("当前轮已有关联工单"));
    }
    Ok(prepare(store, cache, spec, source, title, cancel)?.0)
}

pub(super) fn create(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    input: CreateInput<'_>,
    cancel: &Cancellation,
) -> Result<View> {
    let CreateInput {
        source,
        title,
        token,
        request_id,
    } = input;
    let id = operation_id(spec, "create", request_id)?;
    let fingerprint = hash(&(source, title, token))?;
    let (rejected, previous, pending) = {
        let mut store = jobs::lock_store(store)?;
        (
            store.record::<Rejection>(REJECTIONS, &id)?,
            store.record::<Creation>(CREATIONS, spec)?,
            is_pending(&mut store, spec)?,
        )
    };
    if let Some(rejected) = rejected {
        if rejected.fingerprint != fingerprint {
            return Err(conflict("该建票标识已用于不同的输入"));
        }
        return Err(rejected.error());
    }
    if let Some(previous) = previous {
        if previous.request_id == id {
            if previous.fingerprint != fingerprint {
                return Err(conflict("该建票标识已用于不同的输入"));
            }
            return resume(store, cache, spec, cancel);
        }
        if pending {
            return Err(conflict("当前有待核对的建票请求，请先核对原操作"));
        }
    }
    if current_binding(&mut *jobs::lock_store(store)?, spec, None)?.is_some() {
        return Err(conflict("当前轮已经关联工单"));
    }
    let (plan, project, actor) = prepare(store, cache, spec, source, title, cancel)?;
    if plan.token != token {
        return Err(changed("当前目标、证据或平台身份已变化，请重新预览"));
    }
    let connection = Connection::open(&plan.repository, cancel)?;
    if connection.project_id != project || connection.actor.id != actor {
        return Err(changed("工单项目或平台身份已经变化"));
    }
    connection.require_write(cancel)?;
    let marker = format!("yss-lifecycle-create-{}", hash(&(&plan.scope, project))?);
    let existing = connection.find_created(&marker, cancel)?;
    let mut attempt = Creation {
        request_id: id,
        fingerprint,
        source_id: source.into(),
        repository: plan.repository.clone(),
        project,
        actor,
        marker: marker.clone(),
        number: existing.as_ref().map(|issue| issue.number),
        issue: existing,
        approved: Some(ApprovedCreation {
            scope: plan.scope,
            outcome: plan.outcome,
        }),
        binding_token: None,
        settled: false,
    };
    jobs::lock_store(store)?.put_record(CREATIONS, spec, &attempt)?;
    if attempt.number.is_none() {
        let body = format!("YSS Spec 生命周期\n\n<!-- {marker} -->");
        let observed = match connection.create_issue(&plan.title, &body, cancel) {
            Ok(key) => key,
            Err(error) if error.context.contains_key("issueCreateRejected") => {
                let status = error.context["httpResponseStatus"].clone();
                let rejection = Rejection {
                    fingerprint: attempt.fingerprint.clone(),
                    message: match status.as_str() {
                        "401" | "403" | "404" => {
                            "平台拒绝新建工单，请核对项目和当前身份的权限".into()
                        }
                        "400" | "413" | "415" | "422" => {
                            "平台拒绝该工单内容，请核对输入后重新提交".into()
                        }
                        _ => error.message,
                    },
                    status,
                };
                jobs::lock_store(store)?.put_record(REJECTIONS, &attempt.request_id, &rejection)?;
                return Err(rejection.error());
            }
            Err(error) => connection
                .find_created(&marker, cancel)
                .and_then(|found| found.ok_or(error))
                .map_err(|error| error.context("issueLifecyclePending", true))?,
        };
        attempt.number = Some(observed.number);
        attempt.issue = Some(observed);
        jobs::lock_store(store)?.put_record(CREATIONS, spec, &attempt)?;
    }
    resume(store, cache, spec, cancel).map_err(|error| error.context("issueLifecyclePending", true))
}

pub(super) fn resume(
    store: &Arc<Mutex<Store>>,
    cache: &SourceCache,
    spec: &str,
    cancel: &Cancellation,
) -> Result<View> {
    let mut attempt = jobs::lock_store(store)?
        .record::<Creation>(CREATIONS, spec)?
        .ok_or_else(|| sources::missing("未找到待核对的建票请求"))?;
    if attempt.settled {
        return status(store, spec, None, cancel);
    }
    if let Some(rejected) =
        jobs::lock_store(store)?.record::<Rejection>(REJECTIONS, &attempt.request_id)?
    {
        return Err(rejected.error());
    }
    let connection = Connection::open(&attempt.repository, cancel)?;
    if connection.actor.id != attempt.actor || connection.project_id != attempt.project {
        return Err(conflict("请使用最初的项目和平台身份核对建票结果"));
    }
    let issue = match (attempt.issue.clone(), attempt.number) {
        (Some(issue), _) => issue,
        (None, Some(number)) => connection.issue(number, cancel)?.key,
        (None, None) => connection
            .find_created(&attempt.marker, cancel)?
            .ok_or_else(|| conflict("尚未从工单读回建票结果，请稍后核对原站"))?,
    };
    attempt.issue = Some(issue.clone());
    attempt.number = Some(issue.number);
    jobs::lock_store(store)?.put_record(CREATIONS, spec, &attempt)?;
    let source_id = attempt.source_id.clone();
    let target = Candidate {
        source_id: &source_id,
        number: issue.number,
        issue_as_requirement: false,
    };
    let attached = current_binding(&mut *jobs::lock_store(store)?, spec, None)?;
    let value = if let Some(binding) = attached {
        if binding.summary.issue != issue {
            return Err(changed("本轮已使用另一条工单，请核对最初的建票结果"));
        }
        let token = attempt
            .binding_token
            .as_deref()
            .ok_or_else(|| conflict("请核对已有工单的绑定结果"))?;
        bind(
            store,
            cache,
            spec,
            target,
            token,
            &attempt.request_id,
            cancel,
        )?
    } else {
        let mut review = super::preview(store, cache, spec, target, cancel)?;
        if review.actor != attempt.actor || review.preview.issue.key != issue {
            return Err(changed("建票的原工单或平台身份已变化，请核对原结果"));
        }
        if let Some(approved) = &attempt.approved {
            let observed = &review.preview.scope;
            let mut original = approved.scope.clone();
            original.source.commit.clone_from(&observed.source.commit);
            if original != *observed {
                return Err(changed(
                    "当前材料与建票采用的范围有差异，请恢复原版本后核对",
                ));
            }
            review.preview.scope = approved.scope.clone();
            review.preview.outcome = approved.outcome.clone();
        }
        let token = attempt
            .binding_token
            .get_or_insert_with(|| review.preview.token.clone())
            .clone();
        jobs::lock_store(store)?.put_record(CREATIONS, spec, &attempt)?;
        complete_binding(
            store,
            spec,
            review,
            &attempt.request_id,
            hash(&("bind", target, &token))?,
            cancel,
        )?
    };
    attempt.settled = value.bound;
    jobs::lock_store(store)?.put_record(CREATIONS, spec, &attempt)?;
    Ok(value)
}
