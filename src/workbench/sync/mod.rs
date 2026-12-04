mod git;
pub(super) mod projection;
mod records;

use super::{
    checkout::Repository,
    jobs,
    model::{ProjectRecord, Snapshot, SpecView, Stage, WorkbenchState},
    progress::{self, ConfirmationInput},
    service, sources,
    sqlite::{CommitEffects, RecordWrite},
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs,
    model::{RelPath, Sha256},
};
use projection::{Conflict, SyncProjection};
use records::{Entry, Export, Kind, Ledger, Resolution, SharedSpec};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

const BINDING: &str = "lifecycleSyncBinding";
const DEVICE: &str = "lifecycleSyncDevice";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    remote: String,
    branch: String,
    repository: Repository,
    local_path: String,
    stable_id: Option<String>,
    head: Option<String>,
    last_read_at: Option<String>,
    base: Option<SharedSpec>,
    attempt: Option<Attempt>,
    published: Option<Publication>,
    goal_diverged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Attempt {
    commit: String,
    shared: SharedSpec,
    token: String,
    count: usize,
    held: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Publication {
    token: String,
    version: String,
    count: usize,
    held: usize,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Request {
    Configure {
        remote: String,
        branch: String,
    },
    Pull,
    Preview,
    Publish {
        token: String,
    },
    Resolve {
        token: String,
        selected: String,
        source: String,
    },
    AdoptSharedGoal,
}

fn write(kind: &str, id: &str, value: &impl Serialize) -> Result<RecordWrite> {
    Ok(RecordWrite {
        kind: kind.into(),
        id: id.into(),
        payload: Some(
            serde_json::to_string(value).map_err(|_| sources::invalid("同步记录无法保存"))?,
        ),
    })
}

fn fingerprint(value: &impl Serialize) -> String {
    Sha256::of(&serde_json::to_vec(value).expect("sync records serialize"))
        .as_str()
        .to_owned()
}

fn changed(message: &str) -> YssError {
    YssError::new(ErrorCode::ConcurrentChange, message).context("httpStatus", 409)
}

type OperationKey = (PathBuf, String);
static OPERATIONS: OnceLock<Mutex<BTreeSet<OperationKey>>> = OnceLock::new();

pub(super) struct Operation(OperationKey);
impl Operation {
    pub(super) fn start(path: &Path, id: &str) -> Result<Self> {
        let key = (path.to_owned(), id.into());
        let active = OPERATIONS.get_or_init(Default::default);
        if !active
            .lock()
            .map_err(|_| sources::invalid("同步状态暂不可用"))?
            .insert(key.clone())
        {
            return Err(changed("该 Spec 的同步操作正在进行，请稍后查看结果"));
        }
        Ok(Self(key))
    }
}
impl Drop for Operation {
    fn drop(&mut self) {
        if let Ok(mut active) = OPERATIONS.get_or_init(Default::default).lock() {
            active.remove(&self.0);
        }
    }
}

fn registered<'a>(
    state: &'a WorkbenchState,
    id: &str,
) -> Result<(&'a super::model::SpecRecord, &'a ProjectRecord)> {
    let spec = sources::spec(state, id)?;
    let project = sources::project(state, &spec.project_id)?;
    Ok((spec, project))
}

fn active_project(state: &WorkbenchState, id: &str) -> Result<ProjectRecord> {
    let (spec, project) = registered(state, id)?;
    if !spec.active || !project.active {
        return Err(sources::invalid("请先恢复工程和 Spec，再同步生命周期"));
    }
    Ok(project.clone())
}

fn source_path(repo: &Repository, spec_path: &str) -> Result<String> {
    if repo.subpath.is_empty() {
        return Ok(RelPath::new(spec_path)?.to_string());
    }
    Ok(RelPath::new(format!("{}/{spec_path}", repo.subpath))?.to_string())
}

fn configure(
    store: &mut Store,
    id: &str,
    remote: &str,
    branch: &str,
    cancel: &Cancellation,
) -> Result<Value> {
    let project = active_project(store.state(), id)?;
    sources::read_source(store.state(), id)?;
    let target = git::Target::read(Path::new(&project.root_path), remote, branch, cancel)?;
    if let Some(old) = store.record::<Binding>(BINDING, id)? {
        if old.repository != target.repository || old.branch != branch {
            return Err(changed("此 Spec 已绑定同步仓库及分支，请核对原绑定"));
        }
        if old.remote != remote && old.attempt.is_some() {
            return Err(changed("请先拉取并核对上次发布结果"));
        }
        store.put_record(
            BINDING,
            id,
            &Binding {
                remote: remote.into(),
                ..old
            },
        )?;
        return view(store, id, cancel);
    }
    if store.record::<String>(DEVICE, "installation")?.is_none() {
        store.put_record(DEVICE, "installation", &fs::unique_id()?)?;
    }
    let (spec, _) = registered(store.state(), id)?;
    let binding = Binding {
        remote: remote.into(),
        branch: branch.into(),
        repository: target.repository.clone(),
        local_path: source_path(&target.repository, &spec.source_path)?,
        stable_id: None,
        head: None,
        last_read_at: None,
        base: None,
        attempt: None,
        published: None,
        goal_diverged: false,
    };
    store.put_record(BINDING, id, &binding)?;
    view(store, id, cancel)
}

fn binding(store: &mut Store, id: &str) -> Result<Binding> {
    store
        .record(BINDING, id)?
        .ok_or_else(|| sources::invalid("请先配置生命周期同步分支"))
}

fn verified_target(
    store: &Store,
    id: &str,
    binding: &Binding,
    cancel: &Cancellation,
) -> Result<git::Target> {
    let project = active_project(store.state(), id)?;
    let target = git::Target::read(
        Path::new(&project.root_path),
        &binding.remote,
        &binding.branch,
        cancel,
    )?;
    if target.repository != binding.repository {
        return Err(changed(
            "工程当前 Git 远端与原同步绑定不同，请还原并核对仓库配置",
        ));
    }
    Ok(target)
}

struct Local {
    snapshot: Snapshot,
    device: String,
    project_keys: BTreeMap<String, String>,
    repositories: BTreeMap<String, Repository>,
    resolutions: Vec<Resolution>,
    path: String,
    selection: String,
    projection: SyncProjection,
}

impl Local {
    fn read(store: &mut Store, id: &str, binding: &Binding, cancel: &Cancellation) -> Result<Self> {
        let salt: String = store
            .record(DEVICE, "installation")?
            .ok_or_else(|| sources::invalid("本机同步标识缺失，请核对工作台数据目录"))?;
        let device = format!(
            "{}-{}",
            std::env::consts::OS,
            &fingerprint(&(salt, store.data_dir().to_string_lossy()))[..8]
        );
        let snapshot = service::snapshot_for_spec(store, id, cancel)?;
        let spec = &snapshot
            .specs
            .iter()
            .find(|spec| spec.record.id == id)
            .ok_or_else(|| sources::missing("Spec 不存在"))?
            .record;
        let projection = store
            .record(projection::PROJECTION_KIND, id)?
            .unwrap_or_else(|| SyncProjection {
                spec_id: id.into(),
                ..Default::default()
            });
        let paths = snapshot
            .progress_records
            .goals
            .iter()
            .flat_map(|goal| {
                goal.goal
                    .participants
                    .iter()
                    .map(|item| item.project_id.as_str())
            })
            .chain([spec.project_id.as_str()])
            .collect::<BTreeSet<_>>();
        let mut project_keys = BTreeMap::new();
        let mut repositories = BTreeMap::new();
        for project in store
            .state()
            .projects
            .iter()
            .filter(|item| paths.contains(item.id.as_str()))
        {
            let repo = if project.id == spec.project_id {
                Some(binding.repository.clone())
            } else {
                git::repository(Path::new(&project.root_path), "origin", cancel).ok()
            };
            if let Some(repo) = repo {
                let key = records::project_key(&repo);
                project_keys.insert(project.id.clone(), key.clone());
                repositories.insert(key, repo);
            }
        }
        let path = source_path(&binding.repository, &spec.source_path)?;
        let selection = fingerprint(&(&binding.repository, &path, id));
        let resolutions: Vec<Resolution> = store.records(records::resolution_kind())?;
        let resolutions = resolutions
            .into_iter()
            .filter(|resolution| resolution.spec_id == id)
            .collect();
        Ok(Self {
            snapshot,
            device,
            project_keys,
            repositories,
            resolutions,
            path,
            selection,
            projection,
        })
    }

    fn spec(&self, id: &str) -> &SpecView {
        self.snapshot
            .specs
            .iter()
            .find(|spec| spec.record.id == id)
            .expect("scoped snapshot")
    }

    fn export(&self, id: &str, stable: &str) -> Result<Export> {
        records::export(
            &self.snapshot.progress_records,
            self.spec(id),
            records::Source {
                stable_id: stable,
                path: &self.path,
                device: &self.device,
            },
            &self.project_keys,
            &self.repositories,
            self.resolutions.clone(),
        )
    }

    fn contains_source(&self, repo: &Repository, path: &str) -> bool {
        let Some(spec) = self.snapshot.specs.first() else {
            return false;
        };
        let Some(project) = self
            .snapshot
            .projects
            .iter()
            .find(|item| item.record.id == spec.record.project_id)
        else {
            return false;
        };
        let relative = if repo.subpath.is_empty() {
            Some(path)
        } else {
            path.strip_prefix(&repo.subpath)
                .and_then(|path| path.strip_prefix('/'))
        };
        relative
            .and_then(|relative| RelPath::new(relative).ok())
            .and_then(|relative| {
                fs::Root::open(Path::new(&project.record.root_path))
                    .ok()?
                    .source_metadata(&relative)
                    .ok()
            })
            .is_some_and(|metadata| metadata.is_file())
    }
}

fn select<'a>(
    ledger: &'a Ledger,
    local: &Local,
    binding: &Binding,
) -> Result<(String, Option<&'a SharedSpec>)> {
    if let Some(stable) = &binding.stable_id {
        let remote = ledger.specs.get(stable);
        if binding.base.is_some() && remote.is_none() {
            return Err(changed(
                "同步分支缺少已共享的 Spec，请核对版本或联系仓库维护人",
            ));
        }
        return Ok((stable.clone(), remote));
    }
    let exact = ledger
        .specs
        .iter()
        .filter(|(_, entry)| entry.path == local.path)
        .collect::<Vec<_>>();
    if exact.len() > 1 {
        return Err(changed(
            "共享分支中有多份 Spec 使用同一主文件路径，请核对共享登记",
        ));
    }
    let historical = ledger
        .specs
        .iter()
        .filter(|(_, entry)| {
            entry.path != local.path
                && (entry.matches_path(&local.path) || entry.matches_path(&binding.local_path))
                && !local.contains_source(&binding.repository, &entry.path)
        })
        .collect::<Vec<_>>();
    if historical.is_empty() {
        return Ok(exact.first().map_or_else(
            || (local.selection.clone(), None),
            |(stable, entry)| ((*stable).clone(), Some(*entry)),
        ));
    }

    // A path can denote a new Spec in the current checkout and the original one in an older checkout.
    let digest = local
        .snapshot
        .specs
        .first()
        .and_then(|spec| spec.content.artifact_digest.as_deref());
    let mut verified = exact.into_iter().chain(historical).filter(|(_, entry)| {
        digest.is_some_and(|digest| {
            entry.records.values().any(|record| {
                record.kind == Kind::Goal && record.record["specDigest"].as_str() == Some(digest)
            })
        })
    });
    if let Some((stable, entry)) = verified.next()
        && verified.next().is_none()
    {
        return Ok((stable.clone(), Some(entry)));
    }
    Err(changed(
        "此路径与已共享 Spec 的历史位置重叠，请先核对主文件及当前共享路径",
    ))
}

