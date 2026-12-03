use super::{
    jobs::{self, JobManager, JobRecord},
    store::Store,
};
use crate::{
    error::{ErrorCode, Result, YssError},
    model::Sha256,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

mod archive;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Reclaim,
    Archive,
}

pub(super) enum Scope {
    Reclaim,
    Archive { before: String },
}

impl Scope {
    fn parse(action: Action, date: Option<&str>) -> Result<Self> {
        match (action, date) {
            (Action::Reclaim, None) => Ok(Self::Reclaim),
            (Action::Archive, Some(date)) if date.len() == 10 => {
                let before = format!("{date}T00:00:00Z");
                let cutoff = OffsetDateTime::parse(&before, &Rfc3339)
                    .map_err(|_| invalid("请使用有效的归档日期（YYYY-MM-DD）"))?;
                if cutoff > OffsetDateTime::now_utc() {
                    return Err(invalid("归档日期不能晚于今天（UTC）"));
                }
                Ok(Self::Archive { before })
            }
            (Action::Archive, _) => Err(invalid("请选择归档日期")),
            (Action::Reclaim, Some(_)) => Err(invalid("垃圾回收无需归档日期")),
        }
    }

    pub(super) fn cutoff(&self) -> Option<&str> {
        match self {
            Self::Reclaim => None,
            Self::Archive { before } => Some(before),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PreviewRequest {
    action: Action,
    before: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Preview {
    pub preview_digest: String,
    pub database_bytes: u64,
    pub free_page_bytes: u64,
    pub jobs: u64,
    pub events: u64,
    pub event_bytes: u64,
    pub blobs: u64,
    pub blob_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    action: Action,
    before: Option<String>,
    preview_digest: Sha256,
    archive_path: Option<String>,
    #[serde(default)]
    compact: bool,
    request_id: String,
}

pub(super) struct Removal<'a> {
    pub scope: &'a Scope,
    pub expected: &'a Sha256,
    pub archive: Option<ArchiveNotice<'a>>,
}

pub(super) struct ArchiveNotice<'a>(&'a archive::PublishedArchive);

impl ArchiveNotice<'_> {
    pub(super) fn revalidate(&self) -> Result<()> {
        self.0.revalidate()
    }

    pub(super) fn file(&self) -> (&std::path::Path, &str) {
        (&self.0.path, &self.0.sha256)
    }
}

pub(super) fn expired_preview() -> YssError {
    YssError::new(
        ErrorCode::ConcurrentChange,
        "可清理的数据已变化，请重新预览",
    )
    .context("httpStatus", 409)
}

fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}

pub(super) fn preview(
    manager: &JobManager,
    request: PreviewRequest,
    cancel: &crate::cancel::Cancellation,
) -> Result<Preview> {
    let scope = Scope::parse(request.action, request.before.as_deref())?;
    jobs::lock_store(&manager.store)?.storage_preview(&scope, cancel)
}

fn check_idle(store: &mut Store, current: Option<&str>) -> Result<()> {
    if store
        .active_jobs()?
        .iter()
        .any(|job| Some(job.id.as_str()) != current)
        || store.has_pending_finalizations()
        || super::agent::has_active_acceptance(store)?
    {
        return Err(YssError::new(
            ErrorCode::Locked,
            "有作业仍在运行或核对结果，请结束后再维护存储",
        ));
    }
    for kind in [jobs::GROK_CLEANUP_LEASE, "piCommandRecovery"] {
        if store.has_storage_records(kind)? {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "有成果接收或运行恢复尚未核对，请处理后再维护存储",
            ));
        }
    }
    Ok(())
}

fn require_work(plan: &Preview, scope: &Scope, compact: bool) -> Result<()> {
    let records = plan.events != 0 || plan.blobs != 0;
    if !records && (scope.cutoff().is_some() || !compact || plan.free_page_bytes == 0) {
        return Err(invalid("此次预览没有可移除的数据"));
    }
    Ok(())
}

