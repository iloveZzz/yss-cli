use super::{
    ChangeSet, Desired, Operation, TransactionPhase, TransactionReport,
    journal::{self, Event, ExecutableReplacement, Identity, Plan, Record, ReplacementDirection},
    move_recorded_entry, required, status_root,
};
use crate::{
    cancel::Cancellation,
    codec,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root, empty::EmptyTarget},
    model::{FileDescriptor, MAX_ASSET, RelPath, RenderedTree, Sha256},
    progress::{Phase, report},
};
use std::{
    cell::Cell,
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

pub(super) struct Reservation<'a> {
    pub id: &'a str,
    pub digest: &'a Sha256,
    pub started: &'a Cell<bool>,
}

pub(super) type RecordPlan<'a> = dyn FnMut(&str, &Sha256) -> Result<()> + 'a;

pub fn apply(path: &Path, changes: ChangeSet, cancel: &Cancellation) -> Result<TransactionReport> {
    let mut operations = changes.operations;
    operations.push(changes.metadata);
    apply_operations(
        path,
        changes.root_identity,
        operations,
        changes.guards,
        false,
        None,
        cancel,
        &|| Ok(()),
        None,
        None,
    )
}

pub(crate) fn apply_scaffold(
    path: &Path,
    target: &EmptyTarget,
    mut tree: RenderedTree,
    cancel: &Cancellation,
) -> Result<TransactionReport> {
    let receipt = RelPath::new(super::SCAFFOLD_RECEIPT)?;
    let file = tree
        .files
        .remove(&receipt)
        .ok_or_else(|| required("缺少脚手架生成收据"))?;
    tree.directories.remove(&RelPath::new(".yss")?);
    let mut operations: Vec<_> = tree
        .directories
        .into_iter()
        .map(|path| Operation::CreateDir { path })
        .collect();
    operations.extend(
        tree.files
            .into_iter()
            .map(|(path, file)| Operation::Create { path, file }),
    );
    operations.push(Operation::Create {
        path: receipt,
        file,
    });
    apply_operations(
        path,
        target.baseline.identity.clone(),
        operations,
        target.baseline.metadata.clone(),
        false,
        Some(target),
        cancel,
        &|| Ok(()),
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn apply_operations(
    path: &Path,
    root_identity: crate::fs::RootIdentity,
    operations: Vec<Operation>,
    guards: BTreeMap<crate::model::RelPath, crate::fs::FileSnapshot>,
    business_files: bool,
    scaffold: Option<&EmptyTarget>,
    cancel: &Cancellation,
    validate: &dyn Fn() -> Result<()>,
    reserved: Option<Reservation<'_>>,
    record_plan: Option<&mut RecordPlan<'_>>,
) -> Result<TransactionReport> {
    cancel.check()?;
    #[cfg(not(windows))]
    if reserved.is_some() {
        return Err(required("Windows 命令事务须在原平台执行"));
    }
    let root = Root::open(path)?;
    preflight(
        &root,
        &root_identity,
        &operations,
        &guards,
        business_files,
        scaffold.is_some(),
        reserved.is_some(),
    )?;
    validate()?;
    if !status_root(&root)?.pending.is_empty() {
        return Err(required("存在未完成事务，请先 recover"));
    }
    let lock = fs::lock_checked(root, scaffold)?;
    let root = &lock.root;
    preflight(
        root,
        &root_identity,
        &operations,
        &guards,
        business_files,
        scaffold.is_some(),
        reserved.is_some(),
    )?;
    validate()?;
    if !status_root(root)?.pending.is_empty() {
        return Err(required("加锁后发现未完成事务"));
    }
    if let Some(target) = scaffold {
        target.recheck(path, &BTreeSet::from([".yss"]))?;
        if let Some(history) = &target.history {
            history.verify(root, None)?;
        } else if root.list(Some(&RelPath::new(".yss")?))? != ["lock"] {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "加锁后控制目录出现额外内容",
            ));
        }
    }
    let id = match &reserved {
        Some(ticket) => {
            journal::base(ticket.id)?;
            ticket.id.to_owned()
        }
        None => fs::unique_id()?,
    };
    let base = journal::base(&id)?;
    let mut objects = BTreeMap::new();
    let mut records = Vec::new();
    for operation in operations {
        cancel.check()?;
        let path = operation.path().clone();
        let before = operation.before();
        if let FileSnapshot::File { descriptor, .. } = &before {
            let checked = if reserved.is_some() {
                root.read_checked_single_link(&path, MAX_ASSET)?
            } else {
                root.read_checked(&path, MAX_ASSET)?
            };
            if checked.snapshot != before {
                return Err(
                    YssError::new(ErrorCode::ConcurrentChange, "准备前原文件改变").at(path),
                );
            }
            objects.insert(descriptor.sha256.clone(), checked.bytes);
        }
        let after = match operation {
            Operation::Create { file, .. } | Operation::Replace { file, .. } => {
                let descriptor = FileDescriptor::new(&file.bytes, fs::observable_mode(file.mode));
                objects.insert(descriptor.sha256.clone(), file.bytes);
                Desired::File { descriptor }
            }
            Operation::Delete { .. } => Desired::Missing,
            Operation::CreateDir { .. } => Desired::Directory,
        };
        records.push(Record {
            path,
            before,
            after,
        });
    }
    if objects.values().map(|b| b.len() as u64).sum::<u64>() > MAX_ASSET {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "事务内容超过累计大小限制",
        ));
    }
    let plan = Plan {
        format: "yss.transaction".into(),
        format_version: 1,
        root: root.identity.clone(),
        id: id.clone(),
        records,
        guards,
        business_files,
        command_writeback: reserved.is_some(),
        objects: objects
            .iter()
            .map(|(h, b)| (h.clone(), b.len() as u64))
            .collect(),
    };
    let plan_bytes = codec::encode_json(&plan)?;
    if plan_bytes.len() as u64 > crate::model::MAX_MANIFEST {
        return Err(YssError::new(
            ErrorCode::InvalidInput,
            "事务计划超过大小限制",
        ));
    }
    if reserved
        .as_ref()
        .is_some_and(|ticket| Sha256::of(&plan_bytes) != *ticket.digest)
    {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "事务计划与已登记的内容不一致，未写入工程",
        ));
    }
    let plan_digest = Sha256::of(&plan_bytes);
    if let Some(record_plan) = record_plan {
        cancel.check()?;
        record_plan(&id, &plan_digest)?;
    }
    let transactions = RelPath::new(".yss/transactions")?;
    if let Some(ticket) = &reserved {
        cancel.check()?;
        // From this point even a failed filesystem call could leave a
        // journal or control entry, so absence alone is not a proof.
        ticket.started.set(true);
    }
    if root.inspect(&transactions)? == FileSnapshot::Missing {
        root.create_dir(&transactions)?;
    }
    #[cfg(windows)]
    let directory = if reserved.is_some() {
        root.create_private_dir(&base)?
    } else {
        root.create_dir(&base)?
    };
    #[cfg(not(windows))]
    let directory = root.create_dir(&base)?;
    let mut private_files = BTreeSet::new();
    let mut private_directories = BTreeSet::new();
    for name in ["objects", "candidates", "backups", "restores"] {
        private_directories.insert(base.join(name)?);
    }
    for hash in objects.keys() {
        private_files.insert(journal::object(&id, hash)?);
    }
    for (index, record) in plan.records.iter().enumerate() {
        if record.after == Desired::Directory {
            private_directories.insert(journal::candidate(&id, index)?);
        } else {
            private_files.insert(journal::candidate(&id, index)?);
        }
        private_files.insert(journal::backup(&id, index)?);
        private_files.insert(journal::restore(&id, index)?);
    }
    let identity = Identity {
        format: "yss.transaction".into(),
        format_version: 1,
        id: id.clone(),
        root: root.identity.clone(),
        directory,
        plan_sha256: plan_digest,
        private_files,
        private_directories,
    };
    root.create_file(
        &base.join("identity.json")?,
        &codec::encode_json(&identity)?,
        0o600,
    )?;
    let preparation = (|| {
        root.create_file(&base.join("plan.json")?, &plan_bytes, 0o600)?;
        root.create_file(&base.join("journal.jsonl")?, b"", 0o600)?;
        let mut loaded = journal::load(root, &id, false)?;
        for name in ["objects", "candidates", "backups", "restores"] {
            loaded.own_dir(root, &base.join(name)?)?;
        }
        report(Phase::Prepare, 0, objects.len());
        for (index, (hash, bytes)) in objects.iter().enumerate() {
            cancel.check()?;
            let path = journal::object(&id, hash)?;
            let written = loaded.own_file(root, &path, bytes, 0o600)?;
            if written
                .descriptor()
                .is_none_or(|d| d.sha256 != *hash || d.size != bytes.len() as u64)
            {
                return Err(required("准备对象写入不完整"));
            }
            report(Phase::Prepare, index + 1, objects.len());
        }
        cancel.check()?;
        loaded.append(
            root,
            Event::Phase {
                phase: TransactionPhase::Prepared,
            },
        )?;
        Ok(loaded)
    })();
    let mut loaded = match preparation {
        Ok(loaded) => loaded,
        Err(error) => return failed(root, &id, error),
    };
    let execution = (|| {
        loaded.append(
            root,
            Event::Phase {
                phase: TransactionPhase::Applying,
            },
        )?;
        let count = loaded.plan.as_ref().unwrap().records.len();
        recheck_progress(root, &loaded, 0, reserved.is_some(), scaffold)?;
        report(Phase::Write, 0, count);
        for index in 0..count {
            cancel.check()?;
            validate()?;
            root.revalidate()?;
            if index + 1 == count {
                recheck_progress(root, &loaded, index, reserved.is_some(), scaffold)?;
            }
            apply_record(root, &mut loaded, index, cancel, reserved.is_some())?;
            report(Phase::Write, index + 1, count);
        }
        report(Phase::Verify, 0, count);
        recheck_progress(root, &loaded, count, reserved.is_some(), scaffold)?;
        cancel.check()?;
        validate()?;
        loaded.append(
            root,
            Event::Phase {
                phase: TransactionPhase::Committed,
            },
        )?;
        Ok(())
    })();
    if let Err(error) = execution {
        return failed(root, &id, error);
    }
    let count = loaded.plan.as_ref().unwrap().records.len();
    report(Phase::Cleanup, 0, 0);
    let clean = journal::cleanup(root, &mut loaded).unwrap_or(false);
    Ok(TransactionReport {
        id: Some(id),
        status: "committed".into(),
        operations: count,
        cleanup: if clean { "complete" } else { "pending" }.into(),
        dry_run: false,
    })
}
fn failed(root: &Root, id: &str, error: YssError) -> Result<TransactionReport> {
    report(Phase::Rollback, 0, 0);
    match super::recover::rollback(root, id, &Cancellation::new()) {
        Ok(report) if report.status == "committed" => {
            let mut error = error;
            error.message = format!("事务已提交但收尾失败：{}", error.message);
            Err(error
                .context("transaction", "committed")
                .context("rollback", "not-performed")
                .context("cleanup", "pending"))
        }
        Ok(report) => Err(error.context("rollback", report.status)),
        Err(rollback) => Err(required("操作失败且回滚未完成；保留现场供 recover 处理")
            .context("originalCode", format!("{:?}", error.code))
            .context("originalMessage", error.message)
            .context("originalPath", error.path.unwrap_or_default())
            .context("rollbackCode", format!("{:?}", rollback.code))
            .context("rollbackMessage", rollback.message)
            .context("rollbackPath", rollback.path.unwrap_or_default())),
    }
}
fn preflight(
    root: &Root,
    root_identity: &crate::fs::RootIdentity,
    operations: &[Operation],
    guards: &BTreeMap<RelPath, FileSnapshot>,
    business_files: bool,
    scaffold: bool,
    single_link: bool,
) -> Result<()> {
    if &root.identity != root_identity {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "事务根目录在规划后改变",
        ));
    }
    let metadata = if business_files {
        None
    } else {
        let operation = operations
            .last()
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "缺少最后提交的安装记录"))?;
        let path = operation.path().as_str();
        let valid_path = if scaffold {
            path == super::SCAFFOLD_RECEIPT
        } else {
            matches!(path, ".yss/project.json" | ".yss/tool.json")
        };
        if !valid_path
            || !matches!(
                operation,
                Operation::Create { .. } | Operation::Replace { .. }
            )
        {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "缺少最后提交的安装记录",
            ));
        }
        Some(path)
    };
    let mut tree = RenderedTree::default();
    for operation in operations {
        let path = operation.path();
        if scaffold
            && (!matches!(
                operation,
                Operation::Create { .. } | Operation::CreateDir { .. }
            ) || (metadata != Some(path.as_str()) && !super::scaffold_data_path(path)))
        {
            return Err(
                YssError::new(ErrorCode::UnsafePath, "原地脚手架只能新增工程内容").at(path),
            );
        }
        if (path.as_str().split('/').any(|part| part == ".git")
            || path.as_str().starts_with(".yss"))
            && metadata != Some(path.as_str())
        {
            return Err(
                YssError::new(ErrorCode::UnsafePath, "业务操作不可写 YSS 控制状态").at(path),
            );
        }
        match operation {
            Operation::CreateDir { .. } => {
                if !tree.directories.insert(path.clone()) {
                    return Err(YssError::new(ErrorCode::InvalidInput, "重复目录操作"));
                }
            }
            Operation::Create { file, .. } | Operation::Replace { file, .. } => {
                tree.insert(path.clone(), file.bytes.clone(), file.mode)?
            }
            Operation::Delete { .. } => tree.insert(path.clone(), Vec::new(), 0o644)?,
        }
        if matches!(operation,Operation::Replace {before,..}|Operation::Delete {before,..} if !matches!(before,FileSnapshot::File {..}))
        {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "替换或删除必须有原文件基线",
            ));
        }
        if root.inspect(path)? != operation.before() {
            return Err(YssError::new(ErrorCode::ConcurrentChange, "事务输入已改变").at(path));
        }
        if single_link
            && matches!(operation.before(), FileSnapshot::File { .. })
            && root.read_checked_single_link(path, MAX_ASSET)?.snapshot != operation.before()
        {
            return Err(YssError::new(ErrorCode::ConcurrentChange, "事务输入身份已改变").at(path));
        }
    }
    fs::validate_tree(&tree)?;
    for (path, expected) in guards {
        if !matches_checked(root, path, expected, single_link)? {
            return Err(YssError::new(ErrorCode::ConcurrentChange, "只读输入已改变").at(path));
        }
    }
    root.revalidate()
}
fn matches_checked(
    root: &Root,
    path: &RelPath,
    expected: &FileSnapshot,
    single_link: bool,
) -> Result<bool> {
    if &root.inspect(path)? != expected {
        return Ok(false);
    }
    if single_link && matches!(expected, FileSnapshot::File { .. }) {
        return Ok(root.read_checked_single_link(path, MAX_ASSET)?.snapshot == *expected);
    }
    Ok(true)
}
fn recheck_progress(
    root: &Root,
    loaded: &journal::Loaded,
    done: usize,
    single_link: bool,
    scaffold: Option<&EmptyTarget>,
) -> Result<()> {
    let plan = loaded
        .plan
        .as_ref()
        .ok_or_else(|| required("事务缺少计划"))?;
    for (index, record) in plan.records.iter().enumerate() {
        let expected = if index < done {
            loaded
                .events
                .iter()
                .rev()
                .find_map(|e| {
                    if let Event::Applied { index: i, snapshot } = e {
                        (*i == index).then_some(snapshot)
                    } else {
                        None
                    }
                })
                .ok_or_else(|| required("缺少已应用操作记录"))?
        } else {
            &record.before
        };
        if !matches_checked(
            root,
            &record.path,
            expected,
            single_link || scaffold.is_some(),
        )? {
            return Err(
                YssError::new(ErrorCode::ConcurrentChange, "事务执行期间文件改变").at(&record.path),
            );
        }
        if done == plan.records.len() {
            report(Phase::Verify, index + 1, done);
        }
    }
    if let Some(target) = scaffold {
        // A retry retains the verified rollback history alongside this journal.
        let expected: &[&str] = if done == plan.records.len() {
            &["lock", "scaffold.json", "transactions"]
        } else {
            &["lock", "transactions"]
        };
        if let Some(history) = &target.history {
            history.verify(root, Some(&plan.id))?;
        } else if root.list(Some(&RelPath::new(".yss/transactions")?))? != [plan.id.as_str()] {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "生成期间事务目录内容改变",
            ));
        }
        if root.list(Some(&RelPath::new(".yss")?))? != expected {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "生成期间控制目录内容改变",
            ));
        }
        journal::validate_private(root, loaded)?;
        let mut created = BTreeSet::from([".yss"]);
        for record in &plan.records[..done] {
            let name = record.path.as_str();
            if !name.contains('/') {
                created.insert(name);
            }
            if record.after == Desired::Directory {
                for child in root.list(Some(&record.path))? {
                    let path = record.path.join(&child)?;
                    if !plan.records[..done].iter().any(|r| r.path == path) {
                        return Err(YssError::new(
                            ErrorCode::ConcurrentChange,
                            "生成期间发现额外内容",
                        )
                        .at(path));
                    }
                }
            }
        }
        target.recheck(&root.path, &created)?;
    }
    let changed: BTreeSet<_> = plan.records.iter().map(|record| &record.path).collect();
    for (path, expected) in &plan.guards {
        if !changed.contains(path) && !matches_checked(root, path, expected, single_link)? {
            return Err(
                YssError::new(ErrorCode::ConcurrentChange, "只读输入在执行期间改变").at(path),
            );
        }
    }
    Ok(())
}
fn apply_record(
    root: &Root,
    loaded: &mut journal::Loaded,
    index: usize,
    cancel: &Cancellation,
    single_link: bool,
) -> Result<()> {
    let plan = loaded.plan.as_ref().unwrap();
    let record = &plan.records[index];
    let path = record.path.clone();
    let before = record.before.clone();
    let after = record.after.clone();
    let id = plan.id.clone();
    loaded.append(root, Event::Intent { index })?;
    let candidate = journal::candidate(&id, index)?;
    let prepared = if let Desired::File { descriptor } = &after {
        let bytes = root
            .read_checked(&journal::object(&id, &descriptor.sha256)?, MAX_ASSET)?
            .bytes;
        if Sha256::of(&bytes) != descriptor.sha256 {
            return Err(required("候选对象摘要改变"));
        }
        let snapshot = loaded.own_file(root, &candidate, &bytes, descriptor.mode)?;
        if !after.matches(&snapshot) {
            return Err(required("候选文件写入不完整"));
        }
        snapshot
    } else if after == Desired::Directory {
        loaded.own_dir(root, &candidate)?
    } else {
        FileSnapshot::Missing
    };
    cancel.check()?;
    if root.inspect(&path)? != before {
        return Err(YssError::new(ErrorCode::ConcurrentChange, "发布前基线改变").at(path));
    }
    if single_link
        && matches!(before, FileSnapshot::File { .. })
        && root.read_checked_single_link(&path, MAX_ASSET)?.snapshot != before
    {
        return Err(YssError::new(ErrorCode::ConcurrentChange, "发布前文件身份改变").at(path));
    }
    if before != FileSnapshot::Missing {
        if after == Desired::Missing || fs::platform::REPLACE_REQUIRES_BACKUP {
            let backup = journal::backup(&id, index)?;
            if fs::platform::REPLACE_REQUIRES_BACKUP && after != Desired::Missing {
                loaded.append(
                    root,
                    Event::ExecutableReplacement {
                        index,
                        step: ExecutableReplacement {
                            direction: ReplacementDirection::Apply,
                            target: path.clone(),
                            retained: backup.clone(),
                            candidate: candidate.clone(),
                            before: before.clone(),
                            after: prepared.clone(),
                        },
                    },
                )?;
            }
            move_recorded_entry(root, &path, &backup, &before, single_link)?;
            if root.inspect(&backup)? != before {
                return Err(required("移出的原文件与基线不一致"));
            }
            loaded.append(root, Event::BackedUp { index })?;
            if after != Desired::Missing {
                loaded.append(root, Event::Publishing { index })?;
                move_recorded_entry(root, &candidate, &path, &prepared, single_link)?;
            }
        } else {
            root.exchange(&candidate, &path, &before)?;
            if root.inspect(&candidate)? != before {
                return Err(required("交换后的原文件与基线不一致"));
            }
        }
    } else {
        move_recorded_entry(root, &candidate, &path, &prepared, single_link)?;
    }
    let actual = root.inspect(&path)?;
    if !after.matches(&actual) {
        return Err(required("发布后校验失败").at(&path));
    }
    loaded.append(
        root,
        Event::Applied {
            index,
            snapshot: actual,
        },
    )
}
