mod evidence;
mod execution;
mod worktree;

use super::{execution as bot_execution, *};
use crate::{
    fs::{Root, RootIdentity},
    model::{RelPath, Sha256},
    workbench::{
        agent_workspace, content, model::ContentStatus, progress::source_acceptance_declarations,
    },
};
use std::{collections::BTreeSet, path::Path};
use worktree::{Candidate, Change};

const TASK: &str = "botDelivery";
const CANDIDATE: &str = "botDeliveryCandidate";
const FROZEN: &str = "botDeliveryFrozen";
const SESSION: &str = "botDeliverySession";
const MAX_ROUNDS: usize = 48;

fn digest(value: &impl Serialize) -> Result<String> {
    serde_json::to_vec(value)
        .map(|bytes| Sha256::of(&bytes).into())
        .map_err(|_| sources::invalid("无法计算工程任务摘要"))
}

fn key(value: &str) -> Result<()> {
    if value.len() != 32
        || !value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err(sources::invalid("工程任务标识无效"));
    }
    Ok(())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutIdentity {
    project: RootIdentity,
    git_dir: String,
    git_identity: RootIdentity,
    common_dir: String,
    common_identity: RootIdentity,
}

impl From<&bot_execution::PinnedCheckout> for CheckoutIdentity {
    fn from(checkout: &bot_execution::PinnedCheckout) -> Self {
        Self {
            project: checkout.project_identity.clone(),
            git_dir: checkout.baseline.git_dir.clone(),
            git_identity: checkout.baseline.git_dir_identity.clone(),
            common_dir: checkout.baseline.common_dir.clone(),
            common_identity: checkout.baseline.common_dir_identity.clone(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct SpecSource {
    spec_id: String,
    title: String,
    checkout: Checkout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    identity: Option<CheckoutIdentity>,
    version: String,
    artifact_digest: String,
    text_digest: Sha256,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AcceptanceItem {
    id: String,
    text: String,
    mandatory: bool,
    independent_review: bool,
}

fn source(store: &mut Store, spec_id: &str, cancel: &Cancellation) -> Result<(SpecSource, String)> {
    let spec = sources::spec(store.state(), spec_id)?.clone();
    if !spec.active {
        return Err(conflict("原 Spec 已停用"));
    }
    let project = checked_project(store, &spec.project_id)?;
    let checkout = bot_execution::pin_checkout(&project, store.data_dir(), cancel)?;
    let root = Root::open(Path::new(&checkout.public.path))?;
    let path = RelPath::new(&spec.source_path)?;
    let text = worktree::text(&root, &path, 1024 * 1024)?;
    let view = content::read_store_view(store, spec_id)?;
    let adopted = view
        .confirmed_version
        .as_ref()
        .filter(|_| view.status == ContentStatus::Confirmed && !view.material_review())
        .ok_or_else(|| conflict("原 Spec 尚无当前有效的采用版本，请先核对规格与关联资料"))?;
    if worktree::text(&root, &path, 1024 * 1024)? != text {
        return Err(conflict("原 Spec 在核对时发生变化"));
    }
    root.revalidate()?;
    Ok((
        SpecSource {
            spec_id: spec_id.into(),
            title: spec.title,
            identity: Some((&checkout).into()),
            checkout: checkout.public,
            version: adopted.id.clone(),
            artifact_digest: adopted.artifact_digest.clone(),
            text_digest: Sha256::of(text.as_bytes()),
        },
        text,
    ))
}

fn verify_source(store: &mut Store, task: &Task, cancel: &Cancellation) -> Result<String> {
    let (current, text) = source(store, &task.source.spec_id, cancel)?;
    if current.version != task.source.version
        || current.artifact_digest != task.source.artifact_digest
        || current.text_digest != task.source.text_digest
        || current.checkout.digest != task.source.checkout.digest
    {
        return Err(conflict(
            "原 Spec 的采用内容或绑定检出已变化，请回到原 Spec 核对",
        ));
    }
    Ok(text)
}

fn acceptance_items(text: &str) -> Vec<AcceptanceItem> {
    source_acceptance_declarations(text)
        .into_iter()
        .map(|(id, text)| {
            let declaration = text.lines().next().unwrap_or_default();
            let labels = declaration
                .split('|')
                .filter(|field| !field.trim().is_empty())
                .collect::<Vec<_>>();
            let marked = |terms: &[&str]| {
                labels.iter().any(|field| terms.contains(&field.trim()))
                    || labels.first().is_some_and(|label| {
                        terms.iter().any(|term| {
                            label.contains(&format!("（{term}）"))
                                || label.contains(&format!("[{term}]"))
                        })
                    })
            };
            let independent_review =
                marked(&["独立核对", "必需独立核对", "Independent review required"])
                    || ["须独立核对", "须由独立", "requires independent review"]
                        .iter()
                        .any(|phrase| {
                            text.match_indices(phrase).any(|(start, _)| {
                                let prefix = text[..start].trim_end();
                                !["无", "不", "毋", "不必", "不是必", "never", "not"]
                                    .iter()
                                    .any(|word| prefix.ends_with(word))
                            })
                        });
            let mandatory = independent_review
                || marked(&["必验", "必需", "Required"])
                || ["本项必须验收", "本项为必验项", "本条为必验项"]
                    .iter()
                    .any(|phrase| text.contains(phrase));
            AcceptanceItem {
                id,
                text: text.trim().into(),
                mandatory,
                independent_review,
            }
        })
        .collect()
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TargetInput {
    project_id: String,
    assistant_id: String,
    base: Option<String>,
    paths: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    goal: String,
    deliverable: String,
    items: Vec<String>,
    implement: TargetInput,
    review: Option<TargetInput>,
    review_question: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    checkout: Checkout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    identity: Option<CheckoutIdentity>,
    assistant_id: String,
    base: String,
    prefix: String,
    paths: Vec<String>,
}

impl Assignment {
    fn relative<'a>(&self, path: &'a str) -> Option<&'a str> {
        if self.prefix.is_empty() {
            Some(path)
        } else {
            path.strip_prefix(&self.prefix)?.strip_prefix('/')
        }
    }

    fn permits(&self, path: &str) -> bool {
        worktree::allowed_path(path).is_ok()
            && self
                .paths
                .iter()
                .any(|prefix| agent_workspace::path_in_folder(path, prefix))
    }

    fn recheck(
        &self,
        store: &Store,
        cancel: &Cancellation,
    ) -> Result<bot_execution::PinnedCheckout> {
        let project = checked_project(store, &self.checkout.project_id)?;
        let current = bot_execution::pin_checkout(&project, store.data_dir(), cancel)?;
        if current.public.digest != self.checkout.digest {
            return Err(conflict(
                "目标工程的登记检出、分支、提交或暂存区已变化，请核对并保存新修订",
            ));
        }
        Ok(current)
    }
}

fn assistant(store: &mut Store, id: &str) -> Result<Assistant> {
    catalog(store)?
        .assistants
        .into_iter()
        .find(|bot| bot.id == id && !bot.archived)
        .ok_or_else(|| conflict("接手 Bot 已移除、归档或不可用"))
}

fn assignment(
    store: &mut Store,
    input: &TargetInput,
    review: bool,
    cancel: &Cancellation,
) -> Result<Assignment> {
    assistant(store, &input.assistant_id)?;
    let project = checked_project(store, &input.project_id)?;
    let pinned = bot_execution::pin_checkout(&project, store.data_dir(), cancel)?;
    let base = input
        .base
        .as_deref()
        .filter(|base| !base.is_empty())
        .unwrap_or(&pinned.public.head);
    if (review && base != pinned.public.head)
        || !matches!(base.len(), 40 | 64)
        || !base
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || String::from_utf8_lossy(&worktree::git(
            &pinned.git_root,
            &["rev-parse", "--verify", &format!("{base}^{{commit}}")],
            cancel,
        )?)
        .trim()
            != base
    {
        return Err(conflict(
            "请选择存在的 Git 提交。只读核对使用当前登记检出的提交",
        ));
    }
    let prefix = Path::new(&pinned.public.path)
        .strip_prefix(&pinned.git_root)
        .ok()
        .and_then(Path::to_str)
        .ok_or_else(|| conflict("登记工程不在已核对的 Git 工作区"))?
        .to_owned();
    if !prefix.is_empty() {
        worktree::allowed_path(&prefix)?;
    }
    let base = base.to_owned();
    if input.paths.len() > 48 || (!review && input.paths.is_empty()) {
        return Err(sources::invalid("请填写有效的工程相对路径范围，最多 48 条"));
    }
    let mut paths = BTreeSet::new();
    for path in &input.paths {
        let path = worktree::allowed_path(path.trim())?;
        paths.insert(path.as_str().to_owned());
    }
    Ok(Assignment {
        identity: Some((&pinned).into()),
        checkout: pinned.public,
        assistant_id: input.assistant_id.clone(),
        base,
        prefix,
        paths: paths.into_iter().collect(),
    })
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Scope {
    revision: u64,
    draft: Draft,
    implement: Assignment,
    review: Option<Assignment>,
    items: Vec<AcceptanceItem>,
    candidate_key: String,
}

fn scope(
    store: &mut Store,
    mut draft: Draft,
    text: &str,
    previous: Option<&Scope>,
    cancel: &Cancellation,
) -> Result<Scope> {
    draft.goal = bounded(&draft.goal, 4 * 1024, true)?;
    draft.deliverable = bounded(&draft.deliverable, 4 * 1024, true)?;
    draft.review_question = draft
        .review_question
        .map(|question| bounded(&question, 4 * 1024, draft.review.is_some()))
        .transpose()?;
    if draft.review.is_some() && draft.review_question.as_deref().is_none_or(str::is_empty) {
        return Err(sources::invalid("请填写只读核对问题"));
    }
    let selected: BTreeSet<_> = draft.items.iter().collect();
    let all = acceptance_items(text);
    if selected.is_empty()
        || selected.len() > 48
        || !selected
            .iter()
            .all(|id| all.iter().any(|item| &item.id == *id))
    {
        return Err(conflict("请选择原采用版本中的验收项"));
    }
    let items: Vec<_> = all
        .into_iter()
        .filter(|item| selected.contains(&item.id) || item.mandatory)
        .collect();
    if items.len() > 48 || items.iter().any(|item| item.text.len() > 12 * 1024) {
        return Err(conflict("选定验收范围超过首版可核对大小"));
    }
    if draft.review.is_none() && items.iter().any(|item| item.independent_review) {
        return Err(conflict("原验收项要求独立核对，请指定核对 Bot 和工程"));
    }
    let implement = assignment(store, &draft.implement, false, cancel)?;
    let review = draft
        .review
        .as_ref()
        .map(|target| assignment(store, target, true, cancel))
        .transpose()?;
    if review
        .as_ref()
        .is_some_and(|review| review.assistant_id == implement.assistant_id)
        && items.iter().any(|item| item.independent_review)
    {
        return Err(conflict("原验收项要求独立核对，请选择另一位核对 Bot"));
    }
    let candidate_key = previous
        .filter(|prior| {
            prior.implement.checkout.digest == implement.checkout.digest
                && prior.implement.base == implement.base
                && prior.implement.paths == implement.paths
        })
        .map(|prior| Ok(prior.candidate_key.clone()))
        .unwrap_or_else(fs::unique_id)?;
    Ok(Scope {
        revision: previous.map_or(1, |prior| prior.revision + 1),
        draft,
        implement,
        review,
        items,
        candidate_key,
    })
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Role {
    Implement,
    Review,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RoundInput {
    role: Role,
    edit: bool,
    include_spec: bool,
    note: String,
    materials: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    id: String,
    request_id: String,
    revision: u64,
    input: RoundInput,
    preview_digest: String,
    runtime_identity: String,
    frozen_id: Option<String>,
    #[serde(default)]
    materials: BTreeMap<String, Sha256>,
    #[serde(default)]
    assistant: Option<String>,
    created_at: String,
    withdrawn: bool,
    stop_requested: bool,
    settled_locally_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct FrozenRef {
    id: String,
    revision: u64,
    digest: String,
    anchor: Option<String>,
    created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Frozen {
    version: FrozenRef,
    inventory_digest: String,
    baseline: String,
    checkout: Checkout,
    changes: Vec<Change>,
    manual_basis: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Outcome {
    Passed,
    Failed,
    NotRun,
    Unverified,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EvidenceInput {
    item_id: String,
    job_id: String,
    outcome: Outcome,
    method: String,
    environment: String,
    observation: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Evidence {
    id: String,
    revision: u64,
    frozen_id: String,
    input: EvidenceInput,
    checkout: Checkout,
    operator: String,
    created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReviewResult {
    frozen_id: String,
    job_id: String,
    clear: bool,
    basis: String,
    operator: String,
    created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    request_id: String,
    fingerprint: String,
    source: SpecSource,
    frozen: FrozenRef,
    items: Vec<String>,
    evidence_ids: Vec<String>,
    review: Option<ReviewResult>,
    job_ids: Vec<String>,
    passed: bool,
    reason: String,
    operator: String,
    created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    fingerprint: String,
    source: SpecSource,
    version: u64,
    revisions: Vec<Scope>,
    attempts: Vec<Attempt>,
    freezes: Vec<FrozenRef>,
    evidence: Vec<Evidence>,
    reviews: Vec<ReviewResult>,
    receipts: Vec<Receipt>,
    cancel_requested: bool,
    created_at: String,
}

fn load(store: &mut Store, id: &str) -> Result<Task> {
    key(id)?;
    store
        .record(TASK, id)?
        .ok_or_else(|| sources::missing("找不到原 Bot 工程任务"))
}

fn operator() -> String {
    format!("本机操作者 ({})", unsafe { libc::geteuid() })
}

impl Task {
    fn current(&self) -> &Scope {
        self.revisions.last().expect("delivery always has a scope")
    }

    fn attempt(&self, request_id: &str) -> Result<&Attempt> {
        self.attempts
            .iter()
            .find(|row| row.request_id == request_id)
            .ok_or_else(|| sources::missing("请求不属于当前 Bot 工程任务"))
    }

    fn save(&mut self, store: &mut Store) -> Result<()> {
        self.version += 1;
        store.put_record(TASK, &self.id, self)
    }

    fn open(&self, expected: u64) -> Result<()> {
        version(self.version, expected)?;
        if self.cancel_requested || self.receipts.iter().any(|receipt| receipt.passed) {
            return Err(conflict("此任务已结束或正在取消，可继续查阅原记录"));
        }
        Ok(())
    }

    fn editable(&self, expected: u64) -> Result<()> {
        self.open(expected)?;
        if self
            .receipts
            .last()
            .is_some_and(|receipt| receipt.frozen.revision == self.current().revision)
        {
            return Err(conflict("本修订已有验收决定，请先确认新修订"));
        }
        Ok(())
    }

    fn job(&self, store: &Store, attempt: &Attempt) -> Result<Option<JobRecord>> {
        let Some(job) = store.job_by_request(&attempt.request_id)? else {
            return Ok(None);
        };
        if job.agent_selection.as_ref().is_some_and(|data| {
            data["deliveryId"] == self.id && data["deliveryRoundId"] == attempt.id
        }) {
            return Ok(Some(job));
        }
        // A pre-existing preview may share a request ID with another task. Only
        // our own job can settle this attempt, which remains safe to withdraw.
        Ok(None)
    }

    fn idle(&self, store: &Store) -> Result<()> {
        for attempt in &self.attempts {
            if self.occupies(store, attempt)? {
                return Err(conflict("原轮仍待受理或停止核对，请先关闭原授权")
                    .context("requestId", &attempt.request_id));
            }
        }
        Ok(())
    }

    fn occupies(&self, store: &Store, attempt: &Attempt) -> Result<bool> {
        if attempt.withdrawn {
            return Ok(false);
        }
        Ok(match self.job(store, attempt)? {
            None => true,
            Some(job) => {
                !job.terminal()
                    || (job.status == "recoveryRequired" && attempt.settled_locally_at.is_none())
            }
        })
    }

    fn candidate(&self, store: &mut Store) -> Result<Option<Candidate>> {
        store.record(CANDIDATE, &self.current().candidate_key)
    }

    fn anchor(&self, store: &Store) -> Result<Option<String>> {
        for attempt in self.attempts.iter().rev().filter(|attempt| {
            attempt.revision == self.current().revision && attempt.input.edit && !attempt.withdrawn
        }) {
            if self.job(store, attempt)?.is_some() {
                return Ok(Some(attempt.id.clone()));
            }
        }
        Ok(None)
    }

    fn active_freeze(&self, store: &Store) -> Result<Option<&FrozenRef>> {
        let anchor = self.anchor(store)?;
        Ok(self
            .freezes
            .iter()
            .rev()
            .find(|item| item.revision == self.current().revision && item.anchor == anchor))
    }

    fn frozen(&self, store: &mut Store) -> Result<Option<Frozen>> {
        self.active_freeze(store)?
            .map(|item| {
                store
                    .record::<Frozen>(FROZEN, &item.id)?
                    .ok_or_else(|| conflict("冻结差异已缺失"))
            })
            .transpose()
    }

    fn live_frozen(
        &self,
        store: &mut Store,
        expected: &str,
        cancel: &Cancellation,
    ) -> Result<Frozen> {
        let frozen = self
            .frozen(store)?
            .filter(|frozen| frozen.version.id == expected)
            .ok_or_else(|| conflict("当前冻结版本已变化，请重新核对差异"))?;
        let candidate = self
            .candidate(store)?
            .ok_or_else(|| conflict("候选工作区已缺失"))?;
        if candidate.inventory_digest(cancel)? != frozen.inventory_digest {
            return Err(conflict("工作区已在冻结后变化，请重新核对并冻结"));
        }
        Ok(frozen)
    }
}

fn create(store: &mut Store, id: &str, request: Create, cancel: &Cancellation) -> Result<Value> {
    key(id)?;
    let fingerprint = digest(&request)?;
    if let Some(task) = store.record::<Task>(TASK, id)? {
        if task.fingerprint != fingerprint {
            return Err(conflict("创建请求已用于不同内容"));
        }
        return Ok(json!({"id":task.id}));
    }
    let (source, text) = source(store, &request.spec_id, cancel)?;
    if source.version != request.spec_version {
        return Err(conflict("采用版本已变化，请重新核对原 Spec"));
    }
    let scope = scope(store, request.draft, &text, None, cancel)?;
    let task = Task {
        id: id.into(),
        fingerprint,
        source,
        version: 1,
        revisions: vec![scope],
        attempts: vec![],
        freezes: vec![],
        evidence: vec![],
        reviews: vec![],
        receipts: vec![],
        cancel_requested: false,
        created_at: sources::now(),
    };
    store.put_record(TASK, id, &task)?;
    Ok(json!({"id":id}))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    spec_id: String,
    spec_version: String,
    draft: Draft,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    Revise {
        version: u64,
        draft: Draft,
    },
    Workspace {
        version: u64,
    },
    Prepare {
        version: u64,
        request_id: String,
        input: RoundInput,
    },
    Freeze {
        version: u64,
        manual_basis: Option<String>,
    },
    Evidence {
        version: u64,
        frozen_id: String,
        input: EvidenceInput,
        basis: Option<evidence::BasisInput>,
    },
    AttachEvidence {
        version: u64,
        evidence_id: String,
        basis: evidence::BasisInput,
    },
    Review {
        version: u64,
        frozen_id: String,
        job_id: String,
        clear: bool,
        basis: String,
    },
    Decide {
        version: u64,
        request_id: String,
        spec_id: String,
        frozen_id: String,
        passed: bool,
        reason: String,
    },
    Cancel {
        version: u64,
    },
}

fn task_status(store: &Store, task: &Task) -> Result<&'static str> {
    if task.cancel_requested {
        for attempt in &task.attempts {
            if task.occupies(store, attempt)? {
                return Ok("canceling");
            }
        }
        return Ok("canceled");
    }
    if let Some(receipt) = task
        .receipts
        .last()
        .filter(|receipt| receipt.frozen.revision == task.current().revision)
    {
        return Ok(if receipt.passed { "passed" } else { "returned" });
    }
    for attempt in task.attempts.iter().rev() {
        if task.occupies(store, attempt)? {
            let job = task.job(store, attempt)?;
            return Ok(
                if attempt.stop_requested
                    || job.as_ref().is_some_and(|job| job.status == "stopping")
                {
                    "stopPending"
                } else if job.as_ref().is_some_and(|job| !job.terminal()) {
                    "running"
                } else {
                    "admissionPending"
                },
            );
        }
    }
    Ok(if task.active_freeze(store)?.is_some() {
        "review"
    } else {
        "draft"
    })
}

fn checkout_visible(
    store: &Store,
    checkout: &Checkout,
    identity: Option<&CheckoutIdentity>,
) -> bool {
    let Ok(project) = checked_project(store, &checkout.project_id) else {
        return false;
    };
    let Some(identity) = identity else {
        // Older records only saved the complete checkout digest.
        return bot_execution::pin_checkout(&project, store.data_dir(), &Cancellation::new())
            .is_ok_and(|current| current.public.digest == checkout.digest);
    };
    let matches = |path: &str, expected: &RootIdentity| {
        Root::open(Path::new(path))
            .is_ok_and(|root| root.path == Path::new(path) && root.identity == *expected)
    };
    project.root_path == checkout.path
        && matches(&checkout.path, &identity.project)
        && crate::fs::git::output(
            Path::new(&checkout.path),
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-dir",
                "--git-common-dir",
            ],
            None,
            false,
        )
        .is_ok_and(|output| {
            let Ok(output) = std::str::from_utf8(&output) else {
                return false;
            };
            [identity.git_dir.as_str(), identity.common_dir.as_str()]
                .into_iter()
                .zip(output.lines())
                .filter(|(expected, actual)| {
                    std::fs::canonicalize(actual).is_ok_and(|path| path == Path::new(expected))
                })
                .count()
                == 2
        })
        && matches(&identity.git_dir, &identity.git_identity)
        && (identity.git_dir == identity.common_dir
            || matches(&identity.common_dir, &identity.common_identity))
}

fn source_visible(store: &Store, task: &Task) -> bool {
    sources::spec(store.state(), &task.source.spec_id)
        .is_ok_and(|spec| spec.active && spec.project_id == task.source.checkout.project_id)
        && checkout_visible(store, &task.source.checkout, task.source.identity.as_ref())
}

#[derive(Clone, Copy, Default)]
struct RevisionAccess {
    implement: bool,
    review: bool,
}

impl RevisionAccess {
    fn full(self) -> bool {
        self.implement && self.review
    }

    fn round(self, role: Role) -> bool {
        self.implement && (role == Role::Implement || self.review)
    }
}

fn scope_access(store: &Store, scope: &Scope) -> RevisionAccess {
    let allowed = |assignment: &Assignment| {
        checkout_visible(store, &assignment.checkout, assignment.identity.as_ref())
    };
    RevisionAccess {
        implement: allowed(&scope.implement),
        review: scope.review.as_ref().is_none_or(allowed),
    }
}

fn access(store: &Store, task: &Task, revision: u64) -> RevisionAccess {
    task.revisions
        .iter()
        .find(|scope| scope.revision == revision && source_visible(store, task))
        .map_or(RevisionAccess::default(), |scope| {
            scope_access(store, scope)
        })
}

fn command(
    manager: &JobManager,
    id: &str,
    command: Command,
    cancel: &Cancellation,
) -> Result<Value> {
    if let Command::Cancel { version } = command {
        return cancel_task(manager, id, version);
    }
    let mut store = jobs::lock_store(&manager.store)?;
    let mut task = load(&mut store, id)?;
    match command {
        Command::Revise { version, draft } => {
            task.open(version)?;
            task.idle(&store)?;
            if task.revisions.len() >= 24 {
                return Err(conflict("工程任务的修订数已达上限"));
            }
            let text = verify_source(&mut store, &task, cancel)?;
            let current = scope(&mut store, draft, &text, Some(task.current()), cancel)?;
            task.revisions.push(current);
        }
        Command::Workspace { version } => {
            task.editable(version)?;
            task.idle(&store)?;
            verify_source(&mut store, &task, cancel)?;
            let scope = task.current();
            let checkout = scope.implement.recheck(&store, cancel)?;
            if let Some(candidate) = task.candidate(&mut store)? {
                candidate.check(cancel)?;
                return Ok(json!({"path":candidate.path,"created":true}));
            }
            let candidate = worktree::prepare(
                store.data_dir(),
                &scope.candidate_key,
                &checkout,
                &scope.implement,
                cancel,
            )?;
            store.put_record(CANDIDATE, &scope.candidate_key, &candidate)?;
            return Ok(json!({"path":candidate.path,"created":true}));
        }
        Command::Prepare {
            version,
            request_id,
            input,
        } => {
            if !task
                .attempts
                .iter()
                .any(|attempt| attempt.request_id == request_id)
            {
                task.editable(version)?;
            }
            return execution::prepare(&mut store, &mut task, request_id, input, cancel);
        }
        Command::Freeze {
            version,
            manual_basis,
        } => {
            task.editable(version)?;
            task.idle(&store)?;
            return freeze(&mut store, &mut task, manual_basis.as_deref(), cancel);
        }
        Command::Evidence {
            version,
            frozen_id,
            mut input,
            basis,
        } => {
            task.editable(version)?;
            task.idle(&store)?;
            verify_source(&mut store, &task, cancel)?;
            let frozen = task.live_frozen(&mut store, &frozen_id, cancel)?;
            if task.evidence.len() >= 150 {
                return Err(conflict("此任务的凭证数已达上限"));
            }
            if !task
                .current()
                .items
                .iter()
                .any(|item| item.id == input.item_id)
            {
                return Err(conflict("该验收项不属于本修订"));
            }
            let (attempt, _) = evidence_job(&store, &task, &frozen_id, &input.job_id)?;
            let scope = task.current();
            let target = if attempt.input.role == Role::Implement {
                &scope.implement
            } else {
                scope
                    .review
                    .as_ref()
                    .ok_or_else(|| conflict("只读核对工程已变化"))?
            };
            target.recheck(&store, cancel)?;
            let checkout = target.checkout.clone();
            input.method = bounded(&input.method, 2300, true)?;
            input.environment = bounded(&input.environment, 2300, true)?;
            input.observation = bounded(&input.observation, 32 * 1024, true)?;
            let evidence_id = fs::unique_id()?;
            task.evidence.push(Evidence {
                id: evidence_id.clone(),
                revision: scope.revision,
                frozen_id,
                input,
                checkout,
                operator: operator(),
                created_at: sources::now(),
            });
            if let Some(basis) = basis {
                return evidence::save(&mut store, &mut task, &evidence_id, &frozen.version, basis);
            }
        }
        Command::AttachEvidence {
            version,
            evidence_id,
            basis,
        } => {
            return evidence::attach_to_receipt(
                &mut store,
                &mut task,
                version,
                &evidence_id,
                basis,
            );
        }
        Command::Review {
            version,
            frozen_id,
            job_id,
            clear,
            basis,
        } => {
            task.editable(version)?;
            task.idle(&store)?;
            verify_source(&mut store, &task, cancel)?;
            task.live_frozen(&mut store, &frozen_id, cancel)?;
            if task.reviews.len() >= MAX_ROUNDS * 2 {
                return Err(conflict("此任务的核对结论数已达上限"));
            }
            let (attempt, job) = evidence_job(&store, &task, &frozen_id, &job_id)?;
            if attempt.input.role != Role::Review
                || job.status != "completed"
                || job.agent_started_at.is_none()
                || !has_report(&store, &job_id)?
            {
                return Err(conflict("请核对当前冻结版本的只读回报"));
            }
            let target = task
                .current()
                .review
                .as_ref()
                .ok_or_else(|| conflict("当前修订缺少只读核对"))?;
            execution::recheck_review(&mut store, target, attempt, cancel)?;
            task.reviews.push(ReviewResult {
                frozen_id,
                job_id,
                clear,
                basis: bounded(&basis, 8 * 1024, true)?,
                operator: operator(),
                created_at: sources::now(),
            });
        }
        Command::Decide {
            version,
            request_id,
            spec_id,
            frozen_id,
            passed,
            reason,
        } => {
            bot_execution::check_request_id(&request_id)?;
            let reason = bounded(&reason, 8 * 1024, !passed)?;
            let fingerprint = digest(&(&spec_id, &frozen_id, passed, &reason))?;
            if spec_id != task.source.spec_id {
                return Err(conflict("请从此任务的原 Spec 提交验收"));
            }
            if let Some(prior) = task
                .receipts
                .iter()
                .find(|receipt| receipt.request_id == request_id)
            {
                if prior.fingerprint != fingerprint {
                    return Err(conflict("验收请求已用于不同决定"));
                }
                if !access(&store, &task, prior.frozen.revision).full() {
                    return Err(conflict("原验收所关联的工程已不可访问"));
                }
                return encode(prior);
            }
            task.editable(version)?;
            task.idle(&store)?;
            if !access(&store, &task, task.current().revision).full() {
                return Err(conflict("原 Spec 或目标工程的本机访问权限已失效"));
            }
            let frozen = task
                .frozen(&mut store)?
                .filter(|frozen| frozen.version.id == frozen_id)
                .ok_or_else(|| conflict("待验收的冻结版本已变化"))?;
            let review_job = latest_read_only_job(&store, &task, &frozen_id, Role::Review)?;
            let review = task
                .reviews
                .iter()
                .rev()
                .find(|entry| {
                    entry.frozen_id == frozen_id
                        && review_job
                            .as_ref()
                            .is_some_and(|job| job.id == entry.job_id)
                })
                .cloned();
            let current = task.current();
            let evidence: Vec<_> = current
                .items
                .iter()
                .filter_map(|item| {
                    task.evidence
                        .iter()
                        .rev()
                        .find(|row| row.frozen_id == frozen_id && row.input.item_id == item.id)
                })
                .collect();
            let eligible = evidence_jobs(&store, &task, &frozen_id)?;
            let mut valid_evidence = Vec::new();
            for row in &evidence {
                if eligible.contains_key(&row.input.job_id) {
                    valid_evidence.push(*row);
                } else if passed {
                    return Err(conflict("凭证属于旧轮次或版本，请补录当前候选的证据"));
                }
            }
            if passed {
                verify_source(&mut store, &task, cancel)?;
                current.implement.recheck(&store, cancel)?;
                if let Some(review_target) = &current.review {
                    if review.as_ref().is_none_or(|review| !review.clear) {
                        return Err(conflict("独立核对尚未完成或仍有阻塞意见"));
                    }
                    let job = review_job
                        .as_ref()
                        .ok_or_else(|| conflict("只读核对原轮已缺失"))?;
                    if !has_report(&store, &job.id)? {
                        return Err(conflict("当前只读核对轮没有可查阅的 Bot 回报"));
                    }
                    execution::recheck_review(
                        &mut store,
                        review_target,
                        task.attempt(&job.request_id)?,
                        cancel,
                    )?;
                }
                if valid_evidence.len() != current.items.len() {
                    return Err(conflict("原验收项仍缺少通过的可核实凭证"));
                }
                for row in &valid_evidence {
                    if row.input.outcome != Outcome::Passed
                        || !evidence::available(&mut store, row, &frozen.version)?
                    {
                        return Err(conflict("原验收项仍缺少通过的可核实凭证")
                            .context("itemId", &row.input.item_id));
                    }
                }
                task.live_frozen(&mut store, &frozen_id, cancel)?;
            }
            let mut job_ids: BTreeSet<_> = frozen
                .changes
                .iter()
                .filter_map(|change| change.job_id.clone())
                .collect();
            job_ids.extend(valid_evidence.iter().map(|row| row.input.job_id.clone()));
            job_ids.extend(review.iter().map(|row| row.job_id.clone()));
            let receipt = Receipt {
                request_id,
                fingerprint,
                source: task.source.clone(),
                frozen: frozen.version,
                items: current.items.iter().map(|item| item.id.clone()).collect(),
                evidence_ids: valid_evidence.iter().map(|row| row.id.clone()).collect(),
                review,
                job_ids: job_ids.into_iter().collect(),
                passed,
                reason,
                operator: operator(),
                created_at: sources::now(),
            };
            task.receipts.push(receipt.clone());
            task.save(&mut store)?;
            return encode(receipt);
        }
        Command::Cancel { .. } => unreachable!("handled above"),
    }
    task.save(&mut store)?;
    Ok(json!({"id":task.id,"version":task.version}))
}

fn freeze(
    store: &mut Store,
    task: &mut Task,
    manual_basis: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    verify_source(store, task, cancel)?;
    let scope = task.current();
    scope.implement.recheck(store, cancel)?;
    let candidate = task
        .candidate(store)?
        .ok_or_else(|| conflict("请先创建候选工作区"))?;
    let (inventory_digest, mut changes) = candidate.changes(&scope.implement, cancel)?;
    if changes.is_empty() {
        return Err(conflict("候选工作区还没有可冻结的变化"));
    }
    if let Some(frozen) = task
        .frozen(store)?
        .filter(|frozen| frozen.inventory_digest == inventory_digest)
    {
        return encode(frozen);
    }
    if task.freezes.len() >= 24 {
        return Err(conflict("此任务的冻结版本数已达上限"));
    }
    let mut writes = BTreeMap::new();
    for attempt in task.attempts.iter().filter(|row| row.input.edit) {
        let Some(revision) = task
            .revisions
            .iter()
            .find(|scope| scope.revision == attempt.revision)
        else {
            continue;
        };
        if revision.candidate_key != scope.candidate_key {
            continue;
        }
        let Some(job) = task.job(store, attempt)? else {
            continue;
        };
        for (kind, payload) in store.file_activity_events(&job.id)? {
            if kind == "agentFileWritten"
                && payload["projectId"] == scope.implement.checkout.project_id
                && let (Some(path), Some(digest)) =
                    (payload["path"].as_str(), payload["afterDigest"].as_str())
            {
                writes.insert(
                    path.to_owned(),
                    (
                        digest.to_owned(),
                        payload["afterMode"].as_u64(),
                        job.id.clone(),
                    ),
                );
            }
        }
    }
    for change in &mut changes {
        if let Some((digest, mode, job)) = writes.get(&change.path)
            && change.after_descriptor.as_ref().is_some_and(|value| {
                let expected_mode = mode.unwrap_or_else(|| {
                    u64::from(
                        change
                            .before_descriptor
                            .as_ref()
                            .map_or(0o644, |before| before.mode),
                    )
                });
                value.sha256.as_str() == digest && u64::from(value.mode) == expected_mode
            })
        {
            change.job_id = Some(job.clone());
        }
    }
    let manual_basis = manual_basis
        .map(|value| bounded(value, 8 * 1024, false))
        .transpose()?
        .filter(|value| !value.is_empty());
    if changes.iter().any(|change| change.job_id.is_none()) && manual_basis.is_none() {
        return Err(
            conflict("部分变化没有本轮写入凭证，请追溯来源或记录人工核对和接收依据").context(
                "unverifiedPaths",
                changes
                    .iter()
                    .filter(|change| change.job_id.is_none())
                    .map(|change| change.path.as_str())
                    .collect::<Vec<_>>()
                    .join("、"),
            ),
        );
    }
    let version = FrozenRef {
        id: fs::unique_id()?,
        revision: scope.revision,
        digest: digest(&(&scope.implement.base, &inventory_digest, &changes))?,
        anchor: task.anchor(store)?,
        created_at: sources::now(),
    };
    let frozen = Frozen {
        version: version.clone(),
        inventory_digest,
        baseline: scope.implement.base.clone(),
        checkout: scope.implement.checkout.clone(),
        changes,
        manual_basis,
    };
    task.version += 1;
    task.freezes.push(version);
    let record = |kind: &str, id: &str, value: Value| RecordWrite {
        kind: kind.into(),
        id: id.into(),
        payload: Some(value.to_string()),
    };
    store.write_extensions(&CommitEffects {
        records: vec![
            record(TASK, &task.id, encode(&*task)?),
            record(FROZEN, &frozen.version.id, encode(&frozen)?),
        ],
        blobs: vec![],
    })?;
    encode(frozen)
}

fn evidence_job<'a>(
    store: &Store,
    task: &'a Task,
    frozen_id: &str,
    job_id: &str,
) -> Result<(&'a Attempt, JobRecord)> {
    evidence_jobs(store, task, frozen_id)?
        .remove(job_id)
        .ok_or_else(|| conflict("凭证轮次与当前修订或冻结版本不匹配，请补录当前候选的证据"))
}

fn evidence_jobs<'a>(
    store: &Store,
    task: &'a Task,
    frozen_id: &str,
) -> Result<BTreeMap<String, (&'a Attempt, JobRecord)>> {
    let frozen = task
        .freezes
        .iter()
        .find(|row| row.id == frozen_id)
        .ok_or_else(|| conflict("凭证引用的冻结版本不存在"))?;
    let mut jobs = BTreeMap::new();
    let mut read_only_implement = false;
    let mut read_only_review = false;
    for attempt in task
        .attempts
        .iter()
        .rev()
        .filter(|row| row.revision == task.current().revision)
    {
        if attempt.frozen_id.as_deref() != Some(frozen_id)
            && frozen.anchor.as_deref() != Some(&attempt.id)
        {
            continue;
        }
        let Some(job) = task.job(store, attempt)? else {
            continue;
        };
        if !attempt.input.edit {
            let seen = match attempt.input.role {
                Role::Implement => &mut read_only_implement,
                Role::Review => &mut read_only_review,
            };
            if *seen {
                continue;
            }
            *seen = true;
        }
        if job.terminal() {
            jobs.insert(job.id.clone(), (attempt, job));
        }
    }
    Ok(jobs)
}

fn latest_read_only_job(
    store: &Store,
    task: &Task,
    frozen_id: &str,
    role: Role,
) -> Result<Option<JobRecord>> {
    for attempt in task.attempts.iter().rev().filter(|row| {
        row.revision == task.current().revision
            && row.input.role == role
            && !row.input.edit
            && row.frozen_id.as_deref() == Some(frozen_id)
    }) {
        if let Some(job) = task.job(store, attempt)? {
            return Ok(Some(job));
        }
    }
    Ok(None)
}

fn has_report(store: &Store, job_id: &str) -> Result<bool> {
    let mut cursor = 0;
    loop {
        let events = store.events_through(job_id, cursor, i64::MAX as u64)?;
        let Some(last) = events.last() else {
            return Ok(false);
        };
        if events.iter().any(|event| {
            event.kind == "item/completed"
                && event.payload["item"]["type"] == "agentMessage"
                && event.payload["item"]["text"]
                    .as_str()
                    .is_some_and(|text| !text.trim().is_empty())
        }) {
            return Ok(true);
        }
        cursor = last.id;
    }
}

fn cancel_task(manager: &JobManager, id: &str, expected: u64) -> Result<Value> {
    let pending = {
        let mut store = jobs::lock_store(&manager.store)?;
        let mut task = load(&mut store, id)?;
        if !task.cancel_requested {
            task.open(expected)?;
        }
        let mut pending = Vec::new();
        for index in 0..task.attempts.len() {
            let job = task.job(&store, &task.attempts[index])?;
            let attempt = &mut task.attempts[index];
            if let Some(job) = job {
                if !job.terminal() {
                    attempt.stop_requested = true;
                    pending.push(job.id);
                }
            } else {
                attempt.withdrawn = true;
            }
        }
        task.cancel_requested = true;
        task.save(&mut store)?;
        pending
    };
    for job in &pending {
        manager.cancel(job)?;
    }
    let mut store = jobs::lock_store(&manager.store)?;
    let task = load(&mut store, id)?;
    Ok(json!({"state":task_status(&store, &task)?}))
}

fn view(store: &mut Store, task: &Task, cancel: &Cancellation) -> Result<Value> {
    let status = task_status(store, task)?;
    let source_available = verify_source(store, task, cancel).err();
    let read_source = source_visible(store, task);
    let allowed_revisions: BTreeMap<_, _> = task
        .revisions
        .iter()
        .filter(|_| read_source)
        .map(|scope| (scope.revision, scope_access(store, scope)))
        .collect();
    let grants = |revision| {
        allowed_revisions
            .get(&revision)
            .copied()
            .unwrap_or_default()
    };
    let current_access = grants(task.current().revision);
    let mut readable_jobs = BTreeSet::new();
    let mut rounds = Vec::new();
    for attempt in &task.attempts {
        let job = task.job(store, attempt)?;
        let read_round = grants(attempt.revision).round(attempt.input.role);
        if read_round && let Some(job) = &job {
            readable_jobs.insert(job.id.clone());
        }
        let session: Option<crate::workbench::dsh::Session> = if read_round {
            store.record(SESSION, &attempt.id)?
        } else {
            None
        };
        let session_available = session.as_ref().is_some_and(|session| {
            crate::workbench::dsh::session_available(store.data_dir(), &attempt.id, &session.id)
        });
        rounds.push(json!({"id":attempt.id,"requestId":attempt.request_id,"revision":attempt.revision,
            "role":attempt.input.role,"edit":attempt.input.edit,"createdAt":attempt.created_at,"frozenId":read_round.then_some(attempt.frozen_id.as_ref()).flatten(),
            "readable":read_round, "assistant":read_round.then_some(&attempt.assistant),
            "withdrawn":attempt.withdrawn,"stopRequested":attempt.stop_requested,"settledLocallyAt":attempt.settled_locally_at,
            "job":job.as_ref().map(|job| json!({"id":job.id,"status":job.status,"startedAt":job.agent_started_at,
                "dispatchUncertain":job.agent_dispatch_uncertain,"assistant":job.bot.as_ref().filter(|_| read_round).map(|bot| &bot.assistant_name),
                "error":read_round.then_some(job.error.as_ref()).flatten()})),
            "sessionId":session.map(|session| session.id),"sessionAvailable":session_available }));
    }
    let candidate = task.candidate(store)?;
    let candidate_missing = candidate
        .as_ref()
        .is_some_and(|candidate| !candidate.path.is_dir());
    let frozen = if current_access.implement {
        task.frozen(store)?
    } else {
        None
    };
    let current_report = if let Some(frozen) = frozen.as_ref().filter(|_| current_access.full())
        && let Some(job) = latest_read_only_job(store, task, &frozen.version.id, Role::Review)?
        && job.status == "completed"
        && job.agent_started_at.is_some()
    {
        has_report(store, &job.id)?
    } else {
        false
    };
    let freezes: Vec<_> = task
        .freezes
        .iter()
        .filter(|row| grants(row.revision).implement)
        .collect();
    let current_evidence_jobs = frozen
        .as_ref()
        .map(|frozen| evidence_jobs(store, task, &frozen.version.id))
        .transpose()?
        .unwrap_or_default();
    let mut evidence = Vec::new();
    for row in &task.evidence {
        let full_access = grants(row.revision).full();
        if !full_access && !readable_jobs.contains(&row.input.job_id) {
            continue;
        }
        let current = source_available.is_none()
            && !candidate_missing
            && frozen
                .as_ref()
                .is_some_and(|frozen| frozen.version.id == row.frozen_id)
            && current_evidence_jobs.contains_key(&row.input.job_id);
        evidence.push(evidence::view(store, task, row, full_access, current)?);
    }
    let reviews: Vec<_> = task
        .reviews
        .iter()
        .filter(|row| {
            freezes
                .iter()
                .any(|version| version.id == row.frozen_id && grants(version.revision).full())
        })
        .collect();
    let receipts: Vec<_> = task
        .receipts
        .iter()
        .filter(|row| grants(row.frozen.revision).full())
        .collect();
    let source = if read_source {
        encode(&task.source)?
    } else {
        json!({"specId":task.source.spec_id,"title":task.source.title,"version":task.source.version})
    };
    Ok(json!({"id":task.id,"version":task.version,"status":status,
        "source":source,"scope":current_access.full().then(|| task.current()), "rounds":rounds,
        "canRevise":source_available.is_none() && read_source,
        "currentReport":current_report,
        "blocked":source_available.map(|error| error.message).or_else(|| (!current_access.full()).then(|| "部分登记工程已不可访问".into())),
        "candidate":current_access.implement.then(|| json!({"path":Candidate::path(store.data_dir(), &task.current().candidate_key),
            "branch":Candidate::branch(&task.current().candidate_key),"created":candidate.is_some(),"missing":candidate_missing})),
        "frozen":frozen,"freezes":freezes,"evidence":evidence,"reviews":reviews,"receipts":receipts}))
}

pub(in crate::workbench) fn check_job_visibility(store: &mut Store, job: &JobRecord) -> Result<()> {
    if let Some(task_id) = job
        .agent_selection
        .as_ref()
        .and_then(|selection| selection["deliveryId"].as_str())
    {
        let task = load(store, task_id)?;
        let round = job
            .agent_selection
            .as_ref()
            .and_then(|selection| selection["deliveryRoundId"].as_str());
        if task
            .attempt(&job.request_id)
            .ok()
            .filter(|attempt| Some(attempt.id.as_str()) == round)
            .is_none_or(|attempt| !access(store, &task, attempt.revision).round(attempt.input.role))
        {
            return Err(conflict("原轮所关联的工程已不可访问"));
        }
    }
    Ok(())
}

pub(super) fn route(
    manager: &Arc<JobManager>,
    method: &str,
    route: &[&str],
    query: &BTreeMap<String, String>,
    bytes: &[u8],
    cancel: &Cancellation,
) -> Result<Value> {
    match (method, route) {
        ("GET", []) => {
            let mut store = jobs::lock_store(&manager.store)?;
            let mut items = Vec::new();
            for task in store.records::<Task>(TASK)?.into_iter().rev() {
                if query
                    .get("specId")
                    .is_none_or(|spec| spec == &task.source.spec_id)
                {
                    items.push(json!({"id":task.id,"specId":task.source.spec_id,"title":task.source.title,
                        "goal":access(&store, &task, task.current().revision).full().then(|| &task.current().draft.goal),"status":task_status(&store, &task)?,"createdAt":task.created_at}));
                }
            }
            items.sort_by(|a, b| b["createdAt"].as_str().cmp(&a["createdAt"].as_str()));
            Ok(json!(items))
        }
        ("GET", ["source", spec]) => {
            let (source, text) = source(&mut *jobs::lock_store(&manager.store)?, spec, cancel)?;
            Ok(json!({"source":source,"items":acceptance_items(&text)}))
        }
        ("POST", ["create", id]) => create(
            &mut *jobs::lock_store(&manager.store)?,
            id,
            decode(bytes)?,
            cancel,
        ),
        ("GET", [id]) => {
            let mut store = jobs::lock_store(&manager.store)?;
            let task = load(&mut store, id)?;
            if query
                .get("specId")
                .is_some_and(|spec| spec != &task.source.spec_id)
            {
                return Err(conflict("该 Bot 工程任务不属于当前 Spec"));
            }
            view(&mut store, &task, cancel)
        }
        ("GET", [id, "frozen", version]) => {
            let mut store = jobs::lock_store(&manager.store)?;
            let task = load(&mut store, id)?;
            if !task
                .freezes
                .iter()
                .any(|item| item.id == *version && access(&store, &task, item.revision).implement)
            {
                return Err(sources::missing("找不到当前可见的冻结差异"));
            }
            encode(
                store
                    .record::<Frozen>(FROZEN, version)?
                    .ok_or_else(|| sources::missing("冻结差异已缺失"))?,
            )
        }
        ("GET", [id, "evidence", evidence_id]) => {
            let mut store = jobs::lock_store(&manager.store)?;
            let task = load(&mut store, id)?;
            evidence::open(&mut store, &task, evidence_id)
        }
        ("GET", [id, "rounds", round]) => execution::round(manager, id, round, cancel),
        ("GET", [id, "requests", request]) => execution::preview(manager, id, request, cancel),
        ("POST", [id, "requests", request, "send"]) => {
            execution::send(manager, id, request, decode(bytes)?, cancel)
        }
        ("POST", [id, "requests", request, "reconcile"]) => {
            execution::reconcile(manager, id, request, false)
        }
        ("POST", [id, "requests", request, "stop"]) => {
            execution::reconcile(manager, id, request, true)
        }
        ("POST", [id]) => command(manager, id, decode(bytes)?, cancel),
        _ => Err(sources::missing("Bot 工程任务接口不存在")),
    }
}