pub(super) fn start(manager: Arc<JobManager>, request: Request) -> Result<JobRecord> {
    let scope = Scope::parse(request.action, request.before.as_deref())?;
    let target = match (scope.cutoff(), request.archive_path) {
        (Some(_), Some(path)) if std::path::Path::new(&path).is_absolute() => Some(path),
        (Some(_), _) => return Err(invalid("请填写日志归档的绝对路径")),
        (None, None) => None,
        (None, Some(_)) => return Err(invalid("垃圾回收无需归档路径")),
    };
    let compact = request.compact;
    let expected = request.preview_digest;
    let cache = manager.clone();
    manager.start_checked(
        "storageMaintenance".into(),
        if target.is_some() {
            "归档并清理旧日志"
        } else {
            "回收工作台存储"
        }
        .into(),
        request.request_id,
        target.iter().cloned().collect(),
        |store, _| check_idle(store, None),
        move |context, ()| {
            context.emit("progress", json!({"message":"正在重新核对存储维护范围"}))?;
            let plan = {
                let mut store = jobs::lock_store(&context.store)?;
                check_idle(&mut store, Some(&context.id))?;
                store.storage_preview(&scope, &context.cancel)?
            };
            if plan.preview_digest != expected.as_str() {
                return Err(expired_preview());
            }
            require_work(&plan, &scope, compact)?;

            let archive = if let (Some(cutoff), Some(path)) = (scope.cutoff(), target.as_deref()) {
                context.emit("progress", json!({"message":"正在写入并校验日志归档"}))?;
                Some(archive::write_archive(
                    path,
                    &context.id,
                    cutoff,
                    plan.events,
                    &context.cancel,
                    |after| jobs::lock_store(&context.store)?.storage_archive_batch(cutoff, after),
                )?)
            } else {
                None
            };
            let mut store = jobs::lock_store(&context.store)?;
            let result = (|| {
                context.cancel.check()?;
                check_idle(&mut store, Some(&context.id))?;
                if let Some(file) = &archive {
                    file.revalidate()?;
                }
                store.storage_remove(
                    Removal {
                        scope: &scope,
                        expected: &expected,
                        archive: archive.as_ref().map(ArchiveNotice),
                    },
                    &context.cancel,
                )
            })();
            let applied = result.map_err(|error| {
                if let Some(file) = &archive {
                    let message = if error.code == ErrorCode::RecoveryRequired {
                        format!(
                            "归档已保存至 {}，清理提交结果待核对。{}",
                            file.path.display(),
                            error.message
                        )
                    } else {
                        format!("归档已保存至 {}。{}", file.path.display(), error.message)
                    };
                    let mut error = error.context("archivePath", file.path.display());
                    error.message = message;
                    error
                } else {
                    error
                }
            })?;
            if archive.is_some()
                && let Ok(mut activities) = cache.activity_cache.lock()
            {
                *activities = Default::default();
            }

            require_work(&applied, &scope, compact)?;
            let after = store.storage_database_bytes().ok();
            let mut outcome = json!({
                "events":applied.events, "eventBytes":applied.event_bytes,
                "blobs":applied.blobs, "blobBytes":applied.blob_bytes,
                "beforeBytes":applied.database_bytes,
                "afterBytes":after, "compacted":false
            });
            if let Some(file) = &archive {
                outcome["archivePath"] = json!(file.path);
                outcome["archiveSha256"] = json!(file.sha256);
                outcome["archiveBytes"] = json!(file.bytes);
            }
            if compact {
                compact_database(&mut store, &context.cancel, &applied, &mut outcome)?;
            }
            Ok(outcome)
        },
    )
}

fn compact_database(
    store: &mut Store,
    cancel: &crate::cancel::Cancellation,
    applied: &Preview,
    outcome: &mut Value,
) -> Result<()> {
    match cancel.check().and_then(|()| store.compact_storage()) {
        Ok(bytes) => {
            outcome["compacted"] = json!(true);
            outcome["afterBytes"] = json!(bytes);
            Ok(())
        }
        Err(error) if applied.events != 0 || applied.blobs != 0 => {
            outcome["compactionError"] = json!(error);
            Ok(())
        }
        Err(error) => Err(error),
    }
}
