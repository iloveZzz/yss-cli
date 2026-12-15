//! Select the workbench by directory, repository, or Spec identity before sending a command.
use super::{
    connection::DirectNodeSession,
    data_dir,
    instance_registry::{
        LiveInstance, NormalizedSpecSource, ambiguous_workbench_error, detect_git_root,
        discover_live_instances, instance_has_repo, instance_has_spec_id, instance_has_spec_source,
        resolve_explicit_root,
    },
};
use crate::{
    cancel::Cancellation,
    cli::{WorkbenchArgs, WorkbenchCommand, WorkbenchSpecSelector},
    error::{ErrorCode, Result, YssError},
};
use std::{
    env,
    path::{Path, PathBuf},
};
pub(super) fn command_spec_selector(command: &WorkbenchCommand) -> Option<WorkbenchSpecSelector> {
    match command {
        WorkbenchCommand::Request { selector }
        | WorkbenchCommand::SpecSource { selector }
        | WorkbenchCommand::SpecCheckout { selector }
        | WorkbenchCommand::SpecStatus { selector }
        | WorkbenchCommand::LifecycleStatus { selector }
        | WorkbenchCommand::RecommendStatus { selector }
        | WorkbenchCommand::LifecycleIssue { selector, .. }
        | WorkbenchCommand::ConfirmContent { selector, .. }
        | WorkbenchCommand::LedgerExport { selector, .. }
        | WorkbenchCommand::LedgerRetry { selector, .. }
        | WorkbenchCommand::SpecChange { selector, .. }
        | WorkbenchCommand::SpecEdit { selector, .. }
        | WorkbenchCommand::SpecEditResolve { selector, .. }
        | WorkbenchCommand::SpecReview { selector, .. }
        | WorkbenchCommand::SpecRuns { selector, .. } => Some(selector.clone()),
        WorkbenchCommand::SpecAdvance(a) => Some(a.selector.clone()),
        WorkbenchCommand::Respond(r) => Some(r.selector.clone()),
        WorkbenchCommand::Lifecycle { spec, source, root } => Some(WorkbenchSpecSelector {
            spec_id: spec.clone(),
            source: source.clone(),
            root: root.clone(),
        }),
        WorkbenchCommand::Clauses(c) if c.spec_id.is_some() || c.source.is_some() => {
            Some(WorkbenchSpecSelector {
                spec_id: c.spec_id.clone(),
                source: c.source.clone(),
                root: c.root.clone(),
            })
        }
        _ => None,
    }
}

pub(super) struct ResolvedTarget {
    pub(super) directory: PathBuf,
    pub(super) connected: Option<DirectNodeSession>,
    pub(super) auto_matched_non_default: bool,
    pub(super) other_live_instances: Vec<LiveInstance>,
}

pub(super) fn resolve_explicit_or_env_data_dir(
    cli_override: Option<&Path>,
) -> Result<Option<PathBuf>> {
    if let Some(dir) = cli_override {
        let resolved = data_dir::resolve_data_dir(Some(dir))?;
        data_dir::reject_git(&resolved)?;
        return Ok(Some(resolved));
    }
    if let Some(raw) = env::var_os("YSS_WORKBENCH_DATA_DIR") {
        let s = raw.to_string_lossy();
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if !path.is_absolute() {
                return Err(YssError::new(
                    ErrorCode::InvalidInput,
                    "环境变量 YSS_WORKBENCH_DATA_DIR 必须是绝对路径",
                ));
            }
            let resolved = data_dir::resolve_data_dir(Some(&path))?;
            data_dir::reject_git(&resolved)?;
            if !resolved.is_dir() {
                return Err(YssError::new(
                    ErrorCode::RecoveryRequired,
                    "环境变量 YSS_WORKBENCH_DATA_DIR 指向的目录不存在或不可访问，请核对路径或改用显式 --data-dir",
                )
                .at(resolved.display()));
            }
            return Ok(Some(resolved));
        }
    }
    Ok(None)
}

fn select_instance(mut instances: Vec<LiveInstance>, directory: String) -> Result<ResolvedTarget> {
    let index = instances
        .iter()
        .position(|candidate| candidate.data_dir_str == directory)
        .ok_or_else(|| YssError::new(ErrorCode::NotReady, "未能核对所选工作台，请重新连接"))?;
    let selected = instances.remove(index);
    Ok(ResolvedTarget {
        directory: selected.data_dir,
        connected: Some(selected.session),
        auto_matched_non_default: !selected.is_default,
        other_live_instances: instances,
    })
}

