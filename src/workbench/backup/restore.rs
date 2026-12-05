use super::{
    BackupManifest, DATABASE_NAME, file_location, jobs, private_temp, reject_unbacked_recovery,
    verify_archive,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileIdentity, FileSnapshot, Root},
    model::{RelPath, Sha256},
    workbench::{
        checkout::{self, Repository},
        model::WorkbenchState,
        sources,
        sqlite::{CommitEffects, Database},
        storage_migration::{self, StorageState},
        store::{self, Store},
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewRequest {
    archive_path: String,
    #[serde(default)]
    archive_digest: Option<String>,
    #[serde(default)]
    target_path: Option<String>,
    #[serde(default)]
    mappings: Vec<Mapping>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RestoreRequest {
    archive_path: String,
    target_path: String,
    request_id: String,
    #[serde(default)]
    archive_digest: Option<String>,
    #[serde(default)]
    checked_digest: Option<String>,
    #[serde(default)]
    mappings: Vec<Mapping>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Mapping {
    project_id: String,
    root_path: String,
    #[serde(default)]
    verified: bool,
}

struct Stage {
    name: RelPath,
    root: Root,
}

impl Drop for Stage {
    fn drop(&mut self) {
        if self.root.revalidate().is_ok() {
            let _ = std::fs::remove_dir_all(&self.root.path);
        }
    }
}

struct Archive {
    stage: Stage,
    manifest: BackupManifest,
    state: WorkbenchState,
    digest: String,
}

fn fingerprint(value: &impl Serialize) -> Result<String> {
    let bytes =
        serde_json::to_vec(value).map_err(|_| sources::invalid("无法核对备份清单或目录"))?;
    Ok(Sha256::of(&bytes).as_str().to_owned())
}

impl Archive {
    fn read(path: &str, parent: &Root, cancel: &Cancellation) -> Result<Self> {
        let (source, file) = file_location(path)?;
        let (name, root) = private_temp(parent, ".yss-restore")?;
        let stage = Stage { name, root };
        let manifest = verify_archive(source.open_streamed(&file)?, Some(&stage.root), cancel)?;
        let digest = fingerprint(&manifest)?;
        let state = archive_database(&stage.root, false)?.load_archived_state(&stage.root)?;
        if state.revision != manifest.revision {
            return Err(sources::invalid("恢复状态版本与备份清单不一致"));
        }
        Ok(Self {
            stage,
            manifest,
            state,
            digest,
        })
    }

    fn check_digest(&self, expected: Option<&str>) -> Result<()> {
        if expected.is_some_and(|value| value != self.digest) {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "归档在预检后发生变化，请重新预检",
            )
            .at("archivePath"));
        }
        Ok(())
    }
}

fn archive_database(root: &Root, writable: bool) -> Result<Database> {
    let StorageState::Active(marker) = storage_migration::probe(&root.path)? else {
        return Err(sources::invalid("归档缺少有效的工作台存储标记"));
    };
    let name = RelPath::new(DATABASE_NAME)?;
    let db = if writable {
        let snapshot = marker.active_snapshot(root)?;
        Database::open_read_write(root, &name, &marker.identity(), &snapshot)?
    } else {
        Database::open_read_only(root, &name)?
    };
    if db.identity() != &marker.identity() {
        return Err(sources::invalid("归档数据库与存储标记不符"));
    }
    Ok(db)
}

struct Destination {
    parent: Root,
    name: RelPath,
    path: PathBuf,
    original: FileSnapshot,
}

impl Destination {
    fn read(path: &str) -> Result<Self> {
        let (parent, name) = file_location(path)?;
        let path = parent.path.join(name.as_str());
        store::reject_git(&path)?;
        let original = parent.inspect(&name)?;
        if original != FileSnapshot::Missing
            && (!matches!(original, FileSnapshot::Directory { .. })
                || !Root::open(&path)?.list(None)?.is_empty())
        {
            return Err(sources::invalid("恢复目标必须是新目录或空目录").at("targetPath"));
        }
        Ok(Self {
            parent,
            name,
            path,
            original,
        })
    }

    fn publish(&self, stage: &Stage) -> Result<()> {
        if self.original != FileSnapshot::Missing {
            if !Root::open(&self.path)?.list(None)?.is_empty() {
                return Err(
                    sources::invalid("目标目录在恢复前被占用，请选择新目录").at("targetPath")
                );
            }
            self.parent.remove(&self.name, &self.original)?;
        }
        self.parent
            .rename(&stage.name, &self.name, &FileSnapshot::Missing, false)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckedProject {
    project_id: String,
    root_path: String,
    identity: FileIdentity,
    commit: Option<String>,
    version_differs: bool,
}

fn check_mappings(
    archive: &Archive,
    destination: &Destination,
    mappings: &[Mapping],
    cancel: &Cancellation,
) -> Result<(String, Vec<CheckedProject>)> {
    let mapping: BTreeMap<_, _> = mappings
        .iter()
        .map(|item| (item.project_id.as_str(), item))
        .collect();
    if mapping.len() != mappings.len() || mapping.len() > archive.state.projects.len() {
        return Err(sources::invalid("请为归档中的每个工程核对一个本机目录").at("mappings"));
    }

    let mut physical = Vec::new();
    let mut paths = BTreeSet::new();
    let mut checked = Vec::new();
    for project in &archive.state.projects {
        cancel.check()?;
        let field = || format!("mappings.{}", project.id);
        let chosen = mapping
            .get(project.id.as_str())
            .ok_or_else(|| sources::invalid("缺少工程目录映射").at(field()))?;
        let root_path =
            crate::workbench::service::project_root(&chosen.root_path, &destination.path)
                .map_err(|error| error.at(field()))?;
        let root = Root::open(Path::new(&root_path)).map_err(|error| error.at(field()))?;
        if physical.contains(&root.identity) || !paths.insert(fs::alias_key(&root_path)) {
            return Err(sources::invalid("同一实际目录只能对应一个归档工程").at(field()));
        }
        physical.push(root.identity.clone());
        let original = archive
            .manifest
            .origin
            .as_ref()
            .and_then(|origin| origin.projects.get(&project.id));
        if let Some(expected) = original.and_then(|item| item.repository.as_ref()) {
            if checkout::repository(&root.path, "origin", cancel).as_ref() != Some(expected) {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "本机工程的仓库或仓内位置与归档不一致",
                )
                .at(field()));
            }
        } else if !chosen.verified {
            return Err(sources::invalid(
                "归档缺少可核对的仓库身份，请核对工程及主 Spec 位置后采用",
            )
            .at(field()));
        }
        let commit = checkout::head(&root.path, cancel);
        let version_differs = original
            .and_then(|value| value.commit.as_ref())
            .is_some_and(|value| Some(value) != commit.as_ref());
        checked.push(CheckedProject {
            project_id: project.id.clone(),
            root_path,
            identity: root.identity.clone(),
            commit,
            version_differs,
        });
    }
    let digest = fingerprint(&(
        &archive.digest,
        &destination.path,
        &destination.parent.identity,
        &destination.original,
        &checked,
    ))?;
    Ok((digest, checked))
}

pub fn preview(current: &Path, request: PreviewRequest, cancel: &Cancellation) -> Result<Value> {
    let archive = Archive::read(&request.archive_path, &Root::open(current)?, cancel)
        .map_err(|error| error.at("archivePath"))?;
    archive.check_digest(request.archive_digest.as_deref())?;
    let checked = if let Some(target) = &request.target_path {
        let destination = Destination::read(target).map_err(|error| error.at("targetPath"))?;
        let (digest, projects) = check_mappings(&archive, &destination, &request.mappings, cancel)?;
        Some(json!({"digest":digest,"projects":projects}))
    } else {
        None
    };
    let db = archive_database(&archive.stage.root, false)?;
    let lifecycle_counts = json!({
        "goals": db.count_records("lifecycleGoal")?,
        "reports": db.count_records("progressEvidence")?,
        "decisions": db.count_records("progressDecision")? + db.count_records("automaticProgressDecision")?,
    });
    let origin = &archive.manifest.origin;
    let projects: Vec<_> = archive.state.projects.iter().map(|project| {
        let checkout = origin.as_ref().and_then(|value| value.projects.get(&project.id));
        let repository: Option<&Repository> = checkout.and_then(|value| value.repository.as_ref());
        json!({
            "id":project.id, "name":project.name, "sourceRoot":project.root_path,
            "repository":repository, "commit":checkout.and_then(|value| value.commit.as_ref()),
            "suggestedRoot":Path::new(&project.root_path).is_absolute().then_some(&project.root_path),
            "specPaths":archive.state.specs.iter().filter(|spec|spec.project_id==project.id).map(|spec|&spec.source_path).collect::<Vec<_>>(),
        })
    }).collect();
    Ok(json!({
        "archiveDigest":archive.digest, "archiveVersion":archive.manifest.schema_version,
        "sourcePlatform":origin.as_ref().map(|value|&value.platform),
        "sourceVersion":origin.as_ref().map(|value|&value.version),
        "createdAt":archive.manifest.created_at, "revision":archive.manifest.revision,
        "specCount":archive.state.specs.len(), "confirmationCount":archive.state.confirmations.len(), "lifecycleCounts":lifecycle_counts,
        "projects":projects, "checked":checked
    }))
}

fn map_archive(
    archive: &Archive,
    destination: &Destination,
    request: &RestoreRequest,
    cancel: &Cancellation,
) -> Result<()> {
    archive.check_digest(request.archive_digest.as_deref())?;
    let Some(expected) = &request.checked_digest else {
        if !request.mappings.is_empty()
            || archive
                .manifest
                .origin
                .as_ref()
                .is_some_and(|origin| origin.platform != std::env::consts::OS)
        {
            return Err(sources::invalid("请先预检归档并核对工程目录"));
        }
        store::validate_state(&archive.state)?;
        if archive
            .state
            .projects
            .iter()
            .any(|project| destination.path.starts_with(&project.root_path))
        {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "恢复后的数据目录不能位于登记工程内",
            ));
        }
        return Ok(());
    };
    if request.archive_digest.is_none() {
        return Err(sources::invalid("请先预检归档并核对工程目录"));
    }
    let (observed, checked) = check_mappings(archive, destination, &request.mappings, cancel)?;
    if &observed != expected {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "目标目录或工程检出已变化，请重新核对目录",
        ));
    }
    let mut next = archive.state.clone();
    let paths: BTreeMap<_, _> = checked
        .into_iter()
        .map(|item| (item.project_id, item.root_path))
        .collect();
    for project in &mut next.projects {
        project.root_path.clone_from(&paths[&project.id]);
    }
    if next != archive.state {
        let mut db = archive_database(&archive.stage.root, true)?;
        let before = db.load_archived_state(&archive.stage.root)?;
        if before != archive.state {
            return Err(YssError::new(ErrorCode::ConcurrentChange, "暂存归档被修改"));
        }
        next.revision = before
            .revision
            .checked_add(1)
            .ok_or_else(|| sources::invalid("归档修订号已用尽"))?;
        db.commit_delta(
            &archive.stage.root,
            before.revision,
            &before,
            &next,
            &CommitEffects::default(),
        )?;
    }
    Ok(())
}

