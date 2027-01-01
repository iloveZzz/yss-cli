mod apply;
mod files;
mod journal;
mod recover;
use crate::{
    error::{ErrorCode, Result, YssError},
    fs::{FileSnapshot, Root},
    model::{FileDescriptor, RelPath, RenderedFile},
};
pub use apply::apply;
pub(crate) use apply::apply_scaffold;
pub use files::{apply_files, apply_files_checked};
pub(crate) use journal::ScaffoldHistory;
pub use recover::recover;
pub(crate) use recover::recover_reviewed;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

fn move_recorded_entry(
    root: &Root,
    source: &RelPath,
    target: &RelPath,
    expected: &FileSnapshot,
    command_writeback: bool,
) -> Result<()> {
    if command_writeback {
        #[cfg(windows)]
        return root.move_verified_entry(source, target, expected);
        #[cfg(not(windows))]
        return Err(required("Windows 命令事务须在原平台恢复"));
    }
    let _ = expected;
    root.rename(source, target, &FileSnapshot::Missing, false)
}

fn remove_recorded_entry(
    root: &Root,
    path: &RelPath,
    expected: &FileSnapshot,
    command_writeback: bool,
) -> Result<()> {
    if command_writeback {
        #[cfg(windows)]
        return root.remove_verified_entry(path, expected);
        #[cfg(not(windows))]
        return Err(required("Windows 命令事务须在原平台恢复"));
    }
    root.remove(path, expected)
}

#[derive(Debug, Clone)]
pub enum Operation {
    Create {
        path: RelPath,
        file: RenderedFile,
    },
    Replace {
        path: RelPath,
        before: FileSnapshot,
        file: RenderedFile,
    },
    Delete {
        path: RelPath,
        before: FileSnapshot,
    },
    CreateDir {
        path: RelPath,
    },
}
impl Operation {
    pub fn path(&self) -> &RelPath {
        match self {
            Self::Create { path, .. }
            | Self::Replace { path, .. }
            | Self::Delete { path, .. }
            | Self::CreateDir { path } => path,
        }
    }
    pub fn before(&self) -> FileSnapshot {
        match self {
            Self::Replace { before, .. } | Self::Delete { before, .. } => before.clone(),
            _ => FileSnapshot::Missing,
        }
    }
}
pub struct ChangeSet {
    pub root_identity: crate::fs::RootIdentity,
    pub operations: Vec<Operation>,
    pub guards: BTreeMap<RelPath, FileSnapshot>,
    pub metadata: Operation,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TransactionPhase {
    Preparing,
    Prepared,
    Applying,
    Committed,
    RollingBack,
    RolledBack,
}
impl TransactionPhase {
    pub fn terminal(self) -> bool {
        matches!(self, Self::Committed | Self::RolledBack)
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionReport {
    pub id: Option<String>,
    pub status: String,
    pub operations: usize,
    pub cleanup: String,
    pub dry_run: bool,
    /// Detached, fully reversed initial installations and their committed retries.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub retained_rollbacks: BTreeMap<String, String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionSummary {
    pub id: String,
    pub phase: TransactionPhase,
    pub operations: usize,
}
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransactionStatus {
    pub transactions: Vec<TransactionSummary>,
    pub pending: Vec<String>,
    pub retained_history: Vec<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub retained_rollbacks: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cleanup_pending: Vec<String>,
}
fn required(message: &str) -> YssError {
    YssError::new(ErrorCode::RecoveryRequired, message)
}
pub fn status(root: &Path) -> Result<TransactionStatus> {
    status_root(&Root::open(root)?)
}
fn status_root(root: &Root) -> Result<TransactionStatus> {
    let path = RelPath::new(".yss/transactions")?;
    if root.inspect(&path)? == FileSnapshot::Missing {
        return Ok(TransactionStatus::default());
    }
    let mut status = TransactionStatus::default();
    let mut history = journal::InstallHistory::default();
    for id in root.list(Some(&path))? {
        match journal::inspect(root, &id, &mut history)? {
            journal::Inspection::RetainedHistory(summary) => {
                status.retained_history.push(id);
                status.transactions.push(summary);
            }
            journal::Inspection::Bound(loaded) => {
                if !loaded.phase.terminal() {
                    status.pending.push(id.clone());
                } else if journal::needs_cleanup(root, &loaded)? {
                    status.cleanup_pending.push(id.clone());
                }
                status.transactions.push(TransactionSummary {
                    id,
                    phase: loaded.phase,
                    operations: loaded.plan.as_ref().map_or(0, |p| p.records.len()),
                });
            }
        }
    }
    if status.pending.len() > 1 {
        return Err(required("存在多个未完成事务；拒绝自动修改"));
    }
    status.retained_rollbacks = history.resolve(root)?;
    Ok(status)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
enum Desired {
    Missing,
    File { descriptor: FileDescriptor },
    Directory,
}
impl Desired {
    fn matches(&self, snapshot: &FileSnapshot) -> bool {
        match (self, snapshot) {
            (Self::Missing, FileSnapshot::Missing)
            | (Self::Directory, FileSnapshot::Directory { .. }) => true,
            (Self::File { descriptor: a }, FileSnapshot::File { descriptor: b, .. }) => a == b,
            _ => false,
        }
    }
}

const SCAFFOLD_RECEIPT: &str = ".yss/scaffold.json";

fn scaffold_data_path(path: &RelPath) -> bool {
    !path
        .as_str()
        .split('/')
        .any(|name| name.eq_ignore_ascii_case(".git") || name.eq_ignore_ascii_case(".yss"))
        && !matches!(
            path.as_str(),
            ".DS_Store" | "Thumbs.db" | "desktop.ini" | ".gitmodules"
        )
}
