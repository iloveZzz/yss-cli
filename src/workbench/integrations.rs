use super::{
    jobs::{JobManager, JobRecord},
    process, sources,
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, Root},
    model::{RelPath, Sha256},
    project::ISSUE_TRACKER_PATH,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

mod agent_projects;
pub(super) use agent_projects::{
    agent_projects, check_home_writes, checkout_origin, repository_key, set_grok_edit_preference,
    verify_grok_edit,
};

fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}
fn lock(store: &Arc<Mutex<Store>>) -> Result<std::sync::MutexGuard<'_, Store>> {
    store.lock().map_err(|_| invalid("工作台存储锁异常"))
}
fn text(root: &Root, path: &str) -> Result<String> {
    let checked = root.read_checked(&RelPath::new(path)?, 2 * 1024 * 1024)?;
    String::from_utf8(checked.bytes).map_err(|_| invalid("资料必须为 UTF-8"))
}

pub(super) fn home_map_text(root: &Root, path: &str) -> Result<String> {
    text(root, path).map_err(|mut error| {
        if error
            .context
            .get("kind")
            .is_some_and(|kind| kind == "NotFound")
        {
            error.message = "找不到仓库地图文件".into();
            return error.context("reason", "home_map_unreadable").context(
                "hint",
                "核对 Home 根目录和地图相对路径，确认 REPOSITORIES.md 或指定的 README 存在。",
            );
        }
        if error.message == "资料必须为 UTF-8" {
            error.message = "无法读取仓库地图的文字编码".into();
            return error
                .context("reason", "home_map_unreadable")
                .context("hint", "将仓库地图保存为 UTF-8 文本后，重新读取。");
        }
        error
            .context
            .entry("reason".into())
            .or_insert_with(|| "home_map_unreadable".into());
        error
    })
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HomeRow {
    pub id: String,
    pub responsibility: String,
    pub git: String,
    pub documents: String,
    pub relations: String,
    #[serde(default)]
    pub hints: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_only: bool,
}
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ColumnMapping {
    pub id: Option<String>,
    pub responsibility: Option<String>,
    pub git: Option<String>,
    pub documents: Option<String>,
    pub relations: Option<String>,
    pub hints: Option<String>,
    pub access: Option<String>,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportHome {
    pub root: String,
    pub source_path: Option<String>,
    pub column_mapping: Option<ColumnMapping>,
    pub rows: Option<Vec<HomeRow>>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HomeImport {
    pub id: String,
    pub root: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub source_path: String,
    pub source_digest: String,
    pub rows: Vec<HomeRow>,
    pub warnings: Vec<String>,
    pub requires_review: bool,
    pub imported_at: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HomeBinding {
    pub entry_id: String,
    pub root_path: String,
    #[serde(default)]
    pub project_id: Option<String>,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BindHome {
    pub home_id: String,
    pub source_digest: String,
    pub bindings: Vec<HomeBinding>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BoundHome {
    pub(super) home_id: String,
    pub source_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rows_digest: Option<String>,
    pub(super) bindings: Vec<HomeBinding>,
    pub updated_at: String,
}
fn cells(line: &str) -> Vec<String> {
    line.trim()
        .trim_matches('|')
        .split('|')
        .map(|s| s.trim().trim_matches('`').to_owned())
        .collect()
}
fn index(headers: &[String], explicit: &Option<String>, aliases: &[&str]) -> Option<usize> {
    headers.iter().position(|h| {
        explicit
            .as_ref()
            .map_or_else(|| aliases.contains(&h.as_str()), |e| e == h)
    })
}
fn parse_rows(source: &str, mapping: &ColumnMapping) -> (Vec<HomeRow>, Vec<String>) {
    let lines: Vec<_> = source.lines().collect();
    let mut rows = Vec::new();
    let mut warnings = Vec::new();
    for (line_number, line) in lines.iter().enumerate() {
        if !line.trim().starts_with('|') {
            continue;
        }
        let headers = cells(line);
        let Some(id) = index(&headers, &mapping.id, &["仓库标识", "工程标识", "标识"])
        else {
            continue;
        };
        let responsibility = index(&headers, &mapping.responsibility, &["职责"]);
        let git = index(
            &headers,
            &mapping.git,
            &["Git 身份", "Git 身份与子路径", "已核实的 Git 身份"],
        );
        let documents = index(
            &headers,
            &mapping.documents,
            &["资料入口", "资料入口示意", "资料入口（路径属于所列仓）"],
        );
        let relations = index(
            &headers,
            &mapping.relations,
            &["关联", "已知关系示意", "关系与查找提示"],
        );
        let hints = index(&headers, &mapping.hints, &["查找提示（可选）", "查找提示"]);
        let access = index(&headers, &mapping.access, &["托管与权限"]);
        if responsibility.is_none() || git.is_none() || documents.is_none() || relations.is_none() {
            // “标识” is also used by unrelated tables elsewhere in a Home document.
            if mapping.id.is_some() || headers[id] != "标识" || git.is_some() {
                warnings.push(format!("第 {} 行表头需要核对字段映射", line_number + 1));
            }
            continue;
        }
        let mut first = true;
        for row in lines
            .iter()
            .skip(line_number + 1)
            .take_while(|l| l.trim().starts_with('|'))
        {
            let values = cells(row);
            if first
                && values
                    .iter()
                    .all(|c| c.chars().all(|ch| matches!(ch, '-' | ':' | ' ')))
            {
                first = false;
                continue;
            }
            first = false;
            if values.len() != headers.len() {
                warnings.push(format!(
                    "第 {} 行之后存在列数不一致，请提供核对行",
                    line_number + 1
                ));
                continue;
            }
            let get = |i: Option<usize>| i.and_then(|i| values.get(i)).cloned().unwrap_or_default();
            rows.push(HomeRow {
                id: values[id].clone(),
                responsibility: get(responsibility),
                git: get(git),
                documents: get(documents),
                relations: get(relations),
                hints: get(hints),
                read_only: get(access)
                    .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '-')
                    .any(|word| word == "read-only-ref"),
            });
        }
    }
    if rows.is_empty() {
        warnings.push("未可靠识别仓库地图，请提供字段映射或人工核对后的 rows".into());
    }
    for row in &rows {
        if row_remote(row).is_none() {
            warnings.push(format!(
                "{} 的 Git 身份需要人工核对，请提供核对后的 rows",
                row.id
            ));
        }
        if row_subpath(row).is_err() {
            warnings.push(format!(
                "{} 的仓内子路径需要人工核对，请提供核对后的 rows",
                row.id
            ));
        }
    }
    (rows, warnings)
}
fn validate_rows(rows: &[HomeRow]) -> Result<()> {
    if rows.len() > 256 {
        return Err(invalid("仓库地图最多导入256行"));
    }
    let mut ids = std::collections::BTreeSet::new();
    for row in rows {
        if row.id.trim().is_empty() || row.id.len() > 128 || !ids.insert(&row.id) {
            return Err(invalid("地图标识需要非空且唯一"));
        }
        for value in [
            &row.id,
            &row.responsibility,
            &row.git,
            &row.documents,
            &row.relations,
            &row.hints,
        ] {
            if value.len() > 8192 || value.chars().any(|c| c.is_control() && !matches!(c, '\t')) {
                return Err(invalid("仓库地图字段过长或包含控制字符"));
            }
        }
        for candidate in row.git.split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '`' | '<' | '>' | '(' | ')' | '[' | ']' | '；' | '，' | ';' | ','
                )
        }) {
            if candidate.contains("://")
                && reqwest::Url::parse(candidate).is_ok_and(|u| {
                    u.password().is_some()
                        || u.query().is_some()
                        || u.fragment().is_some()
                        || (!u.username().is_empty()
                            && !(u.scheme() == "ssh" && u.username() == "git"))
                })
            {
                return Err(invalid("Git 身份不得包含凭据"));
            }
        }
    }
    Ok(())
}
pub fn import_home(store: &Arc<Mutex<Store>>, request: ImportHome) -> Result<HomeImport> {
    if !Path::new(&request.root).is_absolute() {
        return Err(invalid("Home目录必须为绝对路径"));
    }
    let root = Root::open(Path::new(&request.root))?;
    let path = match request.source_path {
        Some(path) => path,
        None => {
            if root.inspect(&RelPath::new("REPOSITORIES.md")?)? == crate::fs::FileSnapshot::Missing
            {
                "README.md".into()
            } else {
                "REPOSITORIES.md".into()
            }
        }
    };
    let source = home_map_text(&root, &path)?;
    let (rows, warnings) = match request.rows {
        Some(mut rows) => {
            let (source_rows, _) = parse_rows(&source, &ColumnMapping::default());
            for row in &mut rows {
                row.read_only |= source_rows.iter().any(|original| {
                    original.read_only
                        && (original.id == row.id || same_home_project(original, row))
                });
            }
            (rows, Vec::new())
        }
        None => parse_rows(&source, &request.column_mapping.unwrap_or_default()),
    };
    validate_rows(&rows)?;
    root.revalidate()?;
    let existing = lock(store)?
        .records::<HomeImport>("homeImport")?
        .into_iter()
        .find(|h| {
            fs::alias_key(&h.root) == fs::alias_key(&root.path.to_string_lossy())
                && h.source_path == path
        });
    let home = HomeImport {
        id: existing.map_or_else(fs::unique_id, |h| Ok(h.id))?,
        root: root.path.display().to_string(),
        name: home_title(&source),
        source_path: path,
        source_digest: Sha256::of(source.as_bytes()).as_str().into(),
        requires_review: !warnings.is_empty(),
        rows,
        warnings,
        imported_at: sources::now(),
    };
    lock(store)?.put_record("homeImport", &home.id, &home)?;
    Ok(home)
}
pub fn homes(store: &Arc<Mutex<Store>>, cancel: &Cancellation) -> Result<Value> {
    let (imports, bindings, projects) = {
        let mut store = lock(store)?;
        (
            store.records::<HomeImport>("homeImport")?,
            store.records::<BoundHome>("homeBinding")?,
            store.state().projects.clone(),
        )
    };
    let mut views = Vec::new();
    for home in imports {
        let current =
            Root::open(Path::new(&home.root)).and_then(|r| home_map_text(&r, &home.source_path));
        let binding = bindings.iter().find(|b| b.home_id == home.id);
        let stale = home_stale(&home, binding, current.as_deref().ok())?;
        let mut view = serde_json::to_value(&home).map_err(|_| invalid("无法编码Home"))?;
        view["name"] = json!(current.as_deref().ok().and_then(home_title).or(home.name));
        let mut project_ids = std::collections::BTreeSet::new();
        for project in &projects {
            if fs::alias_key(&project.root_path) == fs::alias_key(&home.root) {
                project_ids.insert(&project.id);
            }
        }
        let mut binding_views = Vec::new();
        for entry in binding.into_iter().flat_map(|binding| &binding.bindings) {
            cancel.check()?;
            let root = Root::open(Path::new(&entry.root_path));
            let row = home.rows.iter().find(|row| row.id == entry.entry_id);
            let check = match (&root, row) {
                (Ok(root), Some(row)) if !stale => {
                    Some(verify_home_binding_root(row, root, cancel))
                }
                _ => None,
            };
            cancel.check()?;
            if check.as_ref().is_some_and(Result::is_ok)
                && let Some(project) = projects
                    .iter()
                    .find(|project| agent_projects::binding_matches(entry, project))
            {
                project_ids.insert(&project.id);
            }
            binding_views.push(json!({
                "entryId": entry.entry_id,
                "rootPath": entry.root_path,
                "projectId": entry.project_id,
                "available": root.is_ok(),
                "identityMismatch": check.is_some_and(|check| check.is_err()),
            }));
        }
        view["projectIds"] = json!(project_ids);
        view["stale"] = json!(stale);
        view["bindings"] = json!(binding_views);
        view["sourceError"] = json!(current.err());
        views.push(view);
    }
    Ok(json!({"homes":views}))
}

fn home_title(source: &str) -> Option<String> {
    let title = source
        .lines()
        .take(20)
        .find_map(|line| line.trim().strip_prefix("# "))?
        .trim();
    let title = ["产品仓库地图", "仓库地图"]
        .into_iter()
        .find_map(|suffix| title.strip_suffix(suffix))
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .unwrap_or(title);
    (!title.is_empty() && title.chars().count() <= 128).then(|| title.to_owned())
}

fn same_home_project(left: &HomeRow, right: &HomeRow) -> bool {
    row_remote(left).is_some_and(|remote| row_remote(right).as_ref() == Some(&remote))
        && row_subpath(left).is_ok_and(|path| row_subpath(right).is_ok_and(|other| path == other))
}

fn home_rows_digest(home: &HomeImport) -> Result<String> {
    let bytes = serde_json::to_vec(&home.rows).map_err(|_| invalid("无法编码 Home 地图行"))?;
    Ok(Sha256::of(&bytes).as_str().to_owned())
}

pub(super) fn home_stale(
    home: &HomeImport,
    binding: Option<&BoundHome>,
    current: Option<&str>,
) -> Result<bool> {
    let rows_digest = home_rows_digest(home)?;
    Ok(home.requires_review
        || current.is_none_or(|text| Sha256::of(text.as_bytes()).as_str() != home.source_digest)
        || binding.is_some_and(|binding| {
            binding.source_digest != home.source_digest
                || match &binding.rows_digest {
                    Some(digest) => digest != &rows_digest,
                    None => binding.updated_at < home.imported_at,
                }
        }))
}
fn remote_identity(raw: &str) -> Option<String> {
    let raw = raw.trim().trim_matches('`');
    let parsed = if raw.contains("://") {
        reqwest::Url::parse(raw).ok()?
    } else if let Some((host, path)) = raw.strip_prefix("git@").and_then(|s| s.split_once(':')) {
        reqwest::Url::parse(&format!("ssh://{host}/{path}")).ok()?
    } else {
        return None;
    };
    if parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || (!parsed.username().is_empty() && parsed.username() != "git")
    {
        return None;
    }
    Some(
        format!(
            "{}{}{}",
            parsed.host_str()?,
            parsed.port().map(|p| format!(":{p}")).unwrap_or_default(),
            parsed.path().trim_end_matches('/').trim_end_matches(".git")
        )
        .to_ascii_lowercase(),
    )
}
pub(super) fn row_remote(row: &HomeRow) -> Option<String> {
    row.git
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '`' | '<' | '>' | '(' | ')' | '；' | '，' | ';' | ',')
        })
        .find_map(remote_identity)
}
pub(super) fn row_subpath(row: &HomeRow) -> Result<Option<String>> {
    let mut explicit = None;
    for suffix in row.git.split("子路径").skip(1) {
        let Some(value) = suffix
            .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '：'))
            .strip_prefix('`')
        else {
            continue;
        };
        // Imported table cells may already have had their outer backticks removed.
        let path = value
            .split('`')
            .next()
            .unwrap_or("")
            .trim()
            .trim_end_matches('/');
        if path != "." && RelPath::new(path).is_err() {
            return Err(invalid("地图中的仓内子路径无效").at(&row.id));
        }
        if explicit.replace(path).is_some() {
            return Err(invalid("地图中的仓内子路径不唯一").at(&row.id));
        }
    }
    if let Some(path) = explicit {
        return Ok(Some(path.to_owned()));
    }
    let paths: Vec<_> = row
        .git
        .split('`')
        .map(|part| part.trim().trim_end_matches('/'))
        .filter(|part| {
            *part == "."
                || (part.contains('/')
                    && !part.contains(":")
                    && !part.chars().any(char::is_whitespace)
                    && RelPath::new(*part).is_ok())
        })
        .collect();
    if paths.len() == 1 {
        Ok(Some(paths[0].to_owned()))
    } else {
        Ok(None)
    }
}
pub(super) fn verify_home_binding_root(
    row: &HomeRow,
    actual: &Root,
    cancel: &Cancellation,
) -> Result<()> {
    if let Some(expected) = row_remote(row) {
        let output = process::run(
            "git",
            &[
                "-C".into(),
                actual.path.display().to_string(),
                "remote".into(),
                "get-url".into(),
                "origin".into(),
            ],
            cancel,
            Duration::from_secs(10),
        )
        .map_err(|mut error| {
            error.message = "无法读取绑定工程的 Git origin".into();
            error.context("entryId", &row.id).context(
                "hint",
                "确认所选目录属于这个工程，并在该仓库中检查 Git 的 origin 远端。",
            )
        })?;
        let found = std::str::from_utf8(&output).ok().and_then(remote_identity);
        if found.as_ref() != Some(&expected) {
            return Err(
                YssError::new(ErrorCode::Conflict, "绑定目录的 Git 远端与地图不一致")
                    .at(&row.id)
                    .context("entryId", &row.id)
                    .context(
                        "hint",
                        "选择地图所列仓库的本机检出目录，或核对地图中的仓库地址。",
                    ),
            );
        }
    }
    if let Some(subpath) = row_subpath(row)? {
        let output = process::run(
            "git",
            &[
                "-C".into(),
                actual.path.display().to_string(),
                "rev-parse".into(),
                "--show-toplevel".into(),
            ],
            cancel,
            Duration::from_secs(10),
        )?;
        let git_root = std::str::from_utf8(&output)
            .map_err(|_| invalid("Git根目录不是UTF-8"))?
            .trim();
        let expected = if subpath == "." {
            Path::new(git_root).to_path_buf()
        } else {
            Path::new(git_root).join(subpath)
        };
        if fs::absolute(&expected)? != actual.path {
            return Err(
                YssError::new(ErrorCode::Conflict, "绑定目录与地图中的仓内子路径不一致")
                    .at(&row.id)
                    .context("entryId", &row.id)
                    .context("hint", "请按地图填写仓库根目录或指定的仓内工程子目录。"),
            );
        }
    }
    actual.revalidate()
}
pub fn bind_home(store: &Arc<Mutex<Store>>, mut request: BindHome) -> Result<Value> {
    let home: HomeImport = lock(store)?
        .record("homeImport", &request.home_id)?
        .ok_or_else(|| invalid("Home导入记录不存在"))?;
    let root = Root::open(Path::new(&home.root))?;
    let source = home_map_text(&root, &home.source_path)?;
    if home.source_digest != request.source_digest
        || Sha256::of(source.as_bytes()).as_str() != request.source_digest
    {
        return Err(YssError::new(ErrorCode::ConcurrentChange, "仓库地图已变化")
            .context("reason", "home_map_changed")
            .context(
                "hint",
                "重新读取地图并核对受影响的条目。仍有相同标识的条目会保留已填目录。",
            ));
    }
    if home.requires_review {
        return Err(invalid("请先用字段映射或核对行完成地图导入"));
    }
    let mut entries = std::collections::BTreeSet::new();
    for binding in &request.bindings {
        let row = home
            .rows
            .iter()
            .find(|r| r.id == binding.entry_id)
            .ok_or_else(|| invalid("地图行不存在"))?;
        if !entries.insert(&binding.entry_id) {
            return Err(invalid("同一地图行只能绑定一次"));
        }
        if !Path::new(&binding.root_path).is_absolute() {
            return Err(invalid("绑定工程目录必须为绝对路径"));
        }
        let actual = Root::open(Path::new(&binding.root_path))
            .map_err(|error| error.context("entryId", &binding.entry_id))?;
        verify_home_binding_root(row, &actual, &Cancellation::new())?;
    }
    root.revalidate()?;
    // All source, path and remote checks finish before registering local targets.
    // A retry reuses records by root when a later registration or cache save failed.
    for binding in &mut request.bindings {
        let mut store = lock(store)?;
        let existing = store
            .state()
            .projects
            .iter()
            .find(|project| fs::alias_key(&project.root_path) == fs::alias_key(&binding.root_path))
            .map(|project| project.id.clone());
        binding.project_id = match existing {
            Some(id) => Some(id),
            None => {
                let revision = store.state().revision;
                let result = super::service::mutate(
                    &mut store,
                    super::model::MutationRequest {
                        expected_revision: revision,
                        expected_target: None,
                        request_id: None,
                        action: super::model::Action::AddProject {
                            root_path: binding.root_path.clone(),
                            name: Some(binding.entry_id.clone()),
                        },
                    },
                )?;
                result.project_id
            }
        };
    }
    let record = BoundHome {
        home_id: home.id.clone(),
        source_digest: home.source_digest.clone(),
        rows_digest: Some(home_rows_digest(&home)?),
        bindings: request.bindings,
        updated_at: sources::now(),
    };
    lock(store)?.put_record("homeBinding", &home.id, &record)?;
    let mut result = json!(home);
    result["bindings"] = json!(record.bindings);
    result["stale"] = json!(false);
    result["boundAt"] = json!(record.updated_at);
    Ok(result)
}