pub(super) fn resolve_target_workbench(
    cancel: &Cancellation,
    args: &WorkbenchArgs,
    pre_normalized_source: Option<&NormalizedSpecSource>,
) -> Result<ResolvedTarget> {
    let default_dir = data_dir::resolve_data_dir(None)?;

    // Level 1 & 2: Explicit --data-dir or YSS_WORKBENCH_DATA_DIR
    if let Some(directory) = resolve_explicit_or_env_data_dir(args.data_dir.as_deref())? {
        return Ok(ResolvedTarget {
            directory,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: Vec::new(),
        });
    }
    // Level 3: Discover verified live instances without cold-starting anything
    let cwd_git_root = env::current_dir().ok().and_then(|c| detect_git_root(&c));

    let Some(command) = &args.command else {
        return resolve_by_root(None, cwd_git_root, default_dir, cancel);
    };
    // Case A: Register command (creating write vs --refresh-only)
    if let WorkbenchCommand::Register {
        root, refresh_only, ..
    } = command
    {
        let repo = resolve_explicit_root(root)?;
        let report = discover_live_instances(Some(&repo), false, cancel)?;
        let matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_repo(inst, &repo, false, false))
            .collect();
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            return select_instance(report.instances, chosen_dir);
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "当前仓库在多个运行中的工作台实例中均有登记，禁止静默写入",
                &matched,
                None,
            ));
        }
        if !*refresh_only {
            let non_default_live: Vec<&LiveInstance> = report
                .instances
                .iter()
                .filter(|inst| !inst.is_default)
                .collect();
            if !non_default_live.is_empty() {
                let default_running = report.instances.iter().any(|inst| inst.is_default);
                let all_refs: Vec<&LiveInstance> = report.instances.iter().collect();
                return Err(ambiguous_workbench_error(
                    "当前仓库尚未在任何运行中工作台登记，且本机存在运行中的非默认工作台；为防止串库，请显式指定 --data-dir",
                    &all_refs,
                    if default_running {
                        None
                    } else {
                        Some(&report.default_data_dir)
                    },
                ));
            }
        }
        return Ok(ResolvedTarget {
            directory: default_dir,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: report.instances,
        });
    }

    // Case B: Single-Spec command with --source (+ optional --root)
    if let Some(norm) = pre_normalized_source {
        let report = discover_live_instances(Some(&norm.root), true, cancel)?;
        let mut matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_repo(inst, &norm.root, true, false))
            .collect();
        if matched.is_empty() {
            // Also check inactive records when explicitly targeting --source so FR-03 can return CONFLICT accurately
            matched = report
                .instances
                .iter()
                .filter(|inst| instance_has_spec_source(inst, &norm.root, &norm.source, true))
                .collect();
        }
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            return select_instance(report.instances, chosen_dir);
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "当前仓库在多个运行中的工作台实例中均有登记，请显式指定 --data-dir",
                &matched,
                None,
            ));
        }
        return Ok(ResolvedTarget {
            directory: default_dir,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: report.instances,
        });
    }

    // Case C: Single-Spec command with --spec-id / --spec
    if let Some(selector) = command_spec_selector(command)
        && let Some(spec_id) = selector.spec_id.as_deref()
    {
        let report = discover_live_instances(cwd_git_root.as_deref(), true, cancel)?;
        let matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_spec_id(inst, spec_id))
            .collect();
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            return select_instance(report.instances, chosen_dir);
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "多个运行中的工作台实例均包含该 Spec ID，请显式指定 --data-dir",
                &matched,
                None,
            ));
        }
        return Ok(ResolvedTarget {
            directory: default_dir,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: report.instances,
        });
    }

    // Other commands share the root-aware resolver with the browser entry point.
    let explicit_query_root = match command {
        WorkbenchCommand::Query(q) => q.root.as_deref(),
        WorkbenchCommand::Clauses(c) => c.root.as_deref(),
        WorkbenchCommand::ProjectList { root } | WorkbenchCommand::Snapshot { root } => {
            root.as_deref()
        }
        _ => None,
    };

    resolve_by_root(explicit_query_root, cwd_git_root, default_dir, cancel)
}
fn resolve_by_root(
    explicit_query_root: Option<&Path>,
    cwd_git_root: Option<PathBuf>,
    default_dir: PathBuf,
    cancel: &Cancellation,
) -> Result<ResolvedTarget> {
    let effective_repo = match explicit_query_root {
        Some(r) => Some(resolve_explicit_root(r)?),
        None => cwd_git_root,
    };

    let report = discover_live_instances(effective_repo.as_deref(), true, cancel)?;
    if let Some(ref repo) = effective_repo {
        let matched: Vec<&LiveInstance> = report
            .instances
            .iter()
            .filter(|inst| instance_has_repo(inst, repo, true, false))
            .collect();
        if matched.len() == 1 {
            let chosen_dir = matched[0].data_dir_str.clone();
            return select_instance(report.instances, chosen_dir);
        }
        if matched.len() >= 2 {
            return Err(ambiguous_workbench_error(
                "当前仓库在多个运行中的工作台实例中均有登记，请显式指定 --data-dir",
                &matched,
                None,
            ));
        }
        if explicit_query_root.is_some() {
            return Ok(ResolvedTarget {
                directory: default_dir,
                connected: None,
                auto_matched_non_default: false,
                other_live_instances: report.instances,
            });
        }
    }

    match report.instances.as_slice() {
        [] => Ok(ResolvedTarget {
            directory: default_dir,
            connected: None,
            auto_matched_non_default: false,
            other_live_instances: vec![],
        }),
        [only] => {
            let directory = only.data_dir_str.clone();
            select_instance(report.instances, directory)
        }
        _ => Err(ambiguous_workbench_error(
            "本机同时运行了多个工作台实例，请显式指定 --data-dir",
            &report.instances.iter().collect::<Vec<_>>(),
            None,
        )),
    }
}
