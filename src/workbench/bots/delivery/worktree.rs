use super::*;
use crate::{
    fs::{FileSnapshot, Root, RootIdentity},
    model::{FileDescriptor, MAX_ASSET, RelPath},
    workbench::{agent_workspace, process},
};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    time::Duration,
};

const DIRECTORY: &str = "bot-delivery-worktrees";
const MAX_ENTRIES: usize = 25_000;
pub(super) const MAX_DIFF: usize = 384 * 1024;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Entry {
    TextOrBinary(FileDescriptor),
    Symlink(Sha256),
}

type Inventory = BTreeMap<String, Entry>;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Candidate {
    pub path: PathBuf,
    pub project_path: PathBuf,
    root_identity: RootIdentity,
    project_identity: RootIdentity,
    baseline: agent_workspace::GitBaseline,
    initial: Inventory,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Change {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub before_descriptor: Option<FileDescriptor>,
    pub after_descriptor: Option<FileDescriptor>,
    pub job_id: Option<String>,
}

impl Candidate {
    pub(super) fn path(data: &Path, id: &str) -> PathBuf {
        data.join(DIRECTORY).join(id)
    }

    pub(super) fn branch(id: &str) -> String {
        format!("yss/bot-{id}")
    }

    pub(super) fn check(&self, cancel: &Cancellation) -> Result<()> {
        if Root::open(&self.path)?.identity != self.root_identity
            || Root::open(&self.project_path)?.identity != self.project_identity
        {
            return Err(conflict("候选工作区的目录身份已变化"));
        }
        agent_workspace::check_baseline(&self.path, &self.baseline, cancel)
            .map_err(|error| error.context("candidate", self.path.display()))
    }

    pub(super) fn inventory_digest(&self, cancel: &Cancellation) -> Result<String> {
        self.check(cancel)?;
        let inventory = inventory(&Root::open(&self.path)?, &self.project_path, cancel)?;
        self.check(cancel)?;
        digest(&inventory)
    }

    pub(super) fn workspace(
        &self,
        assignment: &Assignment,
        read_only: bool,
        cancel: &Cancellation,
    ) -> Result<agent_workspace::Workspace> {
        self.check(cancel)?;
        let id = assignment.checkout.project_id.clone();
        let path = self
            .path
            .to_str()
            .ok_or_else(|| conflict("候选路径不是 UTF-8"))?
            .to_owned();
        Ok(agent_workspace::Workspace {
            project_ids: vec![id.clone()],
            project_prefixes: BTreeMap::from([(id.clone(), assignment.prefix.clone())]),
            original_root: path.clone(),
            original_identity: self.root_identity.clone(),
            worktree_root: path,
            worktree_identity: self.root_identity.clone(),
            branch: self.baseline.branch.clone().unwrap_or_default(),
            head: self.baseline.head.clone(),
            initial: self
                .initial
                .iter()
                .filter_map(|(path, entry)| match entry {
                    Entry::TextOrBinary(value) => Some((path.clone(), value.clone())),
                    Entry::Symlink(_) => None,
                })
                .collect(),
            resource_sources: vec![],
            result_snapshot: None,
            direct: Some(agent_workspace::DirectWorkspace {
                baseline: self.baseline.clone(),
                read_only,
                project_modes: None,
                project_identities: BTreeMap::from([(id, self.project_identity.clone())]),
                excluded_prefixes: BTreeSet::new(),
                bot_files: true,
                bot_directories: None,
            }),
        })
    }

    pub(super) fn changes(
        &self,
        assignment: &Assignment,
        cancel: &Cancellation,
    ) -> Result<(String, Vec<Change>)> {
        self.check(cancel)?;
        let root = Root::open(&self.path)?;
        let current = inventory(&root, &self.project_path, cancel)?;
        let mut changes = Vec::new();
        let mut bytes = 0;
        for path in self
            .initial
            .keys()
            .chain(current.keys())
            .collect::<BTreeSet<_>>()
        {
            let before = self.initial.get(path);
            let after = current.get(path);
            if before == after {
                continue;
            }
            let relative = assignment
                .relative(path)
                .filter(|path| assignment.permits(path))
                .ok_or_else(|| {
                    conflict(&format!("候选包含范围外的文件变化（{path}）")).context("path", path)
                })?;
            let descriptor = |entry: Option<&Entry>| match entry {
                None => Ok(None),
                Some(Entry::TextOrBinary(value)) => Ok(Some(value.clone())),
                Some(Entry::Symlink(_)) => {
                    Err(conflict(&format!("候选差异只允许普通文本文件（{path}）")))
                }
            };
            let before_descriptor = descriptor(before)?;
            let after_descriptor = descriptor(after)?;
            let before_text = before_descriptor
                .as_ref()
                .map(|value| {
                    let bytes = git(
                        &root.path,
                        &[
                            "cat-file",
                            "blob",
                            &format!("{}:{path}", self.baseline.head),
                        ],
                        cancel,
                    )?;
                    if Sha256::of(&bytes) != value.sha256 {
                        return Err(conflict("候选文件含有检出转换，请核对工程的文本属性").at(path));
                    }
                    plain_text(bytes, path)
                })
                .transpose()?;
            let after_text = after_descriptor
                .as_ref()
                .map(|value| {
                    let file =
                        root.source_read_single_link(&RelPath::new(path)?, MAX_DIFF as u64)?;
                    if file.snapshot.descriptor() != Some(value) {
                        return Err(conflict("候选在读取差异期间发生变化").at(path));
                    }
                    plain_text(file.bytes, path)
                })
                .transpose()?;
            bytes += before_text.as_ref().map_or(0, String::len)
                + after_text.as_ref().map_or(0, String::len);
            if bytes > MAX_DIFF || changes.len() >= 160 {
                return Err(conflict("候选完整差异超过首版可交付范围，请缩小任务"));
            }
            changes.push(Change {
                path: relative.into(),
                before: before_text,
                after: after_text,
                before_descriptor,
                after_descriptor,
                job_id: None,
            });
        }
        if current != inventory(&root, &self.project_path, cancel)? {
            return Err(conflict("候选在读取差异期间发生变化"));
        }
        self.check(cancel)?;
        Ok((digest(&current)?, changes))
    }
}

pub(super) fn text(root: &Root, path: &RelPath, limit: u64) -> Result<String> {
    plain_text(root.source_read_single_link(path, limit)?.bytes, path)
}

fn plain_text(bytes: Vec<u8>, path: impl std::fmt::Display) -> Result<String> {
    String::from_utf8(bytes)
        .ok()
        .filter(|text| !text.contains('\0'))
        .ok_or_else(|| conflict("仅支持可核对的 UTF-8 普通文本文件").at(path))
}

pub(super) fn allowed_path(path: &str) -> Result<RelPath> {
    let path = RelPath::new(path)?;
    if path.as_str().split('/').any(|part| {
        agent_workspace::protected_file_name(part)
            || [".git", ".gitmodules", ".yss", ".dsh", ".pi"]
                .iter()
                .any(|value| part.eq_ignore_ascii_case(value))
    }) {
        return Err(conflict("此路径受工作台保护").at(path));
    }
    Ok(path)
}

fn git_command(root: &Path) -> std::process::Command {
    let mut command = crate::fs::git::command(root);
    command
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "-c",
            "submodule.recurse=false",
            "-c",
            "core.sparseCheckout=false",
            "-c",
            "index.sparse=false",
        ]);
    command
}