fn assert_unique(store: &mut Store, id: &str, binding: &Binding, stable: &str) -> Result<()> {
    if store
        .record_entries::<Binding>(BINDING)?
        .into_iter()
        .any(|(other, same)| {
            other != id
                && same.branch == binding.branch
                && same.repository == binding.repository
                && same.stable_id.as_deref() == Some(stable)
        })
    {
        return Err(changed(
            "本机已有一份 Spec 绑定此共享身份，请打开原登记继续",
        ));
    }
    Ok(())
}

fn target_state(binding: &Binding, id: &str, local: &Local, draft: &Export) -> Value {
    let base = binding.base.as_ref();
    let known = base.map(|item| &item.records);
    let pending = draft
        .spec
        .records
        .iter()
        .filter(|(key, _)| known.is_none_or(|rows| !rows.contains_key(*key)));
    let visible = |row: &&Entry| !matches!(row.kind, Kind::Round | Kind::LateReport);
    let pending = pending
        .map(|(_, value)| value)
        .filter(visible)
        .map(Entry::info)
        .collect::<Vec<_>>();
    let shared = known
        .into_iter()
        .flat_map(|rows| rows.values())
        .filter(visible)
        .map(Entry::info)
        .collect::<Vec<_>>();
    let conflicts = local
        .projection
        .conflicts
        .iter()
        .filter_map(|conflict| conflict_view(conflict, id, local, binding, draft))
        .collect::<Vec<_>>();
    let mapping = local
        .project_keys
        .iter()
        .filter_map(|(id, key)| {
            let project = local
                .snapshot
                .projects
                .iter()
                .find(|project| &project.record.id == id)?;
            let repo = local.repositories.get(key)?;
            Some(
                json!({"projectId":id, "name":project.record.name, "path":project.record.root_path,
            "repository":repo.identity,"subpath":repo.subpath}),
            )
        })
        .collect::<Vec<_>>();
    let local_goal =
        progress::goal(&local.snapshot.progress_records, id).map(|goal| &goal.goal_version);
    json!({
        "configured": true, "remote": binding.remote, "branch": binding.branch, "repository": binding.repository.identity,
        "path": local.path, "sharedPath": base.map(|item| &item.path), "stableId": binding.stable_id,
        "head": binding.head, "lastReadAt": binding.last_read_at, "hasRead": binding.last_read_at.is_some(),
        "publication": binding.published, "unknown": binding.attempt.as_ref().map(|item| &item.commit),
        "pending":pending, "shared":shared, "held":draft.held, "conflicts":conflicts, "mapping":mapping,
        "goalDiverged":binding.goal_diverged, "localGoal":local_goal,
        "sharedGoal":base.and_then(|item| item.current_goal.as_ref()),
    })
}

