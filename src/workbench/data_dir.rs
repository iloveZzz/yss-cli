use crate::{
    error::{ErrorCode, Result, YssError},
    fs,
};
use std::path::{Path, PathBuf};

pub fn resolve_data_dir(override_dir: Option<&Path>) -> Result<PathBuf> {
    let path = match override_dir {
        Some(path) if path.is_absolute() => path.to_path_buf(),
        Some(_) => {
            return Err(YssError::new(
                ErrorCode::InvalidInput,
                "数据目录必须是绝对路径",
            ));
        }
        None => directories::ProjectDirs::from("com", "ysstech", "yss-workbench")
            .ok_or_else(|| YssError::new(ErrorCode::Io, "无法确定个人数据目录"))?
            .data_local_dir()
            .to_path_buf(),
    };
    fs::absolute(&path)
}

pub(crate) fn reject_git(path: &Path) -> Result<()> {
    if path.ancestors().any(|p| {
        p.join(".git").symlink_metadata().is_ok()
            || p.join(".gitmodules").symlink_metadata().is_ok()
    }) {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "工作台数据目录不能位于 Git 工作树内",
        ));
    }
    Ok(())
}