pub fn tracker(root: &str) -> Result<Value> {
    let root = Root::open(Path::new(root))?;
    let path = ISSUE_TRACKER_PATH;
    if root.inspect(&RelPath::new(path)?)? == fs::FileSnapshot::Missing {
        return Ok(Value::Null);
    }
    let source = match text(&root, path) {
        Ok(source) => source,
        Err(error) if error.context.get("kind").is_some_and(|k| k == "NotFound") => {
            return Ok(Value::Null);
        }
        Err(error) => return Err(error),
    };
    let mut fields = BTreeMap::new();
    for line in source.lines() {
        let line = line.trim().trim_start_matches('-').trim();
        if let Some((key, value)) = line.split_once(':').or_else(|| line.split_once('：')) {
            let key = key.trim().trim_matches('`').to_ascii_lowercase();
            if [
                "platform",
                "provider",
                "host",
                "url",
                "project",
                "projectid",
                "projectpath",
                "repository",
                "root",
                "平台",
                "实例",
                "项目",
                "项目路径",
            ]
            .contains(&key.as_str())
            {
                let value = value.trim().trim_matches(['`', '\"', '\'']);
                let safe_url = if value.contains("://") {
                    reqwest::Url::parse(value).is_ok_and(|url| {
                        url.username().is_empty()
                            && url.password().is_none()
                            && url.query().is_none()
                    })
                } else {
                    true
                };
                if value.len() < 2048 && safe_url && !value.chars().any(char::is_control) {
                    fields.insert(key, value.to_owned());
                }
            }
        }
    }
    // 旧模板的 GitHub 空仓库和可选 root 只是占位。
    if fields.get("platform").map(String::as_str) == Some("github")
        && fields.get("repository").map(String::as_str) == Some("")
        && fields
            .keys()
            .all(|key| matches!(key.as_str(), "platform" | "repository" | "root"))
    {
        fields.clear();
    }
    Ok(json!({"sourcePath":path,"fields":fields,"sourceDigest":Sha256::of(source.as_bytes())}))
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    Github,
    Gitlab,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ExternalKind {
    Issue,
    PullRequest,
    Pipeline,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddExternal {
    pub provider: Provider,
    pub host: String,
    pub project: String,
    pub kind: ExternalKind,
    pub number: u64,
    pub project_id: Option<String>,
    pub spec_id: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalLink {
    pub id: String,
    #[serde(flatten)]
    pub target: AddExternal,
    pub status: String,
    pub last_attempt_at: Option<String>,
    pub last_success_at: Option<String>,
    pub last_error: Option<String>,
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_version: Option<String>,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefreshExternal {
    pub id: String,
    pub request_id: String,
}
pub(super) struct Instance {
    pub(super) origin: String,
    hostname: String,
}
fn instance(host: &str) -> Result<Instance> {
    let value = if host.contains("://") {
        host.to_owned()
    } else {
        format!("https://{host}")
    };
    let url = reqwest::Url::parse(&value).map_err(|_| invalid("实例地址无效"))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid("实例仅支持包含可选端口的HTTP(S)地址"));
    }
    let hostname = url
        .host_str()
        .ok_or_else(|| invalid("实例缺少主机名"))?
        .to_owned();
    Ok(Instance {
        origin: url.as_str().trim_end_matches('/').into(),
        hostname,
    })
}
pub(super) fn validate_external(target: &AddExternal) -> Result<Instance> {
    let host = instance(&target.host)?;
    if target.number == 0
        || target.project.len() > 512
        || target.project.split('/').count() < 2
        || !target.project.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        })
    {
        return Err(invalid("请输入明确的项目路径和正整数编号"));
    }
    if target.provider == Provider::Github && target.project.split('/').count() != 2 {
        return Err(invalid("GitHub项目应为owner/repository"));
    }
    Ok(host)
}
pub fn external_list(store: &Arc<Mutex<Store>>) -> Result<Vec<ExternalLink>> {
    lock(store)?.records("externalLink")
}
pub fn external_add(store: &Arc<Mutex<Store>>, mut target: AddExternal) -> Result<ExternalLink> {
    let instance = validate_external(&target)?;
    target.host = instance.origin;
    let mut store = lock(store)?;
    if let Some(id) = &target.project_id
        && !store.state().projects.iter().any(|p| &p.id == id)
    {
        return Err(invalid("关联工程不存在"));
    }
    let mut goal_version = None;
    if let Some(id) = &target.spec_id {
        let spec = store
            .state()
            .specs
            .iter()
            .find(|s| &s.id == id)
            .ok_or_else(|| invalid("关联Spec不存在"))?;
        let spec_id = spec.id.clone();
        let source_project_id = spec.project_id.clone();
        let records = super::progress::load(&mut store)?;
        let goal = super::progress::goal(&records, &spec_id);
        if let Some(project_id) = &target.project_id
            && project_id != &source_project_id
        {
            let linked = goal.is_some_and(|goal| {
                goal.goal
                    .participants
                    .iter()
                    .any(|participant| &participant.project_id == project_id)
            });
            if !linked {
                return Err(invalid("关联工程须属于此 Spec 的生命周期参与范围"));
            }
        }
        if target.kind != ExternalKind::Issue {
            goal_version = goal
                .filter(|goal| {
                    !super::progress::is_goal_canceled(&records, &spec_id, &goal.goal_version)
                })
                .map(|goal| goal.goal_version.clone());
        }
    }
    if let Some(found) = store
        .records::<ExternalLink>("externalLink")?
        .into_iter()
        .find(|r| {
            r.target.provider == target.provider
                && r.target.host == target.host
                && r.target.project == target.project
                && r.target.kind == target.kind
                && r.target.number == target.number
                && r.target.spec_id == target.spec_id
                && r.target.project_id == target.project_id
        })
    {
        return Ok(found);
    }
    let record = ExternalLink {
        id: fs::unique_id()?,
        target,
        status: "unread".into(),
        last_attempt_at: None,
        last_success_at: None,
        last_error: None,
        data: None,
        goal_version,
    };
    store.put_record("externalLink", &record.id, &record)?;
    Ok(record)
}
fn percent(value: &str) -> String {
    value
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-') {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
fn api(target: &AddExternal, path: &str, cancel: &Cancellation) -> Result<Value> {
    let instance = validate_external(target)?;
    let (program, prefix) = match target.provider {
        Provider::Github => (
            "gh",
            if instance.origin == "https://github.com" {
                "https://api.github.com".to_owned()
            } else {
                format!("{}/api/v3", instance.origin)
            },
        ),
        Provider::Gitlab => ("glab", format!("{}/api/v4", instance.origin)),
    };
    let endpoint = format!("{prefix}/{path}");
    let bytes = process::run(
        program,
        &[
            "api".into(),
            "--hostname".into(),
            instance.hostname,
            "--method".into(),
            "GET".into(),
            endpoint,
        ],
        cancel,
        Duration::from_secs(25),
    )?;
    serde_json::from_slice(&bytes)
        .map_err(|_| YssError::new(ErrorCode::Network, "外部服务返回了无效JSON"))
}
fn safe_scalar(value: &Value, key: &str) -> Value {
    match value.get(key) {
        Some(Value::String(s)) => {
            Value::String(s.chars().filter(|c| !c.is_control()).take(2048).collect())
        }
        Some(Value::Number(n)) => Value::Number(n.clone()),
        Some(Value::Bool(b)) => Value::Bool(*b),
        _ => Value::Null,
    }
}
fn summary(value: &Value) -> Value {
    let mut out = serde_json::Map::new();
    for key in [
        "id",
        "iid",
        "number",
        "title",
        "name",
        "state",
        "status",
        "conclusion",
        "updated_at",
        "created_at",
        "merged_at",
        "ref",
        "sha",
        "head_branch",
        "head_sha",
        "merge_commit_sha",
        "source_branch",
        "target_branch",
        "web_url",
        "merged",
    ] {
        let item = safe_scalar(value, key);
        if !item.is_null() {
            out.insert(key.into(), item);
        }
    }
    Value::Object(out)
}
fn paged(
    target: &AddExternal,
    path: &str,
    key: Option<&str>,
    cancel: &Cancellation,
) -> Result<Value> {
    let mut items = Vec::new();
    let mut truncated = false;
    for page in 1..=3 {
        cancel.check()?;
        let result = api(target, &format!("{path}?per_page=50&page={page}"), cancel)?;
        let page_items = key
            .and_then(|k| result.get(k))
            .unwrap_or(&result)
            .as_array()
            .ok_or_else(|| YssError::new(ErrorCode::Network, "外部服务列表格式无效"))?;
        items.extend(page_items.iter().map(summary));
        if page_items.len() < 50 {
            break;
        }
        if page == 3 {
            truncated = true;
        }
    }
    Ok(json!({"items":items,"truncated":truncated,"pageLimit":3}))
}
fn fetch(target: &AddExternal, cancel: &Cancellation) -> Result<Value> {
    let instance = validate_external(target)?;
    let base = match target.provider {
        Provider::Github => format!("repos/{}", target.project),
        Provider::Gitlab => format!("projects/{}", percent(&target.project)),
    };
    let segment = match (target.provider, target.kind) {
        (Provider::Github, ExternalKind::Issue) => "issues",
        (Provider::Github, ExternalKind::PullRequest) => "pulls",
        (Provider::Github, ExternalKind::Pipeline) => "actions/runs",
        (Provider::Gitlab, ExternalKind::Issue) => "issues",
        (Provider::Gitlab, ExternalKind::PullRequest) => "merge_requests",
        (Provider::Gitlab, ExternalKind::Pipeline) => "pipelines",
    };
    let path = format!("{base}/{segment}/{}", target.number);
    let value = api(target, &path, cancel)?;
    let mut data = summary(&value);
    let web_segment = match (target.provider, target.kind) {
        (Provider::Github, ExternalKind::Issue) => "issues",
        (Provider::Github, ExternalKind::PullRequest) => "pull",
        (Provider::Github, ExternalKind::Pipeline) => "actions/runs",
        (Provider::Gitlab, ExternalKind::Issue) => "-/issues",
        (Provider::Gitlab, ExternalKind::PullRequest) => "-/merge_requests",
        (Provider::Gitlab, ExternalKind::Pipeline) => "-/pipelines",
    };
    data["url"] = json!(format!(
        "{}/{}/{web_segment}/{}",
        instance.origin, target.project, target.number
    ));
    match (target.provider, target.kind) {
        (Provider::Github, ExternalKind::PullRequest) => {
            if let Some(sha) = value.pointer("/head/sha").and_then(Value::as_str)
                && (40..=64).contains(&sha.len())
                && sha.bytes().all(|b| b.is_ascii_hexdigit())
            {
                data["head_sha"] = json!(sha);
                data["source_branch"] = value.pointer("/head/ref").cloned().unwrap_or(Value::Null);
                data["target_branch"] = value.pointer("/base/ref").cloned().unwrap_or(Value::Null);
                data["checks"] = paged(
                    target,
                    &format!("{base}/commits/{sha}/check-runs"),
                    Some("check_runs"),
                    cancel,
                )?;
            }
        }
        (Provider::Github, ExternalKind::Pipeline) => {
            data["jobs"] = paged(target, &format!("{path}/jobs"), Some("jobs"), cancel)?
        }
        (Provider::Gitlab, ExternalKind::PullRequest) => {
            data["pipelines"] = paged(target, &format!("{path}/pipelines"), None, cancel)?
        }
        (Provider::Gitlab, ExternalKind::Pipeline) => {
            data["jobs"] = paged(target, &format!("{path}/jobs"), None, cancel)?
        }
        _ => {}
    }
    Ok(data)
}
fn update_external(store: &Arc<Mutex<Store>>, link: &mut ExternalLink) -> Result<()> {
    let mut store = lock(store)?;
    let Some(current) = store.record::<ExternalLink>("externalLink", &link.id)? else {
        return Err(invalid("外部关联已被删除"));
    };
    link.goal_version = current.goal_version;
    store.put_record("externalLink", &link.id, link)
}
pub fn external_refresh(manager: Arc<JobManager>, request: RefreshExternal) -> Result<JobRecord> {
    let link: ExternalLink = lock(&manager.store)?
        .record("externalLink", &request.id)?
        .ok_or_else(|| invalid("外部关联不存在"))?;
    manager.start(
        "externalRefresh".into(),
        format!("读取 {:?} #{}", link.target.kind, link.target.number),
        request.request_id,
        vec![format!("external/{}/{}", link.target.host, link.id)],
        move |context| {
            let mut link = link;
            let now = sources::now();
            if let Some(previous) = &link.last_attempt_at {
                let format = &time::format_description::well_known::Rfc3339;
                let previous = time::OffsetDateTime::parse(previous, format);
                let current = time::OffsetDateTime::parse(&now, format);
                if let (Ok(previous), Ok(current)) = (previous, current)
                    && current - previous < time::Duration::seconds(5)
                {
                    return Err(YssError::new(ErrorCode::Locked, "请间隔5秒后再次刷新"));
                }
            }
            link.last_attempt_at = Some(now);
            link.status = "refreshing".into();
            update_external(&context.store, &mut link)?;
            context.emit("query", json!({"id":link.id,"provider":link.target.provider,"host":link.target.host,"project":link.target.project}))?;
            match fetch(&link.target, &context.cancel) {
                Ok(data) => {
                    link.data = Some(data);
                    link.last_success_at = Some(sources::now());
                    link.last_error = None;
                    link.status = "current".into();
                    update_external(&context.store, &mut link)?;
                    Ok(json!(link))
                }
                Err(error) => {
                    link.status = if error.code == ErrorCode::Cancelled { "canceled" } else { "stale" }.into();
                    link.last_error = Some(error.message.clone());
                    update_external(&context.store, &mut link)?;
                    Err(error)
                }
            }
        },
    )
}
