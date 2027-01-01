//! A detached rollback can never be replayed against the new root. Retain it
//! only as evidence of a creation which was fully undone and then committed
//! by an independent, identical attempt. Transaction IDs have no time order.
use super::{
    Desired, Event, Loaded, PRIVATE_DIRECTORIES, Plan, RecordSnapshot, TransactionPhase, base,
    candidate, check_snapshot, object, required,
};
use crate::{
    codec,
    error::{ErrorCode, Result, YssError},
    fs::{FileSnapshot, Root},
    model::{MAX_MANIFEST, RelPath, Sha256},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    slice::Iter,
};

#[derive(Default)]
pub(in crate::transaction) struct InstallHistory {
    committed: BTreeMap<Sha256, (String, RecordSnapshot)>,
    rolled_back: BTreeMap<String, (Sha256, RecordSnapshot)>,
}

impl InstallHistory {
    pub(super) fn observe(
        &mut self,
        loaded: &Loaded,
        snapshot: &RecordSnapshot,
        bound: bool,
    ) -> Result<()> {
        let detached_rollback = !bound && loaded.phase == TransactionPhase::RolledBack;
        if !detached_rollback && loaded.phase != TransactionPhase::Committed {
            return Ok(());
        }
        let id = &loaded.identity.id;
        let Some(plan) = loaded.plan.as_ref().filter(|p| initial_install(p)) else {
            if detached_rollback {
                return Err(required("迁移后的回滚记录不属于纯新增的项目安装").at(base(id)?));
            }
            return Ok(());
        };
        // A committed transaction can be valid in its own right without
        // providing enough evidence to vouch for a different transaction.
        if snapshot.entries != ["identity.json", "journal.jsonl", "plan.json"]
            || !complete_creation(loaded, plan)?
        {
            if detached_rollback {
                return Err(required("迁移后的项目安装缺少完整的还原或清理证据").at(base(id)?));
            }
            return Ok(());
        }
        // Format, version and operation kind were checked by read_record and
        // initial_install. Keep the original root, including its volume.
        let key = Sha256::of(&codec::encode_json(&(
            &plan.root,
            &plan.records,
            &plan.guards,
            &plan.objects,
        ))?);
        if detached_rollback {
            self.rolled_back.insert(id.clone(), (key, snapshot.clone()));
        } else {
            self.committed
                .entry(key)
                .or_insert_with(|| (id.clone(), snapshot.clone()));
        }
        Ok(())
    }

    pub(in crate::transaction) fn resolve(self, root: &Root) -> Result<BTreeMap<String, String>> {
        let mut pairs = BTreeMap::new();
        let mut checked = BTreeSet::new();
        for (id, (key, snapshot)) in self.rolled_back {
            let Some((retry, proof)) = self.committed.get(&key) else {
                return Err(
                    required("迁移后的回滚记录缺少同一原目录、同一计划的完整提交记录")
                        .at(base(&id)?)
                        .context(
                            "hint",
                            "请从原目录或备份核对完整的事务历史，勿删除或改写锁、收据与事务日志。",
                        ),
                );
            };
            verify_evidence(root, &id, &snapshot)?;
            if checked.insert(retry) {
                verify_evidence(root, retry, proof)?;
            }
            pairs.insert(id, retry.clone());
        }
        Ok(pairs)
    }
}

fn verify_evidence(root: &Root, id: &str, snapshot: &RecordSnapshot) -> Result<()> {
    for (path, expected) in &snapshot.metadata {
        if root.read_checked_single_link(path, MAX_MANIFEST)?.snapshot != *expected {
            return Err(
                YssError::new(ErrorCode::ConcurrentChange, "核对安装历史时事务记录改变").at(path),
            );
        }
    }
    check_snapshot(root, id, snapshot)
}

fn initial_install(plan: &Plan) -> bool {
    !plan.business_files
        && !plan.command_writeback
        && plan
            .records
            .last()
            .is_some_and(|r| r.path.as_str() == ".yss/project.json")
        && plan
            .records
            .iter()
            .all(|r| r.before == FileSnapshot::Missing && r.after != Desired::Missing)
}

enum Material<'a> {
    Directory,
    Object(&'a Sha256, u64),
    Unpublished(&'a Desired),
}

impl Material<'_> {
    fn matches(&self, snapshot: &FileSnapshot) -> bool {
        match self {
            Self::Directory => matches!(snapshot, FileSnapshot::Directory { .. }),
            Self::Object(hash, size) => snapshot
                .descriptor()
                .is_some_and(|d| &d.sha256 == *hash && d.size == *size),
            Self::Unpublished(expected) => expected.matches(snapshot),
        }
    }
}