fn view(store: &mut Store, id: &str, cancel: &Cancellation) -> Result<Value> {
    let Some(binding) = store.record::<Binding>(BINDING, id)? else {
        let (spec, project) = registered(store.state(), id)?;
        return Ok(
            json!({"configured":false, "path":spec.source_path, "project":project.name,
            "rootPath":project.root_path, "remote":"origin", "branch":"yss/workbench-lifecycle"}),
        );
    };
    let local = Local::read(store, id, &binding, cancel)?;
    let stable = binding.stable_id.as_deref().unwrap_or(&local.selection);
    let export = local.export(id, stable)?;
    Ok(target_state(&binding, id, &local, &export))
}

fn candidates<'a>(
    conflict: &Conflict,
    binding: &'a Binding,
    draft: &'a Export,
) -> Option<(&'a Entry, &'a Entry)> {
    let key = |id| format!("progressDecision:{id}");
    let lookup = |id| {
        let key = key(id);
        binding
            .base
            .as_ref()
            .and_then(|base| base.records.get(&key))
            .or_else(|| draft.spec.records.get(&key))
    };
    Some((lookup(&conflict.local)?, lookup(&conflict.remote)?))
}

fn conflict_view(
    conflict: &Conflict,
    id: &str,
    local: &Local,
    binding: &Binding,
    draft: &Export,
) -> Option<Value> {
    let (left, right) = candidates(conflict, binding, draft)?;
    let context = &local.snapshot.progress_records;
    let current =
        progress::goal(context, id).filter(|goal| goal.goal_version == conflict.goal_version);
    let digest = current.map(|goal| {
        let effective = projection::effective_decisions(context, local.spec(id));
        projection::portable_basis(
            effective.as_ref().unwrap_or(context),
            local.spec(id),
            goal,
            conflict.stage,
        )
    });
    let usable = digest.is_some() && left.basis == digest && right.basis == digest;
    let token = fingerprint(&(conflict, left, right, &binding.head, &digest));
    Some(
        json!({"token":token, "stage":conflict.stage, "scope":conflict.scope,
        "goalVersion":conflict.goal_version, "local":left.info(), "remote":right.info(),
        "canResolve":usable, "reason":if usable { "" } else { "证据已变化或当前检出缺少适用证据，请复核原范围和版本" }}),
    )
}

