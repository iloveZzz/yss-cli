use super::{
    Desired, TransactionPhase, TransactionReport, TransactionStatus,
    journal::{self, Event, ExecutableReplacement, Loaded, ReplacementDirection},
    required, status_root,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root, RootIdentity},
    model::{MAX_ASSET, RelPath, Sha256},
};
use std::{collections::BTreeMap, path::Path};

#[derive(PartialEq, Eq)]
struct RecoverySnapshot {
    root: RootIdentity,
    directory: FileSnapshot,
    records: BTreeMap<String, journal::RecordSnapshot>,
}

fn capture_recovery_snapshot(root: &Root) -> Result<RecoverySnapshot> {
    let path = RelPath::new(".yss/transactions")?;
    let directory = root.inspect(&path)?;
    let mut records = BTreeMap::new();
    if directory != FileSnapshot::Missing {
        for id in root.list(Some(&path))? {
            records.insert(id.clone(), journal::record_snapshot(root, &id)?);
        }
    }
    root.revalidate()?;
    Ok(RecoverySnapshot {
        root: root.identity.clone(),
        directory,
        records,
    })
}

fn inspect_recovery(root: &Root) -> Result<(TransactionStatus, RecoverySnapshot)> {
    let before = capture_recovery_snapshot(root)?;
    let status = status_root(root)?;
    if before != capture_recovery_snapshot(root)? {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "检查期间事务材料改变",
        ));
    }
    Ok((status, before))
}

fn recheck_after_lock(root: &Root, before: &RecoverySnapshot) -> Result<TransactionStatus> {
    let (current, after) = inspect_recovery(root)?;
    if &after != before {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "加锁后事务材料改变",
        ));
    }
    Ok(current)
}

fn preview(root: &Root, status: &TransactionStatus) -> Result<TransactionReport> {
    let id = status.pending.first().cloned();
    let operations = if let Some(id) = &id {
        let loaded = journal::load(root, id, true)?;
        preflight(root, &loaded)?;
        loaded.plan.as_ref().map_or(0, |p| p.records.len())
    } else {
        0
    };
    Ok(TransactionReport {
        status: if id.is_some() {
            "would-rollback"
        } else {
            "unchanged"
        }
        .into(),
        id,
        operations,
        cleanup: "unchanged".into(),
        dry_run: true,
        retained_rollbacks: status.retained_rollbacks.clone(),
    })
}

pub fn recover(path: &Path, dry_run: bool, cancel: &Cancellation) -> Result<TransactionReport> {
    recover_inner(path, dry_run, cancel, None)
}

type Review<'a> = dyn Fn(&TransactionReport) -> Result<()> + 'a;

pub(crate) fn recover_reviewed(
    path: &Path,
    cancel: &Cancellation,
    verify: &Review<'_>,
) -> Result<TransactionReport> {
    recover_inner(path, false, cancel, Some(verify))
}

fn recover_inner(
    path: &Path,
    dry_run: bool,
    cancel: &Cancellation,
    verify: Option<&Review<'_>>,
) -> Result<TransactionReport> {
    cancel.check()?;
    let root = Root::open(path)?;
    let (status, before) = inspect_recovery(&root)?;
    let mut report = preview(&root, &status)?;
    if dry_run {
        return Ok(report);
    }
    if status.transactions.len() == status.retained_history.len() {
        if let Some(verify) = verify {
            verify(&report)?;
        }
        report.dry_run = false;
        return Ok(report);
    }
    let lock = if verify.is_some() {
        fs::lock_existing(root)?
    } else {
        fs::lock_checked(root, None)?
    };
    let current = recheck_after_lock(&lock.root, &before)?;
    if let Some(verify) = verify {
        // Verify the full worker fingerprint under the lock. Never repeat
        // transaction selection between the reviewed report and the write.
        verify(&report)?;
        lock.root.revalidate()?;
    }
    cancel.check()?;
    if let Some(id) = &report.id {
        let mut result = rollback(&lock.root, id, cancel)?;
        result.retained_rollbacks = current.retained_rollbacks;
        return Ok(result);
    }
    let mut complete = true;
    for id in current.cleanup_pending {
        cancel.check()?;
        let mut loaded = journal::load(&lock.root, &id, false)?;
        complete &= journal::cleanup(&lock.root, &mut loaded)?;
    }
    report.cleanup = if complete { "complete" } else { "pending" }.into();
    report.dry_run = false;
    Ok(report)
}

