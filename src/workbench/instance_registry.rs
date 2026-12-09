use crate::{
    error::{ErrorCode, Result, YssError},
    workbench::node_runtime::{DirectNodeSession, ProbeOutcome},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Component, Path, PathBuf},
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegistryEntry {
    schema_version: u32,
    data_dir: String,
    database_id: String,
    instance_id: String,
    pid: u32,
    port: u16,
    started_at: String,
    is_default: bool,
    source_kind: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstanceProjectRef {
    pub id: String,
    pub root_path: String,
    pub active: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstanceSpecRef {
    pub id: String,
    pub project_id: String,
    pub source_path: String,
    pub active: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct InstanceSummaryPayload {
    data_dir: String,
    database_id: String,
    instance_id: String,
    pid: u32,
    is_default: bool,
    project_count: usize,
    spec_count: usize,
    projects: Vec<InstanceProjectRef>,
    specs: Vec<InstanceSpecRef>,
}

pub(crate) struct LiveInstance {
    pub data_dir: PathBuf,
    pub data_dir_str: String,
    pub database_id: String,
    pub instance_id: String,
    pub pid: u32,
    pub port: u16,
    pub started_at: Option<String>,
    pub is_default: bool,
    pub source_kind: String,
    pub project_count: usize,
    pub spec_count: usize,
    pub projects: Vec<InstanceProjectRef>,
    pub specs: Vec<InstanceSpecRef>,
    pub matches_current_repo: bool,
    pub session: DirectNodeSession,
}

pub(crate) struct DiscoveryReport {
    pub instances: Vec<LiveInstance>,
    pub skipped_timeouts: Vec<String>,
    pub default_data_dir: PathBuf,
}

#[derive(Debug, Clone)]
pub(crate) struct NormalizedSpecSource {
    pub root: PathBuf,
    pub root_str: String,
    pub source: String,
}

pub(crate) fn registry_dir() -> Result<PathBuf> {
    if let Some(raw) = env::var_os("YSS_WORKBENCH_INSTANCE_REGISTRY_DIR") {
        let s = raw.to_string_lossy();
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if !p.is_absolute() {
                return Err(YssError::new(
                    ErrorCode::InvalidInput,
                    "YSS_WORKBENCH_INSTANCE_REGISTRY_DIR 必须是绝对路径",
                ));
            }
            return Ok(p);
        }
    }
    let dirs = directories::ProjectDirs::from("com", "ysstech", "yss-workbench")
        .ok_or_else(|| YssError::new(ErrorCode::Io, "无法确定当前账号的工作台缓存目录"))?;
    Ok(dirs.cache_dir().join("instances"))
}

pub(crate) fn canonical_string(path: &Path) -> String {
    let raw = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = raw.to_string_lossy();
    if cfg!(windows) {
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_owned()
    } else {
        s.into_owned()
    }
}

pub(crate) fn normalize_compare_path(path: &str) -> String {
    let trimmed = path.replace('\\', "/");
    let stripped = trimmed.trim_end_matches('/');
    if cfg!(windows) {
        stripped.to_lowercase()
    } else {
        stripped.to_owned()
    }
}

pub(crate) fn shell_quote_data_dir(dir: &str) -> String {
    if cfg!(windows) {
        format!("\"{}\"", dir.replace('"', "\\\""))
    } else {
        format!("'{}'", dir.replace('\'', "'\\''"))
    }
}

pub(crate) fn detect_git_root(start: &Path) -> Option<PathBuf> {
    let cur = fs::canonicalize(start).ok()?;
    for ancestor in cur.ancestors() {
        if ancestor.join(".git").symlink_metadata().is_ok() {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

pub(crate) fn collect_home_related_roots(repo_root: &Path) -> BTreeSet<String> {
    let mut roots = BTreeSet::new();
    let canon = canonical_string(repo_root);
    roots.insert(normalize_compare_path(&canon));

    let home_local = repo_root.join(".yss").join("home-local.json");
    let Ok(meta) = fs::symlink_metadata(&home_local) else {
        return roots;
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 256 * 1024 {
        return roots;
    }
    let Ok(bytes) = fs::read(&home_local) else {
        return roots;
    };
    let Ok(parsed) = serde_json::from_slice::<Value>(&bytes) else {
        return roots;
    };
    fn walk(repo_root: &Path, val: &Value, out: &mut BTreeSet<String>) {
        match val {
            Value::Array(arr) => {
                for item in arr {
                    walk(repo_root, item, out);
                }
            }
            Value::Object(map) => {
                for (k, v) in map {
                    let kl = k.to_lowercase();
                    if let Value::String(s) = v
                        && (kl.contains("path") || kl.contains("root") || kl.contains("dir"))
                    {
                        let p = Path::new(s);
                        let candidate = if p.is_absolute() {
                            p.to_path_buf()
                        } else {
                            repo_root.join(p)
                        };
                        if candidate.is_dir() {
                            out.insert(normalize_compare_path(&canonical_string(&candidate)));
                        }
                    } else {
                        walk(repo_root, v, out);
                    }
                }
            }
            _ => {}
        }
    }
    walk(repo_root, &parsed, &mut roots);
    roots
}

fn is_pid_confirmed_dead(pid: u32) -> bool {
    #[cfg(unix)]
    {
        if pid == 0 || pid > i32::MAX as u32 {
            return true;
        }
        // kill(pid, 0) checks process existence without delivering a signal.
        let rc = unsafe { libc::kill(pid as i32, 0) };
        if rc == 0 {
            return false;
        }
        matches!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        )
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

fn verify_private_dir(path: &Path) -> Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "工作台活跃实例索引目录必须是普通目录且不可为符号链接",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "工作台活跃实例索引目录须为当前账号私有权限（0700）",
            ));
        }
    }
    Ok(true)
}

fn verify_private_entry_file(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 16 * 1024 {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return false;
        }
    }
    true
}

fn prune_stale_entry_if_unchanged(entry_file: &Path, expected_instance_id: &str) {
    if !verify_private_entry_file(entry_file) {
        return;
    }
    let Ok(bytes) = fs::read(entry_file) else {
        return;
    };
    if let Ok(parsed) = serde_json::from_slice::<RegistryEntry>(&bytes)
        && parsed.instance_id == expected_instance_id
    {
        let _ = fs::remove_file(entry_file);
    }
}

fn extract_port_from_origin(origin: &str) -> u16 {
    origin
        .strip_prefix("http://127.0.0.1:")
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(0)
}

fn build_live_instance(
    session: DirectNodeSession,
    started_at: Option<String>,
    source_kind: String,
    repo_roots: &BTreeSet<String>,
) -> Option<LiveInstance> {
    let summary_val = session.call("/api/instance-summary", None).ok()?;
    let summary: InstanceSummaryPayload = serde_json::from_value(summary_val).ok()?;
    if summary.database_id != session.database_id() || summary.instance_id != session.instance_id()
    {
        return None;
    }
    let matches_current_repo = !repo_roots.is_empty()
        && summary
            .projects
            .iter()
            .any(|p| p.active && repo_roots.contains(&normalize_compare_path(&p.root_path)));
    let port = extract_port_from_origin(session.origin());
    Some(LiveInstance {
        data_dir: PathBuf::from(&summary.data_dir),
        data_dir_str: summary.data_dir,
        database_id: summary.database_id,
        instance_id: summary.instance_id,
        pid: summary.pid,
        port,
        started_at,
        is_default: summary.is_default,
        source_kind,
        project_count: summary.project_count,
        spec_count: summary.spec_count,
        projects: summary.projects,
        specs: summary.specs,
        matches_current_repo,
        session,
    })
}

pub(crate) fn discover_live_instances(
    repo_root: Option<&Path>,
    include_home_related: bool,
) -> Result<DiscoveryReport> {
    let default_data_dir = super::store::resolve_data_dir(None)?;
    let repo_roots: BTreeSet<String> = match repo_root {
        Some(r) if include_home_related => collect_home_related_roots(r),
        Some(r) => {
            let mut set = BTreeSet::new();
            set.insert(normalize_compare_path(&canonical_string(r)));
            set
        }
        None => BTreeSet::new(),
    };

    let mut by_dir: BTreeMap<String, LiveInstance> = BTreeMap::new();
    let mut skipped_timeouts = Vec::new();

    let reg_dir = registry_dir()?;
    if verify_private_dir(&reg_dir)?
        && let Ok(entries) = fs::read_dir(&reg_dir)
    {
        for entry_res in entries.flatten() {
            let file_path = entry_res.path();
            if file_path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if !verify_private_entry_file(&file_path) {
                continue;
            }
            let Ok(bytes) = fs::read(&file_path) else {
                continue;
            };
            let Ok(entry) = serde_json::from_slice::<RegistryEntry>(&bytes) else {
                let _ = fs::remove_file(&file_path);
                continue;
            };
            if entry.schema_version != 1 || !Path::new(&entry.data_dir).is_absolute() {
                prune_stale_entry_if_unchanged(&file_path, &entry.instance_id);
                continue;
            }
            if is_pid_confirmed_dead(entry.pid) {
                prune_stale_entry_if_unchanged(&file_path, &entry.instance_id);
                continue;
            }

            let candidate_dir = PathBuf::from(&entry.data_dir);
            match DirectNodeSession::try_connect_probe(&candidate_dir) {
                ProbeOutcome::Live(direct) => {
                    let live_port = extract_port_from_origin(direct.origin());
                    if direct.database_id() != entry.database_id
                        || direct.instance_id() != entry.instance_id
                        || (entry.port > 0 && live_port != entry.port)
                    {
                        prune_stale_entry_if_unchanged(&file_path, &entry.instance_id);
                        continue;
                    }
                    if let Some(live) = build_live_instance(
                        *direct,
                        Some(entry.started_at),
                        entry.source_kind,
                        &repo_roots,
                    ) {
                        let _ = entry.is_default;
                        let key = normalize_compare_path(&live.data_dir_str);
                        by_dir.insert(key, live);
                    } else {
                        prune_stale_entry_if_unchanged(&file_path, &entry.instance_id);
                    }
                }
                ProbeOutcome::ConfirmedDead => {
                    prune_stale_entry_if_unchanged(&file_path, &entry.instance_id);
                }
                ProbeOutcome::TimedOut => {
                    skipped_timeouts.push(entry.data_dir);
                }
            }
        }
    }

    // Also probe the default data directory directly (covers any running default instance not yet in the registry).
    let default_key = normalize_compare_path(&canonical_string(&default_data_dir));
    if !by_dir.contains_key(&default_key) && default_data_dir.is_dir() {
        match DirectNodeSession::try_connect_probe(&default_data_dir) {
            ProbeOutcome::Live(direct) => {
                if let Some(live) =
                    build_live_instance(*direct, None, "default".to_owned(), &repo_roots)
                {
                    let key = normalize_compare_path(&live.data_dir_str);
                    by_dir.insert(key, live);
                }
            }
            ProbeOutcome::TimedOut => {
                skipped_timeouts.push(default_data_dir.to_string_lossy().into_owned());
            }
            ProbeOutcome::ConfirmedDead => {}
        }
    }

    let instances: Vec<LiveInstance> = by_dir.into_values().collect();
    Ok(DiscoveryReport {
        instances,
        skipped_timeouts,
        default_data_dir,
    })
}

pub(crate) fn format_instances_json(
    report: &DiscoveryReport,
    queried_root: Option<&Path>,
) -> Value {
    let items: Vec<Value> = report
        .instances
        .iter()
        .map(|inst| {
            json!({
                "dataDir": inst.data_dir_str,
                "databaseId": inst.database_id,
                "instanceId": inst.instance_id,
                "isDefault": inst.is_default,
                "port": inst.port,
                "pid": inst.pid,
                "startedAt": inst.started_at,
                "sourceKind": inst.source_kind,
                "projectCount": inst.project_count,
                "specCount": inst.spec_count,
                "matchesCurrentRepo": inst.matches_current_repo,
                "commandHint": format!("yss workbench --data-dir {}", shell_quote_data_dir(&inst.data_dir_str)),
            })
        })
        .collect();
    json!({
        "defaultDataDir": canonical_string(&report.default_data_dir),
        "queriedRoot": queried_root.map(canonical_string),
        "total": items.len(),
        "items": items,
        "skippedTimeouts": report.skipped_timeouts,
    })
}

pub(crate) fn ambiguous_workbench_error(
    reason: &str,
    candidates: &[&LiveInstance],
    include_default_offline: Option<&Path>,
) -> YssError {
    let mut candidate_json = Vec::new();
    let mut hint_lines = Vec::new();

    if let Some(def) = include_default_offline {
        let def_str = canonical_string(def);
        let cmd = format!(
            "yss workbench --data-dir {}",
            shell_quote_data_dir(&def_str)
        );
        candidate_json.push(json!({
            "dataDir": def_str,
            "isDefault": true,
            "running": false,
            "commandHint": cmd,
        }));
        hint_lines.push(format!("- [默认目录（未运行）] {def_str} -> {cmd}"));
    }

    for inst in candidates {
        let cmd = format!(
            "yss workbench --data-dir {}",
            shell_quote_data_dir(&inst.data_dir_str)
        );
        candidate_json.push(json!({
            "dataDir": inst.data_dir_str,
            "databaseId": inst.database_id,
            "isDefault": inst.is_default,
            "running": true,
            "port": inst.port,
            "pid": inst.pid,
            "projectCount": inst.project_count,
            "specCount": inst.spec_count,
            "sourceKind": inst.source_kind,
            "matchesCurrentRepo": inst.matches_current_repo,
            "commandHint": cmd,
        }));
        let tag = if inst.is_default {
            "默认目录（运行中）"
        } else {
            "自定义目录（运行中）"
        };
        hint_lines.push(format!(
            "- [{tag}] {}（端口 {}，{} 条 Spec）-> {cmd}",
            inst.data_dir_str, inst.port, inst.spec_count
        ));
    }

    let hint = format!(
        "请通过 --data-dir 或环境变量 YSS_WORKBENCH_DATA_DIR 明确指定目标工作台：\n{}",
        hint_lines.join("\n")
    );
    YssError::new(ErrorCode::AmbiguousWorkbench, reason)
        .context("hint", hint)
        .details(json!({ "candidates": candidate_json }))
}

fn validate_lexical_relative_source(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "主规格路径不能为空或包含非法字符",
        ));
    }
    if trimmed.contains(':') {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "主规格相对路径不能包含盘符或冒号",
        ));
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "主规格相对路径不能以 / 开头",
        ));
    }
    let mut parts = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.eq_ignore_ascii_case(".git") {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "主规格路径不允许包含 .. 或 .git 路径段",
            ));
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return Err(YssError::new(ErrorCode::UnsafePath, "主规格路径不能为空"));
    }
    Ok(parts.join("/"))
}