fn ensure_history(base: Option<&SharedSpec>, current: Option<&SharedSpec>) -> Result<()> {
    if let Some(base) = base {
        let current =
            current.ok_or_else(|| changed("共享分支已失去先前读取的记录，请核对远端版本"))?;
        if base
            .records
            .iter()
            .any(|(key, row)| current.records.get(key).is_none_or(|item| item != row))
        {
            return Err(changed("共享分支中的原记录缺失或同一记录身份包含不同内容"));
        }
    }
    Ok(())
}

fn mapping(
    store: &Store,
    main: &ProjectRecord,
    shared: &SharedSpec,
    binding: &Binding,
    cancel: &Cancellation,
) -> Result<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    for (key, repo) in &shared.projects {
        if repo == &binding.repository {
            result.insert(key.clone(), main.id.clone());
            continue;
        }
        let matches = store
            .state()
            .projects
            .iter()
            .filter(|project| {
                project.active
                    && project.id != main.id
                    && git::repository(Path::new(&project.root_path), "origin", cancel)
                        .ok()
                        .as_ref()
                        == Some(repo)
            })
            .collect::<Vec<_>>();
        let [project] = matches.as_slice() else {
            return Err(sources::invalid(if matches.is_empty() {
                "请先登记该参与工程的检出，再拉取"
            } else {
                "本机存在多个相同仓库的参与工程，请保留一份可用于同步的登记"
            })
            .context("repository", &repo.identity));
        };
        result.insert(key.clone(), project.id.clone());
    }
    Ok(result)
}

type DecisionRange = (String, Stage, String);

fn latest_decisions<'a>(
    entries: impl Iterator<Item = &'a Entry>,
) -> BTreeMap<DecisionRange, (&'a Entry, progress::DecisionRecord)> {
    let mut latest = BTreeMap::new();
    for entry in entries.filter(|entry| entry.kind == Kind::ManualDecision) {
        let Some(decision) = entry.decision() else {
            continue;
        };
        let input = &decision.confirmation;
        let range = (input.goal_version.clone(), input.stage, input.scope.clone());
        if latest.get(&range).is_none_or(|(_, old)| {
            progress::decision_order(old) < progress::decision_order(&decision)
        }) {
            latest.insert(range, (entry, decision));
        }
    }
    latest
}