fn before_matches(expected: &FileSnapshot, current: &FileSnapshot) -> bool {
    match (expected, current) {
        (FileSnapshot::Missing, FileSnapshot::Missing) => true,
        (FileSnapshot::File { descriptor: a, .. }, FileSnapshot::File { descriptor: b, .. }) => {
            a == b
        }
        _ => false,
    }
}
fn after_matches(loaded: &Loaded, index: usize, current: &FileSnapshot) -> bool {
    let record = &loaded.plan.as_ref().unwrap().records[index];
    if !record.after.matches(current) {
        return false;
    }
    if !loaded
        .events
        .iter()
        .any(|e| matches!(e,Event::Intent {index:i} if *i == index))
    {
        return false;
    }
    if record.after == Desired::Missing {
        return false;
    }
    let candidate = journal::candidate(&loaded.identity.id, index).unwrap();
    loaded
        .owned
        .get(&candidate)
        .is_some_and(|s| s.identity() == current.identity())
        || loaded.events.iter().any(
            |e| matches!(e,Event::Applied {index:i,snapshot} if *i==index && snapshot == current),
        )
}
fn gap_matches(root: &Root, loaded: &Loaded, index: usize, current: &FileSnapshot) -> Result<bool> {
    if *current != FileSnapshot::Missing {
        return Ok(false);
    }
    let record = &loaded.plan.as_ref().unwrap().records[index];
    if record.before == FileSnapshot::Missing {
        return Ok(false);
    }
    if !loaded
        .events
        .iter()
        .any(|e| matches!(e,Event::Intent {index:i} if *i == index))
    {
        return Ok(false);
    }
    if root.inspect(&journal::backup(&loaded.identity.id, index)?)? == record.before {
        return Ok(true);
    }
    for event in loaded.events.iter().rev() {
        if let Event::ExecutableReplacement { index: i, step } = event
            && *i == index
            && matches!(step.direction, ReplacementDirection::Rollback)
            && root.inspect(&step.retained)? == step.before
            && root.inspect(&step.candidate)? == step.after
        {
            return Ok(true);
        }
    }
    Ok(false)
}
fn preflight(root: &Root, loaded: &Loaded) -> Result<()> {
    if loaded.phase.terminal() {
        return Ok(());
    }
    if let Some(plan) = &loaded.plan {
        for (index, record) in plan.records.iter().enumerate() {
            let current = root.inspect(&record.path)?;
            if record.after == Desired::Directory
                && matches!(current, FileSnapshot::Directory { .. })
            {
                let prefix = format!("{}/", record.path);
                let children: std::collections::BTreeSet<_> = plan
                    .records
                    .iter()
                    .filter_map(|r| r.path.as_str().strip_prefix(&prefix)?.split('/').next())
                    .collect();
                if root
                    .list(Some(&record.path))?
                    .iter()
                    .any(|p| !children.contains(p.as_str()))
                {
                    return Err(YssError::new(
                        ErrorCode::Conflict,
                        "待恢复目录含不属于本事务的内容",
                    )
                    .at(&record.path));
                }
            }
            if loaded.phase == TransactionPhase::Preparing
                || loaded.phase == TransactionPhase::Prepared
            {
                if !before_matches(&record.before, &current) {
                    return Err(required("未应用事务的业务文件已改变").at(&record.path));
                }
            } else if !before_matches(&record.before, &current)
                && !after_matches(loaded, index, &current)
                && !gap_matches(root, loaded, index, &current)?
            {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "恢复前发现既不是 before 也不是 after 的文件；未写入任何恢复内容",
                )
                .at(&record.path));
            }
        }
    }
    root.revalidate()
}
pub(super) fn rollback(root: &Root, id: &str, cancel: &Cancellation) -> Result<TransactionReport> {
    let mut loaded = journal::load(root, id, true)?;
    preflight(root, &loaded)?;
    let count = loaded.plan.as_ref().map_or(0, |p| p.records.len());
    if loaded.phase.terminal() {
        return Ok(TransactionReport {
            id: Some(id.into()),
            status: if loaded.phase == TransactionPhase::Committed {
                "committed"
            } else {
                "rolled-back"
            }
            .into(),
            operations: count,
            cleanup: "unchanged".into(),
            dry_run: false,
            retained_rollbacks: BTreeMap::new(),
        });
    }
    if loaded.phase == TransactionPhase::Preparing {
        loaded.append(
            root,
            Event::Phase {
                phase: TransactionPhase::RolledBack,
            },
        )?;
    } else {
        loaded.append(
            root,
            Event::Phase {
                phase: TransactionPhase::RollingBack,
            },
        )?;
        for index in (0..count).rev() {
            cancel.check()?;
            restore_record(root, &mut loaded, index)?;
        }
        for record in &loaded.plan.as_ref().unwrap().records {
            if !before_matches(&record.before, &root.inspect(&record.path)?) {
                return Err(required("最终回滚核验发现漂移").at(&record.path));
            }
        }
        loaded.append(
            root,
            Event::Phase {
                phase: TransactionPhase::RolledBack,
            },
        )?;
    }
    let complete = journal::cleanup(root, &mut loaded)?;
    Ok(TransactionReport {
        id: Some(id.into()),
        status: "rolled-back".into(),
        operations: count,
        cleanup: if complete { "complete" } else { "pending" }.into(),
        dry_run: false,
        retained_rollbacks: BTreeMap::new(),
    })
}
fn restore_record(root: &Root, loaded: &mut Loaded, index: usize) -> Result<()> {
    let record = &loaded.plan.as_ref().unwrap().records[index];
    let path = record.path.clone();
    let before = record.before.clone();
    let id = loaded.identity.id.clone();
    let command_writeback = loaded.command_writeback();
    let current = root.inspect(&path)?;
    if before_matches(&before, &current) {
        return Ok(());
    }
    if !after_matches(loaded, index, &current) && !gap_matches(root, loaded, index, &current)? {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "恢复期间文件再次改变，保留进度",
        )
        .at(path));
    }
    loaded.append(root, Event::Restoring { index })?;
    if before == FileSnapshot::Missing {
        super::remove_recorded_entry(root, &path, &current, command_writeback)?;
    } else {
        let descriptor = before
            .descriptor()
            .ok_or_else(|| required("原文件描述符缺失"))?;
        let backup = journal::backup(&id, index)?;
        let candidate = journal::candidate(&id, index)?;
        let restore = journal::restore(&id, index)?;
        let (source, source_snapshot) = if root.inspect(&backup)? == before {
            (backup.clone(), before.clone())
        } else if root.inspect(&candidate)? == before {
            (candidate.clone(), before.clone())
        } else {
            let bytes = root
                .read_checked(&journal::object(&id, &descriptor.sha256)?, MAX_ASSET)?
                .bytes;
            if Sha256::of(&bytes) != descriptor.sha256 {
                return Err(required("回滚内容对象摘要不一致"));
            }
            let restored = match root.inspect(&restore)? {
                FileSnapshot::Missing => {
                    loaded.own_file(root, &restore, &bytes, descriptor.mode)?
                }
                snapshot
                    if before_matches(&before, &snapshot)
                        && (!command_writeback
                            || loaded.owned.get(&restore).and_then(FileSnapshot::identity)
                                == snapshot.identity()) =>
                {
                    snapshot
                }
                _ => return Err(required("恢复候选文件被改变")),
            };
            (restore, restored)
        };
        if current == FileSnapshot::Missing {
            super::move_recorded_entry(root, &source, &path, &source_snapshot, command_writeback)?;
        } else if fs::platform::REPLACE_REQUIRES_BACKUP {
            // Keep the currently installed file in a recorded private slot before publishing the original.
            let moved = if source == candidate {
                backup
            } else {
                candidate
            };
            if root.inspect(&moved)? != FileSnapshot::Missing {
                return Err(required("回滚备份槽已占用"));
            }
            loaded.append(
                root,
                Event::ExecutableReplacement {
                    index,
                    step: ExecutableReplacement {
                        direction: ReplacementDirection::Rollback,
                        target: path.clone(),
                        retained: moved.clone(),
                        candidate: source.clone(),
                        before: current.clone(),
                        after: source_snapshot.clone(),
                    },
                },
            )?;
            super::move_recorded_entry(root, &path, &moved, &current, command_writeback)?;
            super::move_recorded_entry(root, &source, &path, &source_snapshot, command_writeback)?;
        } else {
            root.exchange(&source, &path, &current)?;
        }
    }
    let restored = root.inspect(&path)?;
    if !before_matches(&before, &restored) {
        return Err(required("回滚后内容校验失败").at(path));
    }
    loaded.append(
        root,
        Event::Restored {
            index,
            snapshot: restored,
        },
    )
}
