use crate::random_id;
use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Mutex};

static SETTINGS_WRITE: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Config {
    pub(super) last_data_dir: Option<PathBuf>,
    #[serde(default)]
    pub(super) editors: BTreeMap<PathBuf, String>,
    #[serde(default)]
    pub(super) data_ids: BTreeMap<PathBuf, String>,
    #[serde(default)]
    pub(super) data_roots: BTreeMap<PathBuf, yss::fs::RootIdentity>,
    #[serde(default = "default_notifications")]
    pub(crate) notifications: bool,
}
fn default_notifications() -> bool {
    true
}
impl Default for Config {
    fn default() -> Self {
        Self {
            last_data_dir: None,
            editors: BTreeMap::new(),
            data_ids: BTreeMap::new(),
            data_roots: BTreeMap::new(),
            notifications: true,
        }
    }
}
fn project_dirs(name: &str) -> Result<ProjectDirs, String> {
    ProjectDirs::from("com", "ysstech", name).ok_or_else(|| "无法确定个人数据目录".into())
}
pub(crate) fn config_file() -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("YSS_DESKTOP_CONFIG_DIR") {
        let root = PathBuf::from(root);
        if root.is_absolute() {
            return Ok(root.join("desktop.json"));
        }
        return Err("隔离配置目录必须是绝对路径".into());
    }
    Ok(project_dirs("yss-workbench-desktop")?
        .config_dir()
        .join("desktop.json"))
}
pub(super) fn default_dir() -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("YSS_DESKTOP_DATA_DIR") {
        let root = PathBuf::from(root);
        if root.is_absolute() {
            return Ok(root);
        }
        return Err("隔离数据目录必须是绝对路径".into());
    }
    Ok(project_dirs("yss-workbench")?
        .data_local_dir()
        .to_path_buf())
}
pub(crate) fn read_config() -> Result<Config, String> {
    let path = config_file()?;
    let parent = path.parent().ok_or("桌面设置路径无效")?;
    if !parent.exists() {
        return Ok(Config::default());
    }
    let root = yss::fs::Root::open(parent).map_err(|_| "桌面设置目录不安全")?;
    let name = yss::model::RelPath::new("desktop.json").map_err(|_| "桌面设置路径无效")?;
    match root.read_checked(&name, 64 * 1024) {
        Ok(file) => serde_json::from_slice(&file.bytes)
            .map_err(|_| "桌面设置损坏，请检查设置文件；原文件已保留".into()),
        Err(error)
            if error
                .context
                .get("kind")
                .is_some_and(|kind| kind == "NotFound") =>
        {
            Ok(Config::default())
        }
        Err(_) => Err("无法安全读取桌面设置".into()),
    }
}
pub(crate) fn update_config(update: impl FnOnce(&mut Config)) -> Result<(), String> {
    let _write = SETTINGS_WRITE.lock().map_err(|_| "桌面设置不可用")?;
    let mut config = read_config()?;
    update(&mut config);
    save_desktop_file("desktop.json", &config)
}
pub(crate) fn save_desktop_file(name: &str, value: &impl Serialize) -> Result<(), String> {
    let path = config_file()?;
    let parent = path.parent().ok_or("桌面设置路径无效")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建桌面设置目录")?;
    let root = yss::fs::Root::open(parent).map_err(|_| "桌面设置目录不安全")?;
    let destination = yss::model::RelPath::new(name).map_err(|_| "桌面设置路径无效")?;
    let temp = yss::model::RelPath::new(format!("desktop-{}.tmp", random_id()?))
        .map_err(|_| "桌面设置路径无效")?;
    let bytes = serde_json::to_vec(value).map_err(|_| "无法编码桌面设置")?;
    let previous = root.inspect(&destination).map_err(|_| "无法检查桌面设置")?;
    if !matches!(
        previous,
        yss::fs::FileSnapshot::Missing | yss::fs::FileSnapshot::File { .. }
    ) {
        return Err("桌面设置路径不安全".into());
    }
    let written = root
        .create_file(&temp, &bytes, 0o600)
        .map_err(|_| "无法保存桌面设置")?;
    if let Err(error) = root.rename(&temp, &destination, &previous, true) {
        if error
            .context
            .get("renameApplied")
            .is_some_and(|value| value == "true")
        {
            let written_now = root
                .read_checked(&destination, 64 * 1024)
                .ok()
                .is_some_and(|file| {
                    file.bytes == bytes && file.snapshot.identity() == written.identity()
                });
            return Err(if written_now {
                "桌面设置已写入，但持久化未确认；请核对后重试".into()
            } else {
                "桌面设置保存结果未知；请核对后重试".into()
            });
        }
        let _ = root.remove(&temp, &written);
        return Err(
            if root.inspect(&destination).ok().as_ref() == Some(&previous) {
                "无法保存桌面设置，原设置已保留".into()
            } else {
                "桌面设置保存结果未知；请核对后重试".into()
            },
        );
    }
    Ok(())
}
