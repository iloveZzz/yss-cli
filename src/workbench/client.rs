//! Router for offline operations, team accounts and an existing local workbench.
use super::{
    connection::{DirectNodeSession, is_hex},
    instance_registry::{
        LiveInstance, canonical_string, detect_git_root, discover_live_instances,
        format_instances_json, format_other_instances_hint, normalize_spec_source_path,
        resolve_explicit_root,
    },
    model::WorkEntity,
    operations,
    routing::{command_spec_selector, resolve_target_workbench},
};
use crate::{
    cancel::Cancellation,
    cli::{WorkbenchArgs, WorkbenchCommand},
    error::{ErrorCode, Result, YssError},
};
use serde_json::{Value, json};
use std::{env, io::Write, path::Path};

fn check_retired_or_unsupported(command: &WorkbenchCommand) -> Result<()> {
    match command {
        WorkbenchCommand::Query(q) if q.entity == WorkEntity::Task => Err(YssError::new(
            ErrorCode::NotReady,
            "工作台已退役旧单机任务实体查询（--entity task）；请改用 --entity spec 查询规格",
        )),
        WorkbenchCommand::Impact { .. } => Err(YssError::new(
            ErrorCode::NotReady,
            "旧单机关联影响分析（impact）已退役",
        )),
        WorkbenchCommand::Progress(_)
        | WorkbenchCommand::ReviewMaterials(_)
        | WorkbenchCommand::LifecycleConfirm(_)
        | WorkbenchCommand::LifecycleAutoConfirm { .. }
        | WorkbenchCommand::LifecycleIssue { input: Some(_), .. } => Err(YssError::new(
            ErrorCode::NotReady,
            "该旧单机生命周期写入命令已退役；单机个人阶段推进请改用 yss workbench spec-advance，团队轮次推进请改用 yss workbench team，人工内容确认请改用 yss workbench confirm-content",
        )),
        _ => Ok(()),
    }
}

pub(crate) fn run_instances(root: Option<&Path>, cancel: &Cancellation) -> Result<Value> {
    let effective_root = match root {
        Some(r) => Some(resolve_explicit_root(r)?),
        None => env::current_dir().ok().and_then(|c| detect_git_root(&c)),
    };
    let report = discover_live_instances(effective_root.as_deref(), true, cancel)?;
    Ok(format_instances_json(&report, effective_root.as_deref()))
}

fn enrich_with_data_dir(mut value: Value, data_dir: &str, database_id: Option<&str>) -> Value {
    if let Value::Object(ref mut map) = value {
        map.entry("dataDir".to_owned())
            .or_insert_with(|| json!(data_dir));
        if let Some(db_id) = database_id {
            map.entry("databaseId".to_owned())
                .or_insert_with(|| json!(db_id));
        }
    }
    value
}

fn attach_other_instances_hint(mut error: YssError, other_live: &[LiveInstance]) -> YssError {
    if !other_live.is_empty()
        && matches!(error.code, ErrorCode::NotFound | ErrorCode::NotReady)
        && !error.context.contains_key("hint")
    {
        error = error.context("hint", format_other_instances_hint(other_live));
    }
    error
}

fn maintenance(action: &str) -> YssError {
    let message =
        format!("{action} 已迁至 YSS Desktop 随包维护组件。请先停止对应工作台服务并核对备份。");
    YssError::new(ErrorCode::NotReady, message)
        .context("hint", format!("在桌面安装包的资源目录运行 node-runtime/node app/dist/cli.js {action} --data-dir <绝对路径>，沿用原维护参数。Windows 使用 node.exe。详见 docs/desktop-build.md。"))
}

fn open_browser(session: &DirectNodeSession, no_open: bool, err: &mut dyn Write) -> Result<()> {
    let reply = session.call("/api/local-view/grant", Some(&json!({})))?;
    let grant = reply["grant"]
        .as_str()
        .filter(|g| is_hex(g, 64))
        .ok_or_else(|| YssError::new(ErrorCode::UnsafePath, "无法核对工作台一次性授权"))?;
    let url = format!("{}/#connect={grant}", session.origin());
    writeln!(
        err,
        "个人 Spec 工作台：{url}\n个人数据：{}",
        session.data_dir()
    )?;
    if !no_open && webbrowser::open(&url).is_err() {
        writeln!(err, "无法自动打开浏览器，请复制上方链接。")?;
    }
    Ok(())
}

