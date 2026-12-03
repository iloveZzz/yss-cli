use super::{
    BoundHome, ColumnMapping, HomeBinding, HomeImport, HomeRow, home_map_text, home_stale,
    home_title, lock, parse_rows, remote_identity, row_remote, row_subpath,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{Root, RootIdentity, alias_key},
    model::Sha256,
    workbench::{agent_workspace, model::ProjectRecord, process, sources, store::Store},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

struct Checkout {
    head: String,
    branch: Option<String>,
    prefix: String,
    remote: Option<String>,
    repository_key: Option<Sha256>,
    repository_group_key: Option<Sha256>,
}

const GROK_EDIT_PREFERENCE: &str = "grokProjectEditor";

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct GrokEditPreference {
    root_path: String,
    root_identity: RootIdentity,
    repository_key: Option<Sha256>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    disabled: bool,
}

impl GrokEditPreference {
    fn new(root: &Root, project: &ProjectRecord, repository_key: Option<&Sha256>) -> Self {
        Self {
            root_path: project.root_path.clone(),
            root_identity: root.identity.clone(),
            repository_key: repository_key.cloned(),
            disabled: false,
        }
    }

    fn checkout(&self, project_id: &str) -> Sha256 {
        let identity = serde_json::to_vec(&(project_id, self)).expect("checkout identity");
        Sha256::of(&identity)
    }
}

fn stale_grok_checkout(project_id: &str) -> YssError {
    YssError::new(
        ErrorCode::ConcurrentChange,
        "主工程检出或默认编辑权限已变化，请重新核对",
    )
    .context("httpStatus", 409)
    .context("projectScopeChanged", true)
    .context("projectId", project_id)
}

pub(in crate::workbench) fn verify_grok_edit(
    store: &mut Store,
    project: &ProjectRecord,
    repository_key: Option<&Sha256>,
    checkout: &Sha256,
    use_default: bool,
) -> Result<()> {
    let stale = || stale_grok_checkout(&project.id);
    if !project.active {
        return Err(stale());
    }
    let root = Root::open(Path::new(&project.root_path)).map_err(|_| stale())?;
    let current = GrokEditPreference::new(&root, project, repository_key);
    if current.checkout(&project.id) != *checkout
        || (use_default
            && store
                .record::<GrokEditPreference>(GROK_EDIT_PREFERENCE, &project.id)?
                .is_some_and(|saved| saved != current))
    {
        return Err(stale());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::workbench) struct GrokEditSelection {
    checkout: Sha256,
    enabled: bool,
}

pub(in crate::workbench) fn set_grok_edit_preference(
    store: &Arc<Mutex<Store>>,
    spec_id: &str,
    selection: GrokEditSelection,
    cancel: &Cancellation,
) -> Result<Value> {
    let main = {
        let store = lock(store)?;
        let spec = sources::spec(store.state(), spec_id)?;
        sources::project(store.state(), &spec.project_id)?.clone()
    };
    let stale = || stale_grok_checkout(&main.id);
    if !main.active {
        return Err(stale());
    }
    let root = Root::open(Path::new(&main.root_path)).map_err(|_| stale())?;
    let checkout = Checkout::probe(&main, cancel)?;
    let mut current = GrokEditPreference::new(&root, &main, checkout.repository_key.as_ref());
    if current.checkout(&main.id) != selection.checkout {
        return Err(stale());
    }
    let mut store = lock(store)?;
    let spec = sources::spec(store.state(), spec_id)?;
    if sources::project(store.state(), &spec.project_id)? != &main {
        return Err(stale());
    }
    root.revalidate().map_err(|_| stale())?;
    current.disabled = !selection.enabled;
    store.put_record(GROK_EDIT_PREFERENCE, &main.id, &current)?;
    Ok(json!({"enabled":selection.enabled}))
}

pub(in crate::workbench) fn checkout_origin(
    root: &Path,
    cancel: &Cancellation,
) -> Result<Option<String>> {
    let mut command = crate::fs::git::command(root);
    command.args(["remote", "get-url", "origin"]);
    let (status, stdout, _) = process::capture_command(command, cancel, Duration::from_secs(10))?;
    if status.success() {
        let origin =
            String::from_utf8(stdout).map_err(|_| sources::invalid("无法核对工程的 Git origin"))?;
        let origin = origin.strip_suffix('\n').unwrap_or(&origin);
        #[cfg(windows)]
        let origin = origin.strip_suffix('\r').unwrap_or(origin);
        return Ok(Some(origin.to_owned()));
    }
    let mut command = crate::fs::git::command(root);
    command.arg("remote");
    let remotes = process::run_command(command, cancel, Duration::from_secs(10))?;
    if remotes
        .split(|byte| *byte == b'\n')
        .any(|line| line == b"origin" || line == b"origin\r")
    {
        return Err(sources::invalid("无法核对工程的 Git origin"));
    }
    Ok(None)
}

pub(in crate::workbench) fn repository_key(origin: Option<&str>, prefix: &str) -> Option<Sha256> {
    let prefix = if prefix.is_empty() { "." } else { prefix };
    origin.map(|origin| {
        Sha256::of(format!("pi-origin-v1\n{}\n{origin}{prefix}", origin.len()).as_bytes())
    })
}

fn repository_group_key(origin: Option<&str>, prefix: &str) -> Option<Sha256> {
    let prefix = if prefix.is_empty() { "." } else { prefix };
    origin.map(|origin| {
        let remote = remote_identity(origin).unwrap_or_else(|| format!("origin:{origin}"));
        Sha256::of(format!("{remote}\n{prefix}").as_bytes())
    })
}

impl Checkout {
    fn probe(project: &ProjectRecord, cancel: &Cancellation) -> Result<Self> {
        let path = Path::new(&project.root_path);
        let root = agent_workspace::agent_git_root(path, cancel)?;
        let baseline = agent_workspace::git_baseline(&root, cancel)?;
        #[cfg(unix)]
        let prefix = path
            .strip_prefix(&root)
            .ok()
            .and_then(Path::to_str)
            .ok_or_else(|| sources::invalid("工程目录与 Git 根不一致"))?
            .to_owned();
        #[cfg(windows)]
        let prefix = Root::open(&root)?
            .relative_windows_path(path)?
            .ok_or_else(|| sources::invalid("工程目录与 Git 根不一致"))?;
        let origin = checkout_origin(&root, cancel)?;
        let repository_key = repository_key(origin.as_deref(), &prefix);
        let repository_group_key = repository_group_key(origin.as_deref(), &prefix);
        Ok(Self {
            head: baseline.head,
            branch: baseline
                .branch
                .and_then(|branch| branch.strip_prefix("refs/heads/").map(str::to_owned)),
            prefix: if prefix.is_empty() {
                ".".into()
            } else {
                prefix
            },
            remote: origin.as_deref().and_then(remote_identity),
            repository_key,
            repository_group_key,
        })
    }
}

pub(super) fn binding_matches(entry: &HomeBinding, project: &ProjectRecord) -> bool {
    entry.project_id.as_ref() == Some(&project.id)
        && alias_key(&entry.root_path) == alias_key(&project.root_path)
}

fn related_home(home: &HomeImport, binding: Option<&BoundHome>, project: &ProjectRecord) -> bool {
    alias_key(&home.root) == alias_key(&project.root_path)
        || binding.is_some_and(|binding| {
            binding
                .bindings
                .iter()
                .any(|entry| entry.project_id.as_ref() == Some(&project.id))
        })
}

fn checkout_matches(row: &HomeRow, checkout: &Checkout) -> bool {
    row_subpath(row).is_ok_and(|prefix| prefix.is_none_or(|prefix| prefix == checkout.prefix))
        && row_remote(row).is_none_or(|remote| checkout.remote.as_ref() == Some(&remote))
}

fn reference_rows(home: &HomeImport, current: Option<&str>) -> Vec<HomeRow> {
    let mut references: Vec<_> = home
        .rows
        .iter()
        .filter(|row| row.read_only)
        .cloned()
        .collect();
    if let Some(current) = current {
        // Maps imported before the access column was recognized still declare their references.
        references.extend(
            parse_rows(current, &ColumnMapping::default())
                .0
                .into_iter()
                .filter(|row| row.read_only),
        );
    }
    references
}

fn is_reference(
    references: &[HomeRow],
    binding: Option<&BoundHome>,
    project: &ProjectRecord,
    checkout: Option<&Checkout>,
) -> bool {
    references.iter().any(|row| {
        binding.is_some_and(|binding| {
            binding.bindings.iter().any(|entry| {
                entry.entry_id == row.id && entry.project_id.as_ref() == Some(&project.id)
            })
        }) || (row_remote(row).is_some()
            && checkout.is_some_and(|checkout| checkout_matches(row, checkout)))
    })
}

pub(in crate::workbench) fn check_home_writes(
    store: &Arc<Mutex<Store>>,
    main: &ProjectRecord,
    writable: &[&ProjectRecord],
    cancel: &Cancellation,
) -> Result<()> {
    if writable.is_empty() {
        return Ok(());
    }
    let (imports, bindings) = {
        let mut store = lock(store)?;
        (
            store.records::<HomeImport>("homeImport")?,
            store.records::<BoundHome>("homeBinding")?,
        )
    };
    let mut checkouts = BTreeMap::new();
    for home in imports {
        cancel.check()?;
        let binding = bindings.iter().find(|binding| binding.home_id == home.id);
        if !related_home(&home, binding, main) {
            continue;
        }
        let current = Root::open(Path::new(&home.root))
            .and_then(|root| home_map_text(&root, &home.source_path));
        let references = reference_rows(&home, current.as_deref().ok());
        for project in writable {
            let row = binding
                .and_then(|binding| {
                    binding
                        .bindings
                        .iter()
                        .find(|entry| entry.project_id.as_ref() == Some(&project.id))
                })
                .and_then(|entry| home.rows.iter().find(|row| row.id == entry.entry_id));
            if row.is_none() && references.is_empty() {
                continue;
            }
            let checkout = match checkouts.entry(project.id.as_str()) {
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    entry.insert(Checkout::probe(project, cancel)?)
                }
            };
            let violation = if is_reference(&references, binding, project, Some(checkout)) {
                Some("Home 只读参考工程只允许读取")
            } else if row.is_some_and(|row| !checkout_matches(row, checkout)) {
                Some("工程检出的 Git 身份或仓内路径与 Home 地图不符")
            } else {
                None
            };
            if let Some(message) = violation {
                return Err(YssError::new(ErrorCode::Conflict, message)
                    .context("httpStatus", 409)
                    .context("projectScopeChanged", true)
                    .context("projectId", &project.id)
                    .context("homeId", &home.id));
            }
        }
    }
    Ok(())
}

fn project_status(project: &ProjectRecord, available: bool) -> &'static str {
    if !project.active {
        "inactive"
    } else if available {
        "ready"
    } else {
        "unavailable"
    }
}

