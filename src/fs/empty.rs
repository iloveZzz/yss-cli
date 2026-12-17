//! Read-only baseline for creating a scaffold in a pre-existing directory.
//! Inspect .git with no-follow handles before asking Git to read any local config.
use super::{
    FileSnapshot, RootIdentity, drift, git, open_absolute, plain, platform, read_in_dir_impl,
    unsafe_path,
};
use crate::{
    codec,
    error::{ErrorCode, Result, YssError},
    model::{MAX_MANIFEST, RelPath, Sha256},
    transaction::ScaffoldHistory,
};
use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

#[derive(serde::Serialize)]
pub(crate) struct EmptyTarget {
    #[serde(flatten)]
    pub baseline: Baseline,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub history: Option<ScaffoldHistory>,
}

#[derive(serde::Serialize, PartialEq, Eq)]
pub(crate) struct Baseline {
    pub identity: RootIdentity,
    parent: RootIdentity,
    pub metadata: BTreeMap<RelPath, FileSnapshot>,
    git: Option<EmptyGit>,
}

impl EmptyTarget {
    pub fn inspect(path: &Path) -> Result<Self> {
        let baseline = Self::snapshot(path, &BTreeSet::from([".yss"]))?;
        if let Some(git) = &baseline.git {
            git.check_repository(path)?;
        }
        let history = match std::fs::symlink_metadata(path.join(".yss")) {
            Ok(_) => Some(ScaffoldHistory::capture(&super::Root::open(path)?)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        let target = Self { baseline, history };
        target.recheck_initial(path)?;
        Ok(target)
    }

    pub fn fingerprint(&self) -> Result<Sha256> {
        Ok(Sha256::of(&codec::encode_json(self)?))
    }

    fn recheck_initial(&self, path: &Path) -> Result<()> {
        let mut allowed = BTreeSet::new();
        if self.history.is_some() {
            allowed.insert(".yss");
        }
        self.recheck(path, &allowed)
    }

    pub fn recheck(&self, path: &Path, created: &BTreeSet<&str>) -> Result<()> {
        if self.baseline != Self::snapshot(path, created)? {
            return Err(drift());
        }
        Ok(())
    }

    fn snapshot(path: &Path, created: &BTreeSet<&str>) -> Result<Baseline> {
        let parent = path
            .parent()
            .ok_or_else(|| unsafe_path("目标必须有父目录"))?;
        let parent = platform::identity_dir(&open_absolute(parent)?)?;
        let dir = open_absolute(path).map_err(|error| {
            if error.context.get("kind").is_some_and(|k| k == "NotFound") {
                YssError::new(
                    ErrorCode::Conflict,
                    "--into-empty 要求目标目录已存在，创建新工程请省略此参数",
                )
                .at(path.display())
            } else {
                error
            }
        })?;
        for ancestor in path.ancestors().skip(1) {
            let present = |name: &str| -> Result<bool> {
                match std::fs::symlink_metadata(ancestor.join(name)) {
                    Ok(_) => Ok(true),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                    Err(error) => Err(error.into()),
                }
            };
            if ancestor
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case(".git") || n.eq_ignore_ascii_case(".yss"))
                || present(".git")?
                || present(".gitmodules")?
                || (present("HEAD")? && present("objects")? && present("refs")?)
            {
                return Err(unsafe_path(
                    "原地生成要求独立目录，不能位于父仓库或控制目录中",
                ));
            }
        }
        let mut target = Baseline {
            identity: platform::identity_dir(&dir)?,
            parent,
            metadata: BTreeMap::new(),
            git: None,
        };
        for entry in dir.entries()? {
            let name = entry?
                .file_name()
                .into_string()
                .map_err(|_| unsafe_path("目录包含非 UTF-8 名称"))?;
            match name.as_str() {
                ".git" => {
                    target.git = Some(EmptyGit::snapshot(&dir)?);
                }
                ".DS_Store" | "Thumbs.db" | "desktop.ini" => {
                    let file = read_in_dir_impl(&dir, &name, MAX_MANIFEST, false, true)?;
                    target.metadata.insert(RelPath::new(name)?, file.snapshot);
                }
                name if created.contains(name) => (),
                _ => {
                    return Err(YssError::new(
                        ErrorCode::Conflict,
                        "原地生成要求空目录，发现已有内容",
                    )
                    .at(name));
                }
            }
        }
        Ok(target)
    }

    pub(super) fn pin(&self, root: &mut super::Root) -> Result<()> {
        self.recheck_initial(&root.path)?;
        root.empty_git = self.baseline.git.clone();
        if let Some(history) = &self.history {
            history.verify(root, None)?;
        }
        Ok(())
    }
}

/// On a verified standalone repository, re-reading the bounded inventory proves
/// the index, config, refs and all other Git state unchanged at every mutation.
/// This avoids thousands of Git subprocesses when attaching the generated skills.
#[derive(Clone, serde::Serialize, PartialEq, Eq)]
pub(super) struct EmptyGit(BTreeMap<String, FileSnapshot>);

impl EmptyGit {
    fn snapshot(dir: &Dir) -> Result<Self> {
        let mut entries = BTreeMap::new();
        let mut remaining = MAX_MANIFEST;
        inventory(dir, ".git", ".git", &mut entries, &mut remaining)?;
        Ok(Self(entries))
    }