fn detect_conflicts(
    projection: &mut SyncProjection,
    local: &SharedSpec,
    shared: &SharedSpec,
    base: Option<&SharedSpec>,
) {
    projection.conflicts.retain(|item| {
        !projection.superseded.contains(&item.local)
            || !projection.superseded.contains(&item.remote)
    });
    let is_new = |key: &str, entry: &Entry| {
        !base.is_some_and(|item| item.records.contains_key(key))
            && !projection.superseded.contains(&entry.id)
    };
    let local_latest = latest_decisions(local.records.iter().filter_map(|(key, entry)| {
        (is_new(key, entry) && !shared.records.contains_key(key)).then_some(entry)
    }));
    let remote_latest = latest_decisions(
        shared
            .records
            .values()
            .filter(|entry| !projection.superseded.contains(&entry.id)),
    );
    for ((goal_version, stage, scope), (own, left)) in local_latest {
        let Some((incoming, right)) =
            remote_latest.get(&(goal_version.clone(), stage, scope.clone()))
        else {
            continue;
        };
        let same_range = |item: &Conflict| {
            item.goal_version == goal_version && item.stage == stage && item.scope == scope
        };
        let key = incoming.key();
        if !projection.conflicts.iter().any(same_range)
            && (!is_new(&key, incoming) || local.records.contains_key(&key))
        {
            continue;
        }
        projection.conflicts.retain(|item| !same_range(item));
        let same_basis = own
            .basis
            .as_ref()
            .is_some_and(|basis| incoming.basis.as_ref() == Some(basis))
            || own.basis.is_none()
                && incoming.basis.is_none()
                && (left.stage_evidence_digest.is_some()
                    && left.stage_evidence_digest == right.stage_evidence_digest
                    || left.confirmation.evidence_digest == right.confirmation.evidence_digest);
        if same_basis && projection::opposing(&left, right) {
            projection.conflicts.push(Conflict {
                goal_version,
                stage,
                scope,
                local: own.id.clone(),
                remote: incoming.id.clone(),
            });
        }
    }
}

fn reconcile(
    store: &mut Store,
    id: &str,
    binding: &mut Binding,
    local: &Local,
    draft: &Export,
    shared: &SharedSpec,
    cancel: &Cancellation,
) -> Result<CommitEffects> {
    let mut effects = CommitEffects::default();
    let mut projected = local.projection.clone();
    let main = active_project(store.state(), id)?;
    let import = mapping(store, &main, shared, binding, cancel)?;
    for (key, entry) in &shared.records {
        let write = entry.import(id, &import)?;
        if let Some(old) = store.record::<Value>(&write.kind, &write.id)? {
            let incoming: Value =
                serde_json::from_str(write.payload.as_deref().unwrap_or_default())
                    .map_err(|_| sources::invalid("同步记录无法读取"))?;
            let same = old == incoming
                || draft
                    .spec
                    .records
                    .get(key)
                    .is_some_and(|local| local.same_fact(entry));
            if !same {
                return Err(changed("同一记录身份包含不同内容，已保留本机记录")
                    .context("recordId", &entry.id));
            }
        } else {
            match entry.kind {
                Kind::Report => {
                    projected
                        .imported_reports
                        .insert(entry.id.clone(), entry.needs_local_evidence);
                }
                Kind::ManualDecision | Kind::AutomaticDecision => {
                    projected
                        .imported_decisions
                        .insert(entry.id.clone(), entry.basis.clone());
                }
                _ => {}
            }
            effects.records.push(write);
        }
        if entry.kind == Kind::Resolution {
            let resolution: Resolution = serde_json::from_value(entry.record.clone())
                .map_err(|_| sources::invalid("冲突处理记录无效"))?;
            projected
                .superseded
                .extend([resolution.local, resolution.remote]);
        }
    }
    detect_conflicts(&mut projected, &draft.spec, shared, binding.base.as_ref());
    let current =
        progress::goal(&local.snapshot.progress_records, id).map(|goal| &goal.goal_version);
    let last = binding
        .base
        .as_ref()
        .and_then(|base| base.current_goal.as_ref());
    let remote = shared.current_goal.as_ref();
    binding.goal_diverged = current.is_some()
        && current != remote
        && (binding.goal_diverged || current != last && last != remote);
    if !binding.goal_diverged
        && current != remote
        && (current.is_none() || current == last)
        && let Some(version) = remote
    {
        effects.records.push(records::selection(id, version));
    }
    effects
        .records
        .push(write(projection::PROJECTION_KIND, id, &projected)?);
    Ok(effects)
}

struct RemoteSnapshot {
    head: Option<String>,
    ledger: Ledger,
}

fn read_remote(remote: &git::Remote<'_>, repo: &str) -> Result<RemoteSnapshot> {
    match remote.read()? {
        Some((head, bytes)) => Ok(RemoteSnapshot {
            head: Some(head),
            ledger: Ledger::decode(&bytes, repo)?,
        }),
        None => Ok(RemoteSnapshot {
            head: None,
            ledger: Ledger::new(repo),
        }),
    }
}