pub fn restore(manager: Arc<jobs::JobManager>, request: RestoreRequest) -> Result<jobs::JobRecord> {
    let destination =
        Destination::read(&request.target_path).map_err(|error| error.at("targetPath"))?;
    manager.start(
        "restore".into(),
        "恢复工作台备份".into(),
        request.request_id.clone(),
        vec![request.target_path.clone()],
        move |context| {
            context.emit("progress", json!({"message":"正在重新校验归档与目录"}))?;
            let archive =
                Archive::read(&request.archive_path, &destination.parent, &context.cancel)
                    .map_err(|error| error.at("archivePath"))?;
            map_archive(&archive, &destination, &request, &context.cancel)?;
            let revision = {
                let mut restored = Store::open(&archive.stage.root.path)?;
                reject_unbacked_recovery(&mut restored).map_err(|error| {
                    if error.code == ErrorCode::RecoveryRequired {
                        YssError::new(
                            ErrorCode::RecoveryRequired,
                            "备份含未决命令恢复记录，缺少对应暂存",
                        )
                    } else {
                        error
                    }
                })?;
                for kind in [jobs::GROK_CLEANUP_LEASE, jobs::IDLE_ACP_LEASE] {
                    if let Some((job_id, _)) =
                        restored.record_entries::<Value>(kind)?.into_iter().next()
                    {
                        return Err(YssError::new(
                            ErrorCode::RecoveryRequired,
                            "备份含待核实的 Agent ACP 进程收尾记录，请查看来源工作台",
                        )
                        .context("jobId", job_id));
                    }
                }
                for mut job in restored.records::<jobs::JobRecord>("job")? {
                    if !job.terminal() {
                        job.interrupt(None);
                        restored.put_record("job", &job.id, &job)?;
                    }
                }
                restored.state().revision
            };
            context.cancel.check()?;
            destination
                .publish(&archive.stage)
                .map_err(|error| error.at("targetPath"))?;
            Ok(json!({
                "dataDir":destination.path,"revision":revision,
                "nextCommand":["yss","workbench","--data-dir",destination.path.to_string_lossy()],
                "message":"恢复完成，可以用新数据目录打开工作台"
            }))
        },
    )
}