fn verify_no_symlinks_under_root(root: &Path, rel_posix: &str) -> Result<()> {
    let mut cur = root.to_path_buf();
    for seg in rel_posix.split('/') {
        cur.push(seg);
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(YssError::new(
                        ErrorCode::UnsafePath,
                        "主规格路径不允许包含符号链接",
                    )
                    .at(rel_posix));
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // Allow deleted registered source files so spec-status can still diagnose sourceHealth: missing.
                break;
            }
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

pub(crate) fn resolve_explicit_root(root: &Path) -> Result<PathBuf> {
    let abs = crate::fs::absolute(root)?;
    let meta = fs::symlink_metadata(&abs).map_err(|_| {
        YssError::new(ErrorCode::InvalidInput, "指定的工程根目录不存在或不可访问").at(abs.display())
    })?;
    if meta.file_type().is_symlink() {
        return Err(
            YssError::new(ErrorCode::UnsafePath, "工程根目录不能是符号链接").at(abs.display()),
        );
    }
    if !meta.is_dir() {
        return Err(YssError::new(ErrorCode::UnsafePath, "工程根目录不是目录").at(abs.display()));
    }
    let canon = fs::canonicalize(&abs)?;
    Ok(canon)
}

pub(crate) fn normalize_spec_source_path(
    explicit_root: Option<&Path>,
    raw_source: &str,
) -> Result<NormalizedSpecSource> {
    let trimmed = raw_source.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "主规格路径不能为空或包含非法字符",
        ));
    }

    let (root, cwd_rel_opt) = if let Some(r) = explicit_root {
        (resolve_explicit_root(r)?, None)
    } else {
        let cwd = env::current_dir()?;
        let cwd_canon = fs::canonicalize(&cwd)?;
        if let Some(git_root) = detect_git_root(&cwd_canon) {
            let rel = cwd_canon
                .strip_prefix(&git_root)
                .ok()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| {
                    p.components()
                        .filter_map(|c| match c {
                            Component::Normal(os) => os.to_str(),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("/")
                })
                .filter(|s| !s.is_empty());
            (git_root, rel)
        } else {
            (cwd_canon, None)
        }
    };

    let root_str = canonical_string(&root);
    let raw_path = Path::new(trimmed);
    let chosen_rel = if raw_path.is_absolute() {
        // Reject explicit .. components before stripping
        if raw_path
            .components()
            .any(|c| matches!(c, Component::ParentDir))
        {
            return Err(YssError::new(
                ErrorCode::UnsafePath,
                "主规格路径不允许包含 .. 路径段",
            ));
        }
        // Check symlink on existing path or prefix
        let stripped: PathBuf = match raw_path.strip_prefix(&root) {
            Ok(p) => p.to_path_buf(),
            Err(_) => {
                let canon_parent = raw_path
                    .parent()
                    .and_then(|p| fs::canonicalize(p).ok())
                    .map(|p| match raw_path.file_name() {
                        Some(f) => p.join(f),
                        None => p,
                    });
                match canon_parent
                    .as_deref()
                    .and_then(|p| p.strip_prefix(&root).ok())
                {
                    Some(p) => p.to_path_buf(),
                    None => {
                        return Err(YssError::new(
                            ErrorCode::UnsafePath,
                            "主规格绝对路径必须位于目标工程根目录内",
                        )
                        .at(trimmed));
                    }
                }
            }
        };
        let rel_str = stripped.to_string_lossy().replace('\\', "/");
        let valid = validate_lexical_relative_source(&rel_str)?;
        verify_no_symlinks_under_root(&root, &valid)?;
        valid
    } else {
        let cand_from_root = validate_lexical_relative_source(trimmed)?;
        verify_no_symlinks_under_root(&root, &cand_from_root)?;
        if let Some(cwd_rel) = cwd_rel_opt {
            let combined = format!("{cwd_rel}/{cand_from_root}");
            let cand_from_cwd = validate_lexical_relative_source(&combined)?;
            verify_no_symlinks_under_root(&root, &cand_from_cwd)?;
            if cand_from_root != cand_from_cwd {
                let root_exists = fs::symlink_metadata(root.join(&cand_from_root)).is_ok();
                let cwd_exists = fs::symlink_metadata(root.join(&cand_from_cwd)).is_ok();
                if root_exists && cwd_exists {
                    return Err(YssError::new(
                        ErrorCode::InvalidInput,
                        format!(
                            "主规格路径 `{trimmed}` 在仓库根（{cand_from_root}）与当前子目录（{cand_from_cwd}）下均存在对应文件，存在歧义；请改传完整仓库相对路径或显式 --root"
                        ),
                    ));
                }
                if cwd_exists && !root_exists {
                    cand_from_cwd
                } else {
                    cand_from_root
                }
            } else {
                cand_from_root
            }
        } else {
            cand_from_root
        }
    };

    Ok(NormalizedSpecSource {
        root,
        root_str,
        source: chosen_rel,
    })
}