fn pull(
    store: &Arc<Mutex<Store>>,
    id: &str,
    mut binding: Binding,
    head: Option<String>,
    ledger: Ledger,
    cancel: &Cancellation,
) -> Result<Value> {
    let mut store = jobs::lock_store(store)?;
    let local = Local::read(&mut store, id, &binding, cancel)?;
    let (stable, shared) = select(&ledger, &local, &binding)?;
    ensure_history(binding.base.as_ref(), shared)?;
    assert_unique(&mut store, id, &binding, &stable)?;
    let draft = local.export(id, &stable)?;
    let effects = match shared {
        Some(shared) => reconcile(&mut store, id, &mut binding, &local, &draft, shared, cancel)?,
        None => CommitEffects::default(),
    };
    if let Some(attempt) = binding.attempt.take() {
        let present = shared.is_some_and(|record| {
            (attempt.count > 0 || record.current_goal == attempt.shared.current_goal)
                && attempt
                    .shared
                    .records
                    .iter()
                    .all(|(key, value)| record.records.get(key) == Some(value))
                && record.matches_path(&attempt.shared.path)
        }) || head.as_deref() == Some(attempt.commit.as_str());
        if present {
            binding.published = Some(Publication {
                token: attempt.token,
                version: attempt.commit,
                count: attempt.count,
                held: attempt.held,
            });
        }
    }
    binding.stable_id = shared.map(|_| stable);
    binding.head = head;
    binding.base = shared.cloned();
    binding.last_read_at = Some(sources::now());
    let mut effects = effects;
    effects.records.push(write(BINDING, id, &binding)?);
    store.write_extensions(&effects)?;
    view(&mut store, id, cancel)
}

struct Plan {
    stable: String,
    local_path: String,
    shared: SharedSpec,
    bytes: Vec<u8>,
    token: String,
    screen: Value,
    count: usize,
    held: usize,
}

fn plan(
    store: &mut Store,
    id: &str,
    binding: &Binding,
    head: Option<&str>,
    mut ledger: Ledger,
    cancel: &Cancellation,
) -> Result<Plan> {
    if binding.attempt.is_some() {
        return Err(changed("上次发布结果待核对，请先拉取共享分支"));
    }
    if binding.goal_diverged {
        return Err(changed("两端分别更改了当前目标，请先核对采用的目标"));
    }
    let local = Local::read(store, id, binding, cancel)?;
    let (stable, remote) = select(&ledger, &local, binding)?;
    assert_unique(store, id, binding, &stable)?;
    ensure_history(binding.base.as_ref(), remote)?;
    if head != binding.head.as_deref() {
        return Err(changed(
            "共享版本已变化，请先拉取并核对，两端本机记录可继续保留",
        ));
    }
    if progress::goal(&local.snapshot.progress_records, id).is_some_and(|goal| {
        records::ambiguous_projects(goal, &local.spec(id).record.project_id, &local.project_keys)
    }) {
        return Err(changed(
            "本轮多个工程登记指向同一仓库位置，请核对参与工程后再发布",
        ));
    }
    let draft = local.export(id, &stable)?;
    if draft.selected_held {
        return Err(sources::invalid(
            "本轮目标含未绑定工程或本机内容，请核对目标材料后重试",
        ));
    }
    let mut shared = remote
        .cloned()
        .unwrap_or_else(|| SharedSpec::new(&local.path));
    let mut path_changed = false;
    if shared.path != local.path && binding.local_path != local.path {
        if ledger
            .specs
            .iter()
            .any(|(key, entry)| key != &stable && entry.path == local.path)
        {
            return Err(changed(
                "更新后的主文件路径已由另一份共享 Spec 使用，请核对本机登记",
            ));
        }
        if binding
            .base
            .as_ref()
            .is_some_and(|base| base.path != shared.path && !shared.matches_path(&local.path))
        {
            return Err(changed("两端的主 Spec 路径均已更改，请核对本机登记"));
        }
        shared.aliases.insert(shared.path.clone());
        shared.path.clone_from(&local.path);
        path_changed = true;
    }
    shared.projects.extend(draft.spec.projects.clone());
    let mut held = draft.held.clone();
    let mut additions = Vec::new();
    for (key, entry) in &draft.spec.records {
        if let Some(old) = shared.records.get(key) {
            if !old.same_fact(entry) {
                return Err(changed("同一共享记录身份包含不同内容，请核对原记录")
                    .context("recordId", &entry.id));
            }
            continue;
        }
        if let Some(decision) = entry.decision()
            && local.projection.conflicts.iter().any(|conflict| {
                conflict.goal_version == decision.confirmation.goal_version
                    && conflict.scope == decision.confirmation.scope
                    && (conflict.stage == decision.confirmation.stage
                        || decision.confirmation.stage == Stage::Delivery)
            })
        {
            held.push(json!({"id":entry.id, "kind":entry.kind, "reason":"决定待处理"}));
            continue;
        }
        if !matches!(entry.kind, Kind::Round | Kind::LateReport) {
            additions.push(entry.info());
        }
        shared.records.insert(key.clone(), entry.clone());
    }
    let selected_changed =
        draft.spec.current_goal.is_some() && draft.spec.current_goal != shared.current_goal;
    if selected_changed {
        shared.current_goal = draft.spec.current_goal;
    }
    let count = additions.len();
    let withheld = held.len();
    let can_publish = count > 0
        || path_changed
        || selected_changed
        || remote.is_some_and(|old| old.records.len() != shared.records.len());
    ledger.specs.insert(stable.clone(), shared.clone());
    let bytes = ledger.encode()?;
    let token = fingerprint(&(
        id,
        &binding.repository,
        &binding.branch,
        head,
        Sha256::of(&bytes).as_str(),
    ));
    let screen = json!({"token":token,"head":head,"stableId":stable,"canPublish":can_publish,
        "repository":binding.repository.identity,"branch":binding.branch,"path":shared.path,
        "records":additions,"held":held,"count":count,"pathChanged":path_changed,"selectedChanged":selected_changed,
        "selectedGoal":shared.current_goal});
    Ok(Plan {
        stable,
        local_path: local.path,
        shared,
        bytes,
        token,
        screen,
        count,
        held: withheld,
    })
}