pub(super) fn git(root: &Path, args: &[&str], cancel: &Cancellation) -> Result<Vec<u8>> {
    let mut command = git_command(root);
    command.args(args);
    process::run_command(command, cancel, Duration::from_secs(30))
}

fn checkout_command(root: &Path, cancel: &Cancellation) -> Result<std::process::Command> {
    let keys = git(root, &["config", "--name-only", "--null", "--list"], cancel)?;
    let keys = std::str::from_utf8(&keys).map_err(|_| conflict("无法核对 Git 检出配置"))?;
    let mut command = git_command(root);
    command.args(["-c", "core.fileMode=true"]);
    for key in keys.split('\0').filter(|key| key.starts_with("filter.")) {
        if key.contains('=') {
            return Err(conflict("无法禁用 Git 检出过滤器，请核对 Git 配置"));
        }
        let value = if key.ends_with(".required") {
            "false"
        } else {
            ""
        };
        command.arg("-c").arg(format!("{key}={value}"));
    }
    Ok(command)
}

pub(super) fn prepare(
    data: &Path,
    key: &str,
    checkout: &bot_execution::PinnedCheckout,
    assignment: &Assignment,
    cancel: &Cancellation,
) -> Result<Candidate> {
    let data_root = Root::open(data)?;
    let parent = RelPath::new(DIRECTORY)?;
    if matches!(data_root.inspect(&parent)?, FileSnapshot::Missing) {
        data_root.create_private_dir(&parent)?;
    }
    data_root.open_dir(&parent)?;
    let path = Candidate::path(data, key);
    let branch = Candidate::branch(key);
    let directory = path
        .to_str()
        .ok_or_else(|| sources::invalid("候选路径不是 UTF-8"))?;
    agent_workspace::check_baseline(&checkout.git_root, &checkout.baseline, cancel)?;
    if !path.try_exists()? {
        let mut command = git_command(&checkout.git_root);
        command.args([
            "worktree",
            "add",
            "--no-checkout",
            "-b",
            &branch,
            directory,
            &assignment.base,
        ]);
        process::run_command(command, cancel, Duration::from_secs(60))?;
        // Resolve worktree-specific config after Git creates its checkout binding.
        let mut command = checkout_command(&path, cancel)?;
        command.args(["read-tree", "--reset", "-u", &assignment.base]);
        process::run_command(command, cancel, Duration::from_secs(60))?;
    }
    let root = Root::open(&path)?;
    let baseline = agent_workspace::git_baseline(&root.path, cancel)?;
    if root.path != path
        || baseline.head != assignment.base
        || baseline.branch_name() != Some(&branch)
        || baseline.common_dir_identity != checkout.baseline.common_dir_identity
    {
        return Err(conflict(
            "候选工作区检出身份或基线已变化，请核对保留的候选现场",
        ));
    }
    let lock_path = if assignment.prefix.is_empty() {
        ".yss/lock".to_owned()
    } else {
        format!("{}/.yss/lock", assignment.prefix)
    };
    let lock_exclusion = format!(":(exclude,literal){lock_path}");
    let index = git(&path, &["ls-files", "-v", "-z"], cancel)?;
    let mut status = checkout_command(&path, cancel)?;
    status.args([
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--ignored=matching",
        "--",
        ".",
        &lock_exclusion,
    ]);
    if index
        .split(|byte| *byte == 0)
        .any(|entry| !entry.is_empty() && !entry.starts_with(b"H "))
        || !git(
            &path,
            &[
                "diff-index",
                "--cached",
                "--name-only",
                "-z",
                "--no-ext-diff",
                "--ignore-submodules=none",
                &assignment.base,
                "--",
            ],
            cancel,
        )?
        .is_empty()
        || !process::run_command(status, cancel, Duration::from_secs(30))?.is_empty()
    {
        return Err(conflict(
            "候选工作区未处于指定的干净 Git 基线，请核对保留的候选现场",
        ));
    }
    // The shared transaction writer creates this fixed control file on its first use.
    // Pin it with the checkout so later file writes cannot hide a new control entry.
    let project = Root::open(&path.join(&assignment.prefix))?;
    let lock = crate::fs::lock_root(&project.path)?;
    lock.root.revalidate()?;
    let initial = inventory(&root, &project.path, cancel)?;
    agent_workspace::check_baseline(&checkout.git_root, &checkout.baseline, cancel)?;
    agent_workspace::check_baseline(&path, &baseline, cancel)?;
    Ok(Candidate {
        path,
        project_path: project.path,
        root_identity: root.identity,
        project_identity: project.identity,
        baseline,
        initial,
    })
}