fn home_entry(
    row: &HomeRow,
    bound: Option<&HomeBinding>,
    stale: bool,
    projects: &[ProjectRecord],
    checkouts: &BTreeMap<&str, Checkout>,
) -> Value {
    let project = bound.and_then(|entry| {
        projects
            .iter()
            .find(|project| binding_matches(entry, project))
    });
    let checkout = project.and_then(|project| checkouts.get(project.id.as_str()));
    let remote = row_remote(row);
    let path = row_subpath(row);
    let path_valid = path.is_ok();
    let prefix = path
        .ok()
        .flatten()
        .or_else(|| checkout.map(|checkout| checkout.prefix.clone()));
    let matches = |checkout: &Checkout| {
        path_valid
            && prefix
                .as_ref()
                .is_none_or(|prefix| prefix == &checkout.prefix)
            && remote
                .as_ref()
                .is_none_or(|remote| checkout.remote.as_ref() == Some(remote))
    };
    let status = if stale {
        "stale"
    } else if let Some(project) = project {
        if checkout.is_some_and(|checkout| !matches(checkout)) {
            "mismatch"
        } else {
            project_status(project, checkout.is_some())
        }
    } else if bound.is_some() {
        "unavailable"
    } else {
        "unbound"
    };
    let mut candidates = Vec::new();
    if status == "ready"
        && let Some(project) = project
    {
        candidates.push(project.id.as_str());
    }
    if !stale && bound.is_some() && remote.is_some() && prefix.is_some() {
        for (id, checkout) in checkouts {
            if !candidates.contains(id) && matches(checkout) {
                candidates.push(id);
            }
        }
    }
    json!({
        "id":row.id,
        "projectId":bound.and_then(|entry| entry.project_id.as_ref()),
        "projectIds":candidates,
        "status":status,
        "name":project.map(|project| &project.name),
        "rootPath":bound.map(|entry| &entry.root_path),
    })
}