fn publish(
    store: &Arc<Mutex<Store>>,
    id: &str,
    mut binding: Binding,
    token: &str,
    remote: &git::Remote<'_>,
    snapshot: RemoteSnapshot,
    cancel: &Cancellation,
) -> Result<Value> {
    let RemoteSnapshot { head, ledger } = snapshot;
    let plan = plan(
        &mut *jobs::lock_store(store)?,
        id,
        &binding,
        head.as_deref(),
        ledger,
        cancel,
    )?;
    if token != plan.token {
        return Err(changed("待发布记录或已核对版本发生变化，请重新预览"));
    }
    if plan.screen["canPublish"] != true {
        return Err(sources::invalid("当前没有可发布的记录"));
    }
    let commit = remote.prepare(&plan.bytes, head.as_deref())?;
    binding.attempt = Some(Attempt {
        commit: commit.clone(),
        shared: plan.shared.clone(),
        token: plan.token.clone(),
        count: plan.count,
        held: plan.held,
    });
    jobs::lock_store(store)?.put_record(BINDING, id, &binding)?;
    let outcome = remote.push(&commit, head.as_deref());
    let mut store = jobs::lock_store(store)?;
    match outcome {
        git::PushResult::Shared => {
            binding.attempt = None;
            binding.head = Some(commit.clone());
            binding.last_read_at = Some(sources::now());
            binding.stable_id = Some(plan.stable);
            binding.local_path = plan.local_path;
            binding.base = Some(plan.shared);
            binding.published = Some(Publication {
                token: plan.token,
                version: commit,
                count: plan.count,
                held: plan.held,
            });
            store.put_record(BINDING, id, &binding)?;
            view(&mut store, id, cancel)
        }
        git::PushResult::Changed | git::PushResult::Denied => {
            binding.attempt = None;
            store.put_record(BINDING, id, &binding)?;
            if matches!(outcome, git::PushResult::Changed) {
                Err(changed("远端分支在发布时变化，请先拉取，待发布记录已保留"))
            } else {
                Err(
                    sources::invalid("远端拒绝写入，请核对仓库和分支写权限，待发布记录已保留")
                        .context("httpStatus", 403),
                )
            }
        }
        git::PushResult::Unknown => Err(YssError::new(
            ErrorCode::Network,
            "发布结果待核对，请先拉取以确认远端是否已收录",
        )
        .context("publishUnknown", true)),
    }
}

fn resolve(
    store: &mut Store,
    id: &str,
    token: &str,
    selected: &str,
    source: &str,
    cancel: &Cancellation,
) -> Result<Value> {
    active_project(store.state(), id)?;
    if records::unsafe_text(source) {
        return Err(sources::invalid("确认出处应使用可共享的名称或引用").at("source"));
    }
    let binding = binding(store, id)?;
    let mut local = Local::read(store, id, &binding, cancel)?;
    let stable = binding.stable_id.as_deref().unwrap_or(&local.selection);
    let draft = local.export(id, stable)?;
    let conflict = local
        .projection
        .conflicts
        .iter()
        .find(|item| {
            conflict_view(item, id, &local, &binding, &draft)
                .is_some_and(|view| view["token"] == token && view["canResolve"] == true)
        })
        .cloned()
        .ok_or_else(|| changed("原决定或现用证据已变化，请重新比较"))?;
    let (left, right) = candidates(&conflict, &binding, &draft).expect("compared candidates");
    let selected = [left, right]
        .into_iter()
        .find(|record| record.id == selected)
        .ok_or_else(|| sources::invalid("请选择两条原决定中的一条"))?;
    let selected_decision = selected
        .decision()
        .ok_or_else(|| sources::invalid("原决定格式无效"))?;
    local.projection.conflicts.retain(|item| item != &conflict);
    local
        .projection
        .superseded
        .extend([conflict.local.clone(), conflict.remote.clone()]);
    let snapshot = &local.snapshot;
    let mut records = snapshot.progress_records.clone();
    records.shared.retain(|item| item.spec_id != id);
    records.shared.push(local.projection.clone());
    let context = progress::project(snapshot, &records);
    let evidence_digest = context
        .get(id)
        .ok_or_else(|| sources::invalid("当前生命周期不可用"))?
        .evidence_digest
        .clone();
    let mut effects = progress::prepare_confirmation(
        snapshot,
        &records,
        ConfirmationInput {
            spec_id: id.into(),
            goal_version: conflict.goal_version.clone(),
            stage: conflict.stage,
            scope: conflict.scope,
            evidence_digest,
            source: source.into(),
            decision: selected_decision.confirmation.decision,
            acceptance_refs: Vec::new(),
            expected_remote_version: None,
            shared_reason: None,
        },
        &sources::now(),
    )?;
    let new = effects
        .records
        .iter()
        .find(|write| write.kind == "progressDecision")
        .ok_or_else(|| sources::invalid("采用决定未生成"))?
        .id
        .clone();
    let resolution = Resolution {
        id: fingerprint(&(&conflict.local, &conflict.remote, &new)),
        spec_id: id.into(),
        goal_version: conflict.goal_version,
        local: conflict.local,
        remote: conflict.remote,
        selected: selected.id.clone(),
        decision: new,
    };
    effects.records.push(write(
        records::resolution_kind(),
        &resolution.id,
        &resolution,
    )?);
    effects
        .records
        .push(write(projection::PROJECTION_KIND, id, &local.projection)?);
    store.write_extensions(&effects)?;
    view(store, id, cancel)
}