fn inventory(root: &Root, project: &Path, cancel: &Cancellation) -> Result<Inventory> {
    use std::os::unix::ffi::OsStrExt;
    let transactions = crate::transaction::status(project)?;
    if !transactions.pending.is_empty() || !transactions.cleanup_pending.is_empty() {
        return Err(conflict(
            "候选仍有待恢复或待清理的文件事务，请先核对事务状态",
        ));
    }
    let history: BTreeSet<_> = transactions
        .transactions
        .into_iter()
        .filter(|entry| !transactions.retained_history.contains(&entry.id))
        .map(|entry| project.join(".yss/transactions").join(entry.id))
        .collect();
    let mut output = BTreeMap::new();
    let mut prefixes = vec![String::new()];
    let mut count = 0;
    while let Some(prefix) = prefixes.pop() {
        cancel.check()?;
        let directory = if prefix.is_empty() {
            root.pin_directory()?
        } else {
            root.open_dir(&RelPath::new(&prefix)?)?
        };
        for entry in directory.entries()? {
            cancel.check()?;
            count += 1;
            if count > MAX_ENTRIES {
                return Err(conflict("候选工作区条目过多，无法完整核对"));
            }
            let entry = entry?;
            let name = entry.file_name();
            let leaf = name
                .to_str()
                .ok_or_else(|| conflict("候选含有无法核对的非 UTF-8 路径"))?;
            if prefix.is_empty() && leaf == ".git" {
                continue;
            }
            let path = if prefix.is_empty() {
                leaf.into()
            } else {
                format!("{prefix}/{leaf}")
            };
            let relative = RelPath::new(&path)?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                // The transaction reader verified the retained journal and every private entry.
                if !history.contains(&root.path.join(&path)) {
                    prefixes.push(path);
                }
                continue;
            }
            let value = if kind.is_symlink() {
                Entry::Symlink(Sha256::of(
                    directory.read_link_contents(&name)?.as_os_str().as_bytes(),
                ))
            } else if kind.is_file() {
                let checked = root.read_checked_single_link(&relative, MAX_ASSET)?;
                Entry::TextOrBinary(
                    checked
                        .snapshot
                        .descriptor()
                        .ok_or_else(|| conflict("候选文件已变化").at(&path))?
                        .clone(),
                )
            } else {
                return Err(conflict("候选包含不受支持的文件类型").at(path));
            };
            output.insert(path, value);
        }
    }
    root.revalidate()?;
    Ok(output)
}
