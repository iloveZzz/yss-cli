mod plan;
pub mod state;
use crate::{
    bundle::Bundle,
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, Root},
    model::{InstallationKind, Ownership, Profile, RelPath, RenderedTree},
    transaction::{self, ChangeSet, TransactionReport, TransactionStatus},
};
pub use plan::plan;
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

pub(crate) const ISSUE_TRACKER_PATH: &str = ".template-spec/agents/issue-tracker.md";

pub struct InstallRequest {
    pub root: PathBuf,
    pub profile: Profile,
    pub installation: Option<InstallationKind>,
    pub variables: BTreeMap<String, String>,
    pub dry_run: bool,
}
pub struct SyncRequest {
    pub root: PathBuf,
    pub profile: Option<Profile>,
    pub installation: Option<InstallationKind>,
    pub variables: BTreeMap<String, String>,
    pub dry_run: bool,
}
pub struct EnsureRequest {
    pub root: PathBuf,
    pub profile: Option<Profile>,
    pub skills: BTreeSet<String>,
    pub dry_run: bool,
}
pub enum ProjectRequest {
    Init(InstallRequest),
    Attach(InstallRequest),
    Sync(SyncRequest),
    Ensure(EnsureRequest),
}
pub struct ProjectPlan {
    pub root: PathBuf,
    pub report: ProjectReport,
    pub(crate) action: Action,
}
pub(crate) enum Action {
    Unchanged,
    Transaction(ChangeSet),
    New(RenderedTree),
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectReport {
    pub root: String,
    pub profile: Profile,
    pub installation: InstallationKind,
    pub status: String,
    pub dry_run: bool,
    pub default_skills: BTreeSet<String>,
    pub explicit_skills: BTreeSet<String>,
    pub changes: Vec<PathChange>,
    pub preserved: Vec<RelPath>,
    pub diagnostics: Vec<SkillDiagnostic>,
    pub transaction: Option<TransactionReport>,
    pub next_steps: Vec<crate::guidance::NextStep>,
}
#[derive(Debug, Serialize)]
pub struct PathChange {
    pub path: RelPath,
    pub action: &'static str,
}
#[derive(Debug, Serialize)]
pub struct SkillDiagnostic {
    pub skill: String,
    pub status: &'static str,
    pub reason: String,
    pub replacements: Vec<String>,
    pub paths: BTreeSet<RelPath>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsReport {
    pub profile: Profile,
    pub installation: InstallationKind,
    pub available: BTreeSet<String>,
    pub installed: BTreeMap<String, &'static str>,
    pub defaults: BTreeSet<String>,
    pub explicit: BTreeSet<String>,
    pub selected: BTreeSet<String>,
    pub diagnostics: Vec<SkillDiagnostic>,
}
#[derive(Serialize)]
pub struct DoctorReport {
    pub installation: Option<state::ProjectState>,
    pub differences: Vec<PathChange>,
    pub transactions: TransactionStatus,
}

pub fn execute(mut plan: ProjectPlan, cancel: &Cancellation) -> Result<ProjectReport> {
    cancel.check()?;
    if plan.report.dry_run {
        return Ok(plan.report);
    }
    match plan.action {
        Action::Unchanged => {}
        Action::Transaction(changes) => {
            plan.report.transaction = Some(transaction::apply(&plan.root, changes, cancel)?);
        }
        Action::New(tree) => {
            fs::publish_new_tree(&plan.root, &tree, cancel)?;
        }
    }
    if plan.report.status != "unchanged" {
        plan.report.status = "applied".into();
    }
    Ok(plan.report)
}
pub fn list_skills(path: &Path, bundle: &Bundle) -> Result<SkillsReport> {
    let root = Root::open(path)?;
    let (state, _) = state::detect(&root)?;
    let state = state
        .ok_or_else(|| YssError::new(ErrorCode::NotReady, "项目尚未接入；请先 init 或 attach"))?;
    let profile = bundle.profile(state.profile)?;
    let explicit = state
        .explicit_skills
        .intersection(&profile.skills())
        .cloned()
        .collect();
    let diagnostics =
        unavailable_skills(profile, &state.explicit_skills, Some(&state), Some(&root))?;
    let selected = bundle.select(state.profile, state.installation, &explicit)?;
    let mut installed = BTreeMap::new();
    for name in profile.skills() {
        let status = skill_installation_status(&root, &state, &name)?;
        installed.insert(name, status);
    }
    Ok(SkillsReport {
        installed,
        profile: state.profile,
        installation: state.installation,
        available: profile.skills(),
        defaults: selected.defaults,
        explicit: state.explicit_skills,
        selected: selected.closure,
        diagnostics,
    })
}

fn skill_installation_status(
    root: &Root,
    state: &state::ProjectState,
    name: &str,
) -> Result<&'static str> {
    let prefix = format!(".agents/skills/{name}/");
    let entry = RelPath::new(format!("{prefix}SKILL.md"))?;
    if !state.managed.contains_key(&entry) {
        // Other skills can borrow files in this directory without installing its entry.
        return Ok(if root.regular_file_metadata(&entry)?.is_some() {
            "unmanaged"
        } else {
            "not-installed"
        });
    }