pub(crate) fn execute(
    args: &WorkbenchArgs,
    json: bool,
    cancel: &Cancellation,
    err: &mut dyn Write,
) -> Result<Option<Value>> {
    cancel.check()?;
    if args.port != 0 {
        return Err(YssError::new(
            ErrorCode::Argument,
            "CLI 已不监听端口，请移除 --port 或使用 --port 0，由 YSS Desktop 管理服务端口",
        ));
    }
    match &args.command {
        None if json => {
            return Err(YssError::new(
                ErrorCode::Argument,
                "浏览器入口不支持 --json，请使用 workbench snapshot --json",
            ));
        }
        Some(WorkbenchCommand::LocalDecide { root, spec_path }) => {
            return super::local_scan::decide(root, spec_path, cancel).map(Some);
        }
        Some(WorkbenchCommand::LocalScan { root, spec_path }) => {
            return super::local_scan::execute(root, spec_path.as_deref()).map(Some);
        }
        Some(WorkbenchCommand::Instances { root }) => {
            return run_instances(root.as_deref(), cancel).map(Some);
        }
        Some(WorkbenchCommand::Team(cmd)) => {
            let path =
                match super::routing::resolve_explicit_or_env_data_dir(args.data_dir.as_deref())? {
                    Some(path) => path,
                    None => super::data_dir::resolve_data_dir(None)?,
                };
            return super::team::execute(
                &path,
                cmd,
                |input| crate::cli::team_input(input, "yss workbench team --help", &["projectId"]),
                cancel,
            )
            .map(Some);
        }
        Some(WorkbenchCommand::Adopt { .. }) => return Err(maintenance("adopt")),
        Some(WorkbenchCommand::StorageUpgradeWal { .. }) => {
            return Err(maintenance("storage-upgrade-wal"));
        }
        Some(WorkbenchCommand::StorageDowngradeDelete) => {
            return Err(maintenance("storage-downgrade-delete"));
        }
        Some(
            WorkbenchCommand::RecoveryInventory | WorkbenchCommand::RecoverDesktopDraft { .. },
        ) => {
            return Err(YssError::new(
                ErrorCode::NotReady,
                "仅旧版工作台提供此恢复入口，请在原版本使用隔离备份核对",
            ));
        }
        _ => {}
    }
    if let Some(command) = &args.command {
        check_retired_or_unsupported(command)?;
        if let WorkbenchCommand::Clauses(c) = command {
            operations::validate_clauses_args(c)?;
        }
    }

    // Pre-validate and normalize --source (+ optional --root) before instance discovery
    let pre_normalized_source = match args.command.as_ref().and_then(command_spec_selector) {
        Some(sel) if sel.source.is_some() => Some(normalize_spec_source_path(
            sel.root.as_deref(),
            sel.source.as_deref().unwrap_or(""),
        )?),
        _ => None,
    };

    let target = resolve_target_workbench(cancel, args, pre_normalized_source.as_ref())?;
    let directory = target.directory;
    let other_live = target.other_live_instances;
    if target.auto_matched_non_default && !json {
        let _ = writeln!(
            err,
            "[yss workbench] 已自动连接运行中的非默认工作台：dataDir={}",
            canonical_string(&directory)
        );
    }

    let session = match target.connected {
        Some(session) => session,
        None => DirectNodeSession::try_connect(&directory, cancel)?.ok_or_else(|| {
            let message = "工作台服务未运行。请启动 YSS Desktop 并选择对应数据目录，离线扫描可用 yss workbench local-scan。";
            let error = YssError::new(ErrorCode::NotReady, message)
                .context("dataDir", canonical_string(&directory));
            attach_other_instances_hint(error, &other_live)
        })?,
    };
    cancel.check()?;
    let result = match &args.command {
        None => {
            open_browser(&session, args.no_open, err)?;
            return Ok(None);
        }
        Some(WorkbenchCommand::Bot(action)) => super::bot_cli::execute(&session, action, cancel),
        Some(command) => operations::execute_direct_http(
            &session,
            command,
            pre_normalized_source.as_ref(),
            &other_live,
        ),
    }
    .map_err(|e| attach_other_instances_hint(e, &other_live))?;
    Ok(Some(enrich_with_data_dir(
        result,
        session.data_dir(),
        Some(session.database_id()),
    )))
}