pub(super) fn execute(
    store: &Arc<Mutex<Store>>,
    id: &str,
    request: Request,
    cancel: &Cancellation,
) -> Result<Value> {
    let path = jobs::lock_store(store)?.data_dir().to_owned();
    let _operation = Operation::start(&path, id)?;
    if super::issue_lifecycle::uses_issue(&mut *jobs::lock_store(store)?, id)? {
        return Err(changed(
            "本轮已关联远程工单，Git 分支同步记录可在历史中查阅",
        ));
    }
    match request {
        Request::Configure { remote, branch } => {
            return configure(&mut *jobs::lock_store(store)?, id, &remote, &branch, cancel);
        }
        Request::AdoptSharedGoal => {
            let mut store = jobs::lock_store(store)?;
            active_project(store.state(), id)?;
            let mut binding = binding(&mut store, id)?;
            let version = binding
                .base
                .as_ref()
                .and_then(|base| base.current_goal.as_ref())
                .filter(|_| binding.goal_diverged)
                .ok_or_else(|| sources::invalid("当前没有待核对的共享目标"))?;
            binding.goal_diverged = false;
            store.write_extensions(&CommitEffects {
                records: vec![
                    records::selection(id, version),
                    write(BINDING, id, &binding)?,
                ],
                ..Default::default()
            })?;
            return view(&mut store, id, cancel);
        }
        _ => {}
    }
    let (binding, target) = {
        let mut store = jobs::lock_store(store)?;
        let binding = binding(&mut store, id)?;
        if let Request::Publish { token } = &request
            && binding
                .published
                .as_ref()
                .is_some_and(|old| old.token == *token)
        {
            return view(&mut store, id, cancel);
        }
        let target = verified_target(&store, id, &binding, cancel)?;
        (binding, target)
    };
    let remote = git::Remote::new(&path, &target, cancel)?;
    if let Request::Resolve {
        token,
        selected,
        source,
    } = request
    {
        if remote.head()? != binding.head {
            return Err(changed("共享版本已变化，请拉取后重新比较原决定"));
        }
        return resolve(
            &mut *jobs::lock_store(store)?,
            id,
            &token,
            &selected,
            &source,
            cancel,
        );
    }
    let snapshot = read_remote(&remote, &target.repository.identity)?;
    match request {
        Request::Pull => pull(store, id, binding, snapshot.head, snapshot.ledger, cancel),
        Request::Preview => Ok(plan(
            &mut *jobs::lock_store(store)?,
            id,
            &binding,
            snapshot.head.as_deref(),
            snapshot.ledger,
            cancel,
        )?
        .screen),
        Request::Publish { token } => {
            publish(store, id, binding, &token, &remote, snapshot, cancel)
        }
        _ => unreachable!("local sync requests are handled before transport"),
    }
}

pub(super) fn status(store: &Arc<Mutex<Store>>, id: &str, cancel: &Cancellation) -> Result<Value> {
    status_round(store, id, None, cancel)
}

pub(super) fn status_round(
    store: &Arc<Mutex<Store>>,
    id: &str,
    round: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    let mut store = jobs::lock_store(store)?;
    if let Some(archived) = super::issue_lifecycle::archived_git(&mut store, id, round)? {
        return Ok(archived);
    }
    if round.is_some() {
        return Err(sources::missing("本机尚未留存该轮的 Git 同步记录"));
    }
    view(&mut store, id, cancel)
}