    let mut modified = false;
    for (path, file) in state
        .managed
        .iter()
        .filter(|(path, _)| path.as_str().starts_with(&prefix))
    {
        let Some(metadata) = root.regular_file_metadata(path)? else {
            return Ok("missing");
        };
        let expected = &file.last_installed;
        if metadata.len() != expected.size || fs::platform::mode(&metadata) != expected.mode {
            modified = true;
        } else if !modified {
            let actual = root.read_checked(path, expected.size)?;
            modified = actual.snapshot.descriptor() != Some(expected);
        }
    }
    Ok(if modified { "modified" } else { "installed" })
}

pub fn doctor(path: &Path, _bundle: &Bundle) -> Result<DoctorReport> {
    let root = Root::open(path)?;
    let (state, _) = state::detect(&root)?;
    let mut differences = Vec::new();
    if let Some(state) = &state {
        for (path, managed) in &state.managed {
            let actual = root.inspect(path)?;
            if path.as_str() == ISSUE_TRACKER_PATH
                && managed.ownership == Ownership::UserOwned
                && matches!(
                    actual,
                    fs::FileSnapshot::File { .. } | fs::FileSnapshot::Missing
                )
            {
                continue;
            }
            if actual.descriptor() != Some(&managed.last_installed) {
                differences.push(PathChange {
                    path: path.clone(),
                    action: if actual == fs::FileSnapshot::Missing {
                        "deleted"
                    } else {
                        "modified"
                    },
                });
            }
        }
    }
    Ok(DoctorReport {
        installation: state,
        differences,
        transactions: transaction::status(path)?,
    })
}
fn unavailable_skills(
    profile: &crate::bundle::manifest::ProfileBundle,
    explicit: &BTreeSet<String>,
    previous: Option<&state::ProjectState>,
    root: Option<&Root>,
) -> Result<Vec<SkillDiagnostic>> {
    let available = profile.skills();
    let mut paths: BTreeMap<String, BTreeSet<RelPath>> = BTreeMap::new();
    for name in explicit.difference(&available) {
        paths.entry(name.clone()).or_default();
    }
    let mut platforms = BTreeSet::new();
    for path in profile
        .files
        .keys()
        .chain(previous.into_iter().flat_map(|s| s.managed.keys()))
    {
        if let Some(name) = crate::bundle::skill_for_path(path.as_str()) {
            platforms.insert(
                path.as_str()
                    .split('/')
                    .take(2)
                    .collect::<Vec<_>>()
                    .join("/"),
            );
            if !available.contains(name) {
                paths.entry(name.into()).or_default().insert(path.clone());
            }
        }
    }
    if let Some(root) = root {
        for name in profile.retired_skills.keys() {
            for platform in &platforms {
                let directory = RelPath::new(format!("{platform}/{name}"))?;
                let Some(metadata) = root.entry_metadata(&directory)? else {
                    continue;
                };
                let path = if metadata.is_dir() && !fs::platform::dangerous(&metadata) {
                    let entry = RelPath::new(format!("{directory}/SKILL.md"))?;
                    if root.entry_metadata(&entry)?.is_none() {
                        continue;
                    }
                    entry
                } else {
                    directory
                };
                paths.entry(name.clone()).or_default().insert(path);
            }
        }
    }
    Ok(paths
        .into_iter()
        .map(|(name, paths)| {
            let retired = profile.retired_skills.get(&name);
            SkillDiagnostic {
                skill: name,
                status: if retired.is_some() {
                    "retired"
                } else {
                    "unavailable"
                },
                reason: retired
                    .map_or_else(|| "当前 Bundle 不再提供该技能".into(), |r| r.reason.clone()),
                replacements: retired.map_or_else(Vec::new, |r| r.replacements.clone()),
                paths,
            }
        })
        .collect())
}