pub(crate) fn instance_has_repo(
    inst: &LiveInstance,
    repo_root: &Path,
    include_home_related: bool,
    include_inactive: bool,
) -> bool {
    let target_roots = if include_home_related {
        collect_home_related_roots(repo_root)
    } else {
        let mut s = BTreeSet::new();
        s.insert(normalize_compare_path(&canonical_string(repo_root)));
        s
    };
    inst.projects.iter().any(|p| {
        (include_inactive || p.active)
            && target_roots.contains(&normalize_compare_path(&p.root_path))
    })
}

pub(crate) fn instance_has_spec_id(inst: &LiveInstance, spec_id: &str) -> bool {
    inst.specs.iter().any(|s| s.id == spec_id)
}

pub(crate) fn instance_has_spec_source(
    inst: &LiveInstance,
    repo_root: &Path,
    source: &str,
    include_inactive: bool,
) -> bool {
    let target_root = normalize_compare_path(&canonical_string(repo_root));
    let target_src = source.to_lowercase();
    let project_ids: BTreeSet<&str> = inst
        .projects
        .iter()
        .filter(|p| {
            (include_inactive || p.active) && normalize_compare_path(&p.root_path) == target_root
        })
        .map(|p| p.id.as_str())
        .collect();
    if project_ids.is_empty() {
        return false;
    }
    inst.specs.iter().any(|s| {
        (include_inactive || s.active)
            && project_ids.contains(s.project_id.as_str())
            && s.source_path.to_lowercase() == target_src
    })
}

pub(crate) fn format_other_instances_hint(instances: &[LiveInstance]) -> String {
    if instances.is_empty() {
        return String::new();
    }
    let parts: Vec<String> = instances
        .iter()
        .map(|inst| {
            format!(
                "{}（{} 条 Spec，端口 {}）",
                inst.data_dir_str, inst.spec_count, inst.port
            )
        })
        .collect();
    format!(
        "当前本机运行中的其他工作台实例：{}；可运行 `yss workbench instances --json` 查看全部实例并用 --data-dir 指定。",
        parts.join("；")
    )
}