fn complete_creation(loaded: &Loaded, plan: &Plan) -> Result<bool> {
    let (files, directories) = plan.private_paths()?;
    if files != loaded.identity.private_files
        || directories != loaded.identity.private_directories
        || loaded.owned.iter().any(|(path, snapshot)| {
            directories.contains(path) != matches!(snapshot, FileSnapshot::Directory { .. })
        })
    {
        return Ok(false);
    }
    // Cancellation during preparation can only leave a prefix of the ordered
    // objects. It has no publish intent. All four directories must be owned.
    let base = base(&plan.id)?;
    let mut events = loaded.events.iter();
    let mut cleanup = BTreeMap::new();
    for name in PRIVATE_DIRECTORIES {
        let expected = base.join(name)?;
        if !matches!(events.next(), Some(Event::Owned { path, .. }) if path == &expected) {
            return Ok(false);
        }
        cleanup.insert(expected, Material::Directory);
    }
    for (hash, size) in &plan.objects {
        if matches!(
            events.as_slice().first(),
            Some(Event::Phase {
                phase: TransactionPhase::RolledBack
            })
        ) {
            break;
        }
        let expected = object(&plan.id, hash)?;
        if !matches!(events.next(), Some(Event::Owned { path, .. }) if path == &expected) {
            return Ok(false);
        }
        cleanup.insert(expected, Material::Object(hash, *size));
    }
    // Published candidates leave their private slots. Everything else must
    // be accounted for by paired cleanup events, even when already absent.
    if !complete_writes(&mut events, plan, loaded, &mut cleanup)?
        || events.len() != 2 * cleanup.len()
    {
        return Ok(false);
    }
    for pair in events.as_slice().as_chunks::<2>().0 {
        let [
            Event::Cleaning { path, snapshot },
            Event::Cleaned { path: done },
        ] = pair
        else {
            return Ok(false);
        };
        if path != done
            || loaded.owned.get(path).and_then(FileSnapshot::identity) != snapshot.identity()
            || !cleanup
                .remove(path)
                .is_some_and(|kind| kind.matches(snapshot))
        {
            return Ok(false);
        }
    }
    Ok(true)
}

fn complete_writes<'a>(
    events: &mut Iter<'_, Event>,
    plan: &'a Plan,
    loaded: &Loaded,
    cleanup: &mut BTreeMap<RelPath, Material<'a>>,
) -> Result<bool> {
    use TransactionPhase::*;
    let terminal = loaded.phase;
    match events.next() {
        Some(Event::Phase { phase: RolledBack }) => return Ok(terminal == RolledBack),
        Some(Event::Phase { phase: Prepared }) => {}
        _ => return Ok(false),
    }
    if matches!(
        events.as_slice().first(),
        Some(Event::Phase { phase: Applying })
    ) {
        events.next();
    }
    let mut intents = 0;
    while let Some(Event::Intent { index }) = events.as_slice().first() {
        events.next();
        let Some(Event::Owned { path, snapshot }) = events.next() else {
            return Ok(false);
        };
        if *index != intents || path != &candidate(&plan.id, *index)? {
            return Ok(false);
        }
        // A final candidate can still be in its private slot at cancellation.
        // Require the original identity and full desired contents at cleanup,
        // and a direct transition to rollback, with no Applied for this index.
        if loaded.cleaned.contains(path) {
            if terminal != RolledBack {
                return Ok(false);
            }
            cleanup.insert(
                path.clone(),
                Material::Unpublished(&plan.records[*index].after),
            );
            break;
        }
        intents += 1;
        // A crash between publishing and logging Applied is recoverable only
        // when the reverse pass explicitly restored this last intent too.
        let Some(Event::Applied {
            index: applied,
            snapshot: published,
        }) = events.as_slice().first()
        else {
            break;
        };
        if applied != index || snapshot.identity() != published.identity() {
            return Ok(false);
        }
        events.next();
    }
    if terminal == Committed {
        return Ok(intents == plan.records.len()
            && matches!(events.next(), Some(Event::Phase { phase: Committed })));
    }
    if !matches!(events.next(), Some(Event::Phase { phase: RollingBack })) {
        return Ok(false);
    }
    while let Some(event) = events.next() {
        match event {
            // Resuming may separate complete pairs, never replace a missing restore.
            Event::Phase { phase: RollingBack } => continue,
            Event::Phase { phase: RolledBack } => return Ok(intents == 0),
            Event::Restoring { index } if intents == index + 1 => {
                if !matches!(events.next(), Some(Event::Restored { index: done, snapshot: FileSnapshot::Missing }) if done == index)
                {
                    return Ok(false);
                }
                intents -= 1;
            }
            _ => return Ok(false),
        }
    }
    Ok(false)
}
