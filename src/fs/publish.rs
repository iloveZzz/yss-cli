use super::{FileSnapshot, Root, absolute, unique_id, validate_tree};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    model::{RelPath, RenderedTree},
    progress::{Phase, report},
};
use serde::Serialize;
use std::{collections::BTreeSet, path::Path};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishReport {
    pub root: String,
    pub files: usize,
    pub directories: usize,
}

pub fn publish_new_tree(
    target: &Path,
    tree: &RenderedTree,
    cancel: &Cancellation,
) -> Result<PublishReport> {
    validate_tree(tree)?;
    cancel.check()?;
    let target = absolute(target)?;
    let parent = target
        .parent()
        .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "目标没有父目录"))?;
    let name = RelPath::new(
        target
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "目标名称不合法"))?,
    )?;
    let root = Root::open(parent)?;
    if root.inspect(&name)? != FileSnapshot::Missing {
        return Err(
            YssError::new(ErrorCode::Conflict, "目标目录已存在，包括空目录").at(target.display()),
        );
    }
    let staging = RelPath::new(format!(".yss-stage-{}", unique_id()?))?;
    let staging_path = parent.join(staging.as_str());
    let describe = |error: YssError, phase: &str, cleanup: &str| {
        error
            .context("phase", phase)
            .context("targetPath", target.display())
            .context("stagingPath", staging_path.display())
            .context("cleanup", cleanup)
    };
    let identity = root.create_dir(&staging).map_err(|mut error| {
        let cleanup = if matches!(root.inspect(&staging), Ok(FileSnapshot::Missing)) {
            "not-needed"
        } else {
            error.message.push_str(&format!(
                "；暂存状态未确认，保留路径 {}",
                staging_path.display()
            ));
            error.path = Some(staging_path.display().to_string());
            "retained"
        };
        describe(error, "staging", cleanup)
    })?;
    let mut owned = Vec::new();
    let mut phase = "staging";
    let result = (|| {
        let mut directories: BTreeSet<RelPath> = tree.directories.clone();
        for path in tree.files.keys().chain(tree.directories.iter()) {
            for parent in path.parents() {
                directories.insert(RelPath::new(parent)?);
            }
        }
        let total = directories.len() + tree.files.len();
        report(Phase::Write, 0, total);
        for dir in &directories {
            cancel.check()?;
            let path = staging.join(dir.as_str())?;
            let identity = root.create_dir(&path)?;
            owned.push((path, FileSnapshot::Directory { identity }));
            report(Phase::Write, owned.len(), total);
        }
        for (path, file) in &tree.files {
            cancel.check()?;
            let path = staging.join(path.as_str())?;
            let snapshot = root.create_file(&path, &file.bytes, file.mode)?;
            owned.push((path, snapshot));
            report(Phase::Write, owned.len(), total);
        }
        report(Phase::Verify, 0, total);
        for (index, (path, expected)) in owned.iter().enumerate() {
            if &root.inspect(path)? != expected {
                return Err(
                    YssError::new(ErrorCode::ConcurrentChange, "暂存文件在发布前改变").at(path),
                );
            }
            report(Phase::Verify, index + 1, total);
        }
        cancel.check()?;
        if root.inspect(&staging)?
            != (FileSnapshot::Directory {
                identity: identity.clone(),
            })
        {
            return Err(
                YssError::new(ErrorCode::ConcurrentChange, "暂存目录在发布前改变").at(&staging),
            );
        }
        phase = "publishing";
        root.rename(&staging, &name, &FileSnapshot::Missing, false)?;
        Ok(PublishReport {
            root: target.display().to_string(),
            files: tree.files.len(),
            directories: directories.len(),
        })
    })();
    result.map_err(|mut error| {
        if error.context.get("renameApplied").map(String::as_str) == Some("true") {
            error.message.push_str(&format!(
                "；目标已发布，后续校验或同步失败：{}",
                target.display()
            ));
            error.path = Some(target.display().to_string());
            return describe(error, "published", "not-needed");
        }
        report(Phase::Rollback, 0, 0);
        let mut cleanup_errors = Vec::new();
        for (path, expected) in owned.iter().rev() {
            if let Err(e) = root.remove(path, expected) {
                cleanup_errors.push(format!("{path}: {}", e.message));
            }
        }
        if let Err(e) = root.remove(&staging, &FileSnapshot::Directory { identity }) {
            cleanup_errors.push(format!("{staging}: {}", e.message));
        }
        let cleanup = match root.inspect(&staging) {
            Ok(FileSnapshot::Missing) => "removed",
            Ok(_) if !cleanup_errors.is_empty() => "failed",
            _ => "retained",
        };
        if cleanup != "removed" {
            error
                .message
                .push_str(&format!("；临时内容保留：{}", staging_path.display()));
            error.path = Some(staging_path.display().to_string());
        }
        if !cleanup_errors.is_empty() {
            error = error.context("cleanupErrors", cleanup_errors.join("; "));
        }
        describe(error, phase, cleanup)
    })
}