pub(in crate::workbench) fn agent_projects(
    store: &Arc<Mutex<Store>>,
    spec_id: &str,
    cancel: &Cancellation,
) -> Result<Value> {
    let (main, projects, imports, bindings, preference) = {
        let mut store = lock(store)?;
        let spec = sources::spec(store.state(), spec_id)?;
        let main = sources::project(store.state(), &spec.project_id)?.clone();
        let preference = store.record::<GrokEditPreference>(GROK_EDIT_PREFERENCE, &main.id)?;
        (
            main,
            store.state().projects.clone(),
            store.records::<HomeImport>("homeImport")?,
            store.records::<BoundHome>("homeBinding")?,
            preference,
        )
    };
    let main_root = Root::open(Path::new(&main.root_path)).ok();
    let mut checkouts = BTreeMap::new();
    let mut entries = Vec::new();
    for project in &projects {
        cancel.check()?;
        let checkout = project
            .active
            .then(|| Checkout::probe(project, cancel))
            .and_then(Result::ok);
        entries.push(json!({
            "id":project.id, "name":project.name, "rootPath":project.root_path,
            "active":project.active, "status":project_status(project, checkout.is_some()),
            "branch":checkout.as_ref().and_then(|checkout| checkout.branch.as_deref()),
            "head":checkout.as_ref().map(|checkout| &checkout.head),
            "repositoryKey":checkout.as_ref().and_then(|checkout| checkout.repository_key.as_ref()),
            "repositoryGroupKey":checkout.as_ref().and_then(|checkout| checkout.repository_group_key.as_ref()),
        }));
        if let Some(checkout) = checkout {
            checkouts.insert(project.id.as_str(), checkout);
        }
    }
    let mut homes = Vec::new();
    let mut read_only = BTreeSet::new();
    let mut mismatched = BTreeSet::new();
    for home in imports {
        cancel.check()?;
        let binding = bindings.iter().find(|binding| binding.home_id == home.id);
        if !related_home(&home, binding, &main) {
            continue;
        }
        let current = Root::open(Path::new(&home.root))
            .and_then(|root| home_map_text(&root, &home.source_path));
        let references = reference_rows(&home, current.as_deref().ok());
        for project in &projects {
            let checkout = checkouts.get(project.id.as_str());
            if is_reference(&references, binding, project, checkout) {
                read_only.insert(project.id.as_str());
            }
            if let Some(checkout) = checkout
                && let Some(row) = binding
                    .and_then(|binding| {
                        binding
                            .bindings
                            .iter()
                            .find(|entry| entry.project_id.as_ref() == Some(&project.id))
                    })
                    .and_then(|entry| home.rows.iter().find(|row| row.id == entry.entry_id))
                && !checkout_matches(row, checkout)
            {
                mismatched.insert(project.id.as_str());
            }
        }
        let stale = home_stale(&home, binding, current.as_deref().ok())?;
        let rows: Vec<_> = home
            .rows
            .iter()
            .map(|row| {
                let bound = binding.and_then(|binding| {
                    binding
                        .bindings
                        .iter()
                        .find(|entry| entry.entry_id == row.id)
                });
                home_entry(row, bound, stale, &projects, &checkouts)
            })
            .collect();
        homes.push(json!({
            "id":home.id, "root":home.root, "sourcePath":home.source_path,
            "name": current.as_deref().ok().and_then(home_title).or(home.name),
            "stale":stale, "sourceUnavailable":current.is_err(), "entries":rows,
        }));
    }
    for (entry, project) in entries.iter_mut().zip(&projects) {
        if read_only.contains(project.id.as_str()) {
            entry["readOnly"] = json!(true);
        }
        if mismatched.contains(project.id.as_str()) {
            entry["homeIdentityMismatch"] = json!(true);
        }
    }
    cancel.check()?;
    let current = main_root
        .filter(|root| root.revalidate().is_ok())
        .zip(checkouts.get(main.id.as_str()))
        .map(|(root, checkout)| {
            GrokEditPreference::new(&root, &main, checkout.repository_key.as_ref())
        });
    let editable = current.is_some() && (preference.is_none() || current == preference);
    Ok(json!({
        "projects":entries, "homes":homes, "grokEditDefault":editable,
        "grokEditCheckout":current.map(|scope| scope.checkout(&main.id)),
    }))
}