    pub(super) fn pin(root: &super::Root) -> Result<Self> {
        if !root.boundary.blocked.is_empty() {
            return Err(invalid_git());
        }
        let git = Self::snapshot(&root.dir)?;
        git.check_repository(&root.path)?;
        git.revalidate(&root.dir)?;
        Ok(git)
    }

    pub(super) fn revalidate(&self, dir: &Dir) -> Result<()> {
        match dir.symlink_metadata(".gitmodules") {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(drift()),
        }
        if self != &Self::snapshot(dir)? {
            return Err(drift());
        }
        Ok(())
    }

    fn check_repository(&self, path: &Path) -> Result<()> {
        let dir = open_absolute(&path.join(".git"))?;
        let read =
            |name| read_in_dir_impl(&dir, name, MAX_MANIFEST, false, true).map(|file| file.bytes);
        // Parse the file as data, outside the repository, without following includes.
        let config = git::empty_probe(
            path.parent().ok_or_else(invalid_git)?,
            &["config", "--file", "-", "--no-includes", "--null", "--list"],
            Some(&read("config")?),
        )?;
        for entry in config.split(|b| *b == 0).filter(|e| !e.is_empty()) {
            let value = std::str::from_utf8(entry).map_err(|_| invalid_git())?;
            let (key, value) = value.split_once('\n').unwrap_or((value, ""));
            if !matches!(
                key,
                "core.filemode"
                    | "core.logallrefupdates"
                    | "core.ignorecase"
                    | "core.precomposeunicode"
                    | "core.symlinks"
                    | "core.autocrlf"
                    | "core.eol"
                    | "user.name"
                    | "user.email"
                    | "init.defaultbranch"
            ) && !matches!(
                (key, value),
                ("core.repositoryformatversion", "0" | "1")
                    | ("core.bare", "false")
                    | ("extensions.objectformat", "sha256")
            ) {
                return Err(invalid_git());
            }
        }
        let head = read("HEAD")?;
        let branch = std::str::from_utf8(&head)
            .ok()
            .and_then(|s| s.trim_end_matches(['\r', '\n']).strip_prefix("ref: "))
            .filter(|s| s.starts_with("refs/heads/"))
            .ok_or_else(invalid_git)?;
        let mut names = BTreeSet::from([
            "HEAD",
            "config",
            "index",
            "description",
            "COMMIT_EDITMSG",
            "packed-refs",
            "info/exclude",
            branch,
        ]);
        let branch_log = format!("logs/{branch}");
        names.extend(["logs/HEAD", &branch_log]);
        for (path, snapshot) in &self.0 {
            let Some(name) = path.strip_prefix(".git/") else {
                continue;
            };
            if name.ends_with(".lock") || name.ends_with(".promisor") {
                return Err(invalid_git());
            }
            let allowed = if matches!(snapshot, FileSnapshot::Directory { .. }) {
                matches!(
                    name,
                    "hooks"
                        | "info"
                        | "objects"
                        | "objects/info"
                        | "objects/pack"
                        | "refs"
                        | "refs/heads"
                        | "refs/tags"
                        | "branches"
                        | "logs"
                        | "logs/refs"
                        | "logs/refs/heads"
                ) || branch.starts_with(&format!("{name}/"))
                    || branch_log.starts_with(&format!("{name}/"))
                    || name.strip_prefix("objects/").is_some_and(|part| {
                        part.len() == 2 && part.bytes().all(|b| b.is_ascii_hexdigit())
                    })
            } else {
                names.contains(name)
                    || (name.starts_with("hooks/") && name.ends_with(".sample"))
                    || (name.starts_with("objects/") && !name.starts_with("objects/info/"))
            };
            if !allowed {
                return Err(invalid_git());
            }
        }
        let git = |args: &[&str]| git::empty_probe(path, args, None);
        let top = git(&["rev-parse", "--show-toplevel"])?;
        let top = std::str::from_utf8(&top)
            .map_err(|_| invalid_git())?
            .trim_end_matches(['\r', '\n']);
        if std::fs::canonicalize(top)? != std::fs::canonicalize(path)? {
            return Err(invalid_git());
        }
        let keys = git(&["config", "--null", "--list", "--name-only"])?;
        for key in keys.split(|b| *b == 0) {
            if key.starts_with(b"remote.")
                || key.starts_with(b"branch.")
                || key.starts_with(b"hook.")
                || key == b"core.worktree"
                || key == b"core.sparsecheckout"
            {
                return Err(invalid_git());
            }
        }
        git(&["check-ref-format", branch])?;
        if git(&["symbolic-ref", "--no-recurse", "HEAD"])? != format!("{branch}\n").as_bytes()
            || !git(&["ls-files", "--stage", "--resolve-undo", "-z"])?.is_empty()
            || !git(&["remote"])?.is_empty()
        {
            return Err(invalid_git());
        }
        let refs = git(&["for-each-ref", "--format=%(objectname) %(refname)"])?;
        let refs = std::str::from_utf8(&refs).map_err(|_| invalid_git())?;
        let oid = if refs.is_empty() {
            if names
                .iter()
                .filter(|n| **n == branch || n.starts_with("logs/") || **n == "packed-refs")
                .any(|n| self.0.contains_key(&format!(".git/{n}")))
            {
                return Err(invalid_git());
            }
            None
        } else {
            let oid = refs
                .strip_suffix(&format!(" {branch}\n"))
                .filter(|s| matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or_else(invalid_git)?;
            if git(&["rev-list", "--parents", "--max-count=1", "HEAD"])?
                != format!("{oid}\n").as_bytes()
                || !git(&["ls-tree", "-z", "HEAD"])?.is_empty()
            {
                return Err(invalid_git());
            }
            for log in ["logs/HEAD", &branch_log] {
                if self.0.contains_key(&format!(".git/{log}")) {
                    let bytes = read(log)?;
                    if !bytes.starts_with(format!("{} {oid} ", "0".repeat(oid.len())).as_bytes())
                        || bytes.iter().filter(|b| **b == b'\n').count() != 1
                        || !bytes.ends_with(b"\n")
                    {
                        return Err(invalid_git());
                    }
                }
            }
            Some(oid)
        };
        // Include unreachable objects. An orphan branch or deleted ref cannot hide history.
        let objects = git(&[
            "cat-file",
            "--batch-all-objects",
            "--batch-check=%(objectname) %(objecttype) %(objectsize)",
        ])?;
        for line in std::str::from_utf8(&objects)
            .map_err(|_| invalid_git())?
            .lines()
        {
            let (id, kind) = line.split_once(' ').ok_or_else(invalid_git)?;
            if !(kind == "tree 0" || (kind.starts_with("commit ") && Some(id) == oid)) {
                return Err(invalid_git());
            }
        }
        Ok(())
    }
}

fn invalid_git() -> YssError {
    unsafe_path("原地生成仅支持无暂存、额外历史、远程或特殊配置的独立 Git 空仓或首次空提交")
}

fn inventory(
    parent: &Dir,
    name: &str,
    path: &str,
    entries: &mut BTreeMap<String, FileSnapshot>,
    remaining: &mut u64,
) -> Result<()> {
    if entries.len() >= 512 || path.split('/').count() > 32 {
        return Err(invalid_git());
    }
    let meta = parent.symlink_metadata(name)?;
    plain(&meta)?;
    if meta.is_dir() {
        let identity = platform::identity_at(parent, name)?;
        let dir = parent.open_dir_nofollow(name)?;
        if identity != platform::identity_dir(&dir)? {
            return Err(drift());
        }
        entries.insert(path.to_owned(), FileSnapshot::Directory { identity });
        for entry in dir.entries()? {
            let name = entry?
                .file_name()
                .into_string()
                .map_err(|_| invalid_git())?;
            inventory(&dir, &name, &format!("{path}/{name}"), entries, remaining)?;
        }
    } else {
        if path == ".git" {
            return Err(invalid_git());
        }
        let file = read_in_dir_impl(parent, name, *remaining, false, true)?;
        *remaining -= file.bytes.len() as u64;
        entries.insert(path.to_owned(), file.snapshot);
    }
    Ok(())
}
