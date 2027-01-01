use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    model::{BuildInfo, InstallationKind, Profile},
    output::{self, OutputEnvelope},
    workbench::team::TeamCommand,
};
use clap::{
    Args, CommandFactory, FromArgMatches, Parser, Subcommand,
    error::{ContextKind, ContextValue, ErrorKind},
};
use serde::Serialize;
use std::{
    ffi::OsString,
    io::{Read, Write},
    path::PathBuf,
};

#[derive(Parser)]
#[command(
    name = "yss",
    about = "管理 YSS 项目资源、生成 Java / Vue 工程并连接本机 Spec 工作台",
    after_help = "常用命令\n  yss version --json\n  yss init --root ./my-project --profile spec --dry-run\n  yss skills list --root ./my-project\n  yss workbench spec-reader --help\n  yss help init\n\n子命令帮助列出 --dry-run 时可用该参数预览，去掉该参数执行写入。完整工程接入由 Agent 按 setup-yss-harness 的 references/project-onboarding.md 核实 Git、远程和 Issue tracker，并按需配置 Home 关系。",
    disable_version_flag = true
)]
pub struct Cli {
    #[arg(long,global=true,action=clap::ArgAction::Set,num_args=0..=1,default_missing_value="true",default_value="false",require_equals=true,help="以统一 JSON 信封输出结果")]
    pub json: bool,
    #[arg(
        short = 'V',
        long,
        global = true,
        help = "显示版本与构建来源；建议单独运行 yss --version"
    )]
    pub version: bool,
    #[command(subcommand)]
    pub command: Option<Command>,
}
#[derive(Subcommand)]
pub enum Command {
    #[command(
        about = "连接运行中的 YSS Desktop 工作台，或查询、登记和续办 Spec",
        after_help = WORKBENCH_HELP
    )]
    Workbench(WorkbenchArgs),
    #[command(
        about = "在新目录或空目录安装 YSS 项目资源",
        after_help = "示例\n  yss init --root ./my-project --profile spec --dry-run\n\n--root 指向空目录或待创建的目录，新目录的父目录须已存在。去掉 --dry-run 执行安装。\n已有内容的目录使用 yss attach，已接入 YSS 的项目使用 yss sync。\n完整工程接入由 Agent 按 setup-yss-harness 的 references/project-onboarding.md 核实真实 Git 边界、远程和 Issue tracker，并按需配置 Home。已知远程已有内容时，先复用 checkout 或 clone。"
    )]
    Init(InstallArgs),
    #[command(
        about = "将 YSS 项目资源安装到已有目录",
        after_help = "示例\n  yss attach --root ./existing-project --profile backend --installation skills --dry-run\n\n--root 指向已有且尚未接入 YSS 的项目根目录。去掉 --dry-run 执行安装。已接入 YSS 的项目使用 yss sync。\n完整工程接入由 Agent 按 setup-yss-harness 的 references/project-onboarding.md 核实真实 Git 边界、复用所属仓、核实远程和 Issue tracker，并按需补齐 Home 关系。保留已有 tracker。新工程尚无已确认 tracker 且已核实唯一 GitHub/GitLab 项目时，可采用该项目 Issues 并明确报告。"
    )]
    Attach(InstallArgs),
    #[command(
        about = "将当前 CLI 内嵌的模板与技能同步到已接入项目",
        after_help = "示例\n  yss sync --root ./my-project --dry-run --json\n  yss sync --root ./my-project --installation skills --dry-run --json\n\n预览后查看 result.changes 和 result.preserved，再去掉 --dry-run 执行。\n安装范围或内嵌模板变化时，已移出安装范围且与原收据一致的受管文件可能被删除。用户维护的文件予以保留，本地内容与模板变更冲突时停止并报告路径。"
    )]
    Sync(SyncArgs),
    #[command(about = "查看或补装项目内的受管技能", subcommand)]
    Skills(SkillsCommand),
    #[command(about = "查看平台或生成 Java / Vue 工程", subcommand)]
    Scaffold(ScaffoldCommand),
    #[command(
        about = "只读检查项目或 CLI 的安装、本地差异与事务状态",
        after_help = "示例\n  yss doctor --root ./my-project --json\n  yss doctor --root ./yss-tools --json\n\n--root 指向项目根目录或 CLI 工具目录，省略时检查当前目录。--profile 用于校验已有项目安装的类型。\n查看 result.installation 的安装记录、result.differences 的本地文件差异，以及 result.transactions.pending 的未完成事务。待清理的事务列在 result.transactions.cleanupPending。\n迁移后只读保留的事务列在 retainedHistory。若有已核实的安装回滚，retainedRollbacks 将回滚 ID 映射到同计划的成功提交 ID。\n项目的 result.installation 为 null 表示没有项目安装收据。使用 yss sync --dry-run 预览当前 CLI 内嵌资源对项目的更新。"
    )]
    Doctor(RootArgs),
    #[command(
        about = "核对迁移历史、恢复未完成事务或重试安全清理",
        after_help = "示例\n  yss doctor --root ./my-project --json\n  yss recover --root ./my-project --dry-run --json\n  yss recover --root ./my-project\n\n有未完成事务时，--dry-run 检查回滚条件并预览操作数，去掉该参数执行回滚。\n没有未完成事务且仍有待清理材料时，实际运行会重试清理。已提交的文件变更继续生效。\n迁移后，完整回滚且已有同计划成功提交的纯新增项目安装只读保留。retainedRollbacks 列出对应 ID，仅有这类历史时返回 unchanged。\n身份变化的未完成事务、缺少证明或仍有残留时拒绝恢复。请保留原锁、收据和事务目录。"
    )]
    Recover(RecoverArgs),
    #[command(
        about = "在线或离线安装、升级 Rust CLI",
        after_help = "示例（替换尖括号内的值）\n  yss upgrade --dry-run\n  yss upgrade --to <版本> --dry-run\n  yss upgrade --artifact <归档> --sha256 <摘要> --tool-root <工具目录> --dry-run\n\n通过符号链接启动时，默认升级链接指向的受管程序，保留入口链接。\n程序升级与项目同步分别执行；在线预览仍会访问发行信息。仅安装或升级 CLI 不初始化工程 Git、远程或 Issue tracker；完整工程接入参见 setup-yss-harness 的 references/project-onboarding.md。"
    )]
    Upgrade(UpgradeArgs),
    #[command(about = "显示版本与构建来源")]
    Version,
    #[command(about = "显示 YSS CLI 的 MITNC-1.0 许可证全文")]
    License,
}
impl Command {
    fn name(&self) -> &'static str {
        match self {
            Self::Workbench(args) => match &args.command {
                None => "workbench",
                Some(WorkbenchCommand::Team(_)) => "workbench.team",
                Some(WorkbenchCommand::Bot(action)) => action.name(),
                Some(WorkbenchCommand::Instances { .. }) => "workbench.instances",
                Some(WorkbenchCommand::Snapshot { .. }) => "workbench.snapshot",
                Some(WorkbenchCommand::Query(_)) => "workbench.query",
                Some(WorkbenchCommand::Clauses(_)) => "workbench.clauses",
                Some(WorkbenchCommand::ProjectList { .. }) => "workbench.project-list",
                Some(WorkbenchCommand::DshView { .. }) => "workbench.dsh-view",
                Some(WorkbenchCommand::DshProposal { .. }) => "workbench.dsh-proposal",
                Some(WorkbenchCommand::RecoveryInventory) => "workbench.recovery-inventory",
                Some(WorkbenchCommand::RecoverDesktopDraft { .. }) => {
                    "workbench.recover-desktop-draft"
                }
                Some(WorkbenchCommand::SpecSource { .. }) => "workbench.spec-source",
                Some(WorkbenchCommand::SpecRuns { .. }) => "workbench.spec-runs",
                Some(WorkbenchCommand::Queue { .. }) => "workbench.queue",
                Some(WorkbenchCommand::Mandates { .. }) => "workbench.mandates",
                Some(WorkbenchCommand::Mandate { .. }) => "workbench.mandate",
                Some(WorkbenchCommand::VerifierCapability) => "workbench.verifier-capability",
                Some(WorkbenchCommand::VerifierCredential { .. }) => {
                    "workbench.verifier-credential"
                }
                Some(WorkbenchCommand::Delivery { .. }) => "workbench.delivery",
                Some(WorkbenchCommand::DeliveryFrozen { .. }) => "workbench.delivery-frozen",
                Some(WorkbenchCommand::Triage { .. }) => "workbench.triage",
                Some(WorkbenchCommand::Adopt { .. }) => "workbench.adopt",
                Some(WorkbenchCommand::StorageUpgradeWal { .. }) => "workbench.storage-upgrade-wal",
                Some(WorkbenchCommand::StorageDowngradeDelete) => {
                    "workbench.storage-downgrade-delete"
                }
                Some(WorkbenchCommand::Retired { .. }) => "workbench.retired",
                Some(WorkbenchCommand::SpecEdit { .. }) => "workbench.spec-edit",
                Some(WorkbenchCommand::SpecEditResolve { .. }) => "workbench.spec-edit-resolve",
                Some(WorkbenchCommand::SpecReview { .. }) => "workbench.spec-review",
                Some(WorkbenchCommand::SpecCheckout { .. }) => "workbench.spec-checkout",
                Some(WorkbenchCommand::SpecReader { .. }) => "workbench.spec-reader",
                Some(WorkbenchCommand::LocalDecide { .. }) => "workbench.local-decide",
                Some(WorkbenchCommand::LocalScan { .. }) => "workbench.local-scan",
                Some(WorkbenchCommand::Register { .. }) => "workbench.register",
            },
            Self::Init(_) => "init",
            Self::Attach(_) => "attach",
            Self::Sync(_) => "sync",
            Self::Skills(SkillsCommand::List(_)) => "skills list",
            Self::Skills(SkillsCommand::Ensure(_)) => "skills ensure",
            Self::Scaffold(ScaffoldCommand::Catalog) => "scaffold catalog",
            Self::Scaffold(ScaffoldCommand::Ddd7(_)) => "scaffold ddd7",
            Self::Scaffold(ScaffoldCommand::Ddd(_)) => "scaffold ddd",
            Self::Scaffold(ScaffoldCommand::Mvc(_)) => "scaffold mvc",
            Self::Scaffold(ScaffoldCommand::Frontend(_)) => "scaffold frontend",
            Self::Doctor(_) => "doctor",
            Self::Recover(_) => "recover",
            Self::Upgrade(_) => "upgrade",
            Self::Version => "version",
            Self::License => "license",
        }
    }
}
#[derive(Args)]
pub struct WorkbenchArgs {
    #[arg(
        long,
        default_value_t = 0,
        global = true,
        help = "兼容旧参数，仅接受 0。监听端口由桌面工作台管理"
    )]
    pub port: u16,
    #[arg(long, help = "仅输出链接，不自动打开浏览器")]
    pub no_open: bool,
    #[arg(
        long,
        global = true,
        help = "独立个人数据目录（绝对路径，不能位于 Git 工作树或项目内）"
    )]
    pub data_dir: Option<PathBuf>,
    #[arg(long, global = true, help = "兼容旧参数。在线命令默认只连接已有服务")]
    pub if_running: bool,
    #[command(subcommand)]
    pub command: Option<WorkbenchCommand>,
}
#[derive(Args)]
pub struct BotRequestArgs {
    #[arg(long, value_parser = bot_request_id, help = "调用方提供的稳定请求号，重试时沿用原号")]
    pub request_id: String,
}

fn bot_request_id(value: &str) -> std::result::Result<String, String> {
    if value.len() <= 128
        && value
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        Ok(value.to_owned())
    } else {
        Err("请求号须以字母或数字开头，最多 128 个 ASCII 字符，可包含 .、_ 和 -".into())
    }
}

#[derive(Subcommand)]
pub enum BotCommand {
    #[command(about = "新开独立会话，或在指定的原会话继续交办")]
    Run {
        #[command(flatten)]
        request: BotRequestArgs,
        #[arg(
            long,
            required_unless_present = "conversation",
            conflicts_with = "conversation",
            help = "已登记助手的名称或 ID"
        )]
        assistant: Option<String>,
        #[arg(
            long,
            required_unless_present = "conversation",
            conflicts_with = "conversation",
            help = "已登记工程的名称、根路径或 ID"
        )]
        project: Option<String>,
        #[arg(long, help = "继续交办的原会话 ID，新指令使用新请求号")]
        conversation: Option<String>,
        #[arg(long, help = "本轮独立的任务正文")]
        task: String,
    },
    #[command(about = "按原请求号查受理情况、待答问题和真实运行状态")]
    Status {
        #[command(flatten)]
        request: BotRequestArgs,
        #[arg(
            long,
            value_name = "SECONDS",
            help = "最多等待的秒数，待答、终态或明确未受理时提前返回"
        )]
        wait: Option<u32>,
    },
    #[command(about = "读取公开答复、文件证据和关联验收回执")]
    Result(BotRequestArgs),
    #[command(about = "请求停止原作业，再用 status 核对实际终态")]
    Stop(BotRequestArgs),
}

impl BotCommand {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Run { .. } => "workbench.bot.run",
            Self::Status { .. } => "workbench.bot.status",
            Self::Result(_) => "workbench.bot.result",
            Self::Stop(_) => "workbench.bot.stop",
        }
    }
}

#[derive(Subcommand)]
pub enum WorkbenchCommand {
    #[command(subcommand, about = "在本机工作台交办、续办和核对普通 Bot 任务")]
    Bot(BotCommand),
    #[command(subcommand, about = "在线查阅获准的团队规格与原件")]
    Team(TeamCommand),
    // Accept old invocations only to reject them before resolving a session or reading input.
    #[command(
        name = "progress", hide = true, about = "旧 Spec 流程已停用",
        aliases = ["impact", "request", "respond", "review-materials", "spec-change",
            "spec-status", "spec-advance", "confirm-content", "ledger-export", "ledger-retry",
            "lifecycle-status", "lifecycle-issue", "lifecycle-confirm", "lifecycle-auto-confirm",
            "recommend-status", "lifecycle"]
    )]
    Retired {
        #[arg(allow_hyphen_values = true, trailing_var_arg = true, hide = true)]
        args: Vec<OsString>,
    },
    #[command(
        about = "登记主规格或刷新原文和引用来源",
        after_help = WORKBENCH_REGISTER_HELP
    )]
    Register {
        #[arg(long, help = "主 Spec 所在工程根目录")]
        root: PathBuf,
        #[arg(long, help = "主 Spec 相对工程根的路径")]
        source: String,
        #[arg(long, help = "仅刷新已登记的主规格索引，未登记时不新建记录")]
        refresh_only: bool,
        #[arg(long, help = "稳定请求 ID，重试时沿用同一 ID")]
        request_id: Option<String>,
    },
    #[command(about = "只读列出本机当前存活的工作台实例、数据目录、端口与 Spec 数量（绝不冷启动）")]
    Instances {
        #[arg(long, help = "可选：按指定工程根目录核对匹配状态")]
        root: Option<PathBuf>,
    },
    #[command(
        about = "只读列出已登记的工程和规格来源",
        after_help = WORKBENCH_SNAPSHOT_HELP
    )]
    Snapshot {
        #[arg(long, help = "可选：指定工程根目录以按仓库定位运行中工作台")]
        root: Option<PathBuf>,
    },
    #[command(
        about = "只读检索已登记的规格",
        after_help = WORKBENCH_QUERY_HELP
    )]
    Query(WorkbenchQueryArgs),
    #[command(
        about = "只读查找需求与验收条款（FR、AC）",
        after_help = WORKBENCH_CLAUSES_HELP
    )]
    Clauses(WorkbenchClausesArgs),
    #[command(about = "只读列出启用的工程登记与本机根目录")]
    ProjectList {
        #[arg(long, help = "可选：指定工程根目录以按仓库定位运行中工作台")]
        root: Option<PathBuf>,
    },
    #[command(about = "为 DSH 原生插件打开现有工作台或取回页面交接")]
    DshView {
        #[arg(long, help = "连接请求 JSON 文件；使用 - 从标准输入读取")]
        input: String,
    },
    #[command(about = "通过原工作台写入者核对 DSH 原轮的修改建议")]
    DshProposal {
        #[arg(long, help = "建议请求 JSON 文件；使用 - 从标准输入读取")]
        input: String,
    },
    #[command(hide = true, about = "旧版兼容入口，已停止办理")]
    RecoveryInventory,
    #[command(hide = true, about = "旧版兼容入口，已停止办理")]
    RecoverDesktopDraft {
        #[arg(long)]
        editor_id: String,
    },
    #[command(about = "只读获取已登记 Spec 的正文与内容摘要")]
    SpecSource {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
    },
    #[command(about = "只读查阅当前可见的规格、需求与验收、Playbook 证据")]
    SpecReader {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
    },
    #[command(
        about = "预览或执行一个 Spec 授权范围内的单文件文本编辑",
        after_help = "从标准输入读取完整的新文件内容。先用 --dry-run 核对版本、检出、路径及前后内容，再使用返回的 authorization 和稳定请求 ID 提交。往后可用 spec-runs 核对回执。"
    )]
    SpecEdit {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
        #[arg(long, help = "相对登记工程根的已有文件")]
        path: String,
        #[arg(long, conflicts_with_all = ["request_id", "authorization"])]
        dry_run: bool,
        #[arg(long, required_unless_present = "dry_run", requires = "authorization")]
        request_id: Option<String>,
        #[arg(long, required_unless_present = "dry_run", requires = "request_id")]
        authorization: Option<String>,
        #[arg(long, hide = true)]
        dsh_session_id: Option<String>,
    },
    #[command(about = "核实单文件编辑是否受理，未受理时阻止旧请求迟到后执行")]
    SpecEditResolve {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
        #[arg(long)]
        request_id: String,
        #[arg(long, hide = true)]
        dsh_session_id: Option<String>,
    },
    #[command(about = "核对已采用版本、登记工程和本机 Git 检出")]
    SpecCheckout {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
    },
    #[command(about = "按已核对的采用版本和检出完成只读办理并保留零写入回执")]
    SpecReview {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
        #[arg(long)]
        request_id: String,
        #[arg(long)]
        spec_digest: String,
        #[arg(long)]
        checkout_digest: String,
        #[arg(long, hide = true)]
        dsh_session_id: Option<String>,
    },
    #[command(about = "只读查阅已登记 Spec 的实际作业和文件写入记录")]
    SpecRuns {
        #[command(flatten)]
        selector: WorkbenchSpecSelector,
        #[arg(long, help = "只查阅本地办理的原始请求 ID")]
        request_id: Option<String>,
        #[arg(long, help = "只查阅这个 DSH 原生会话发起的办理")]
        dsh_session_id: Option<String>,
    },
    #[command(about = "只读查看统一工作台队列与并发状态")]
    Queue {
        #[arg(long, help = "按规范化工程键筛选")]
        project: Option<String>,
        #[arg(long, help = "按原始请求 ID 精确查询队列项")]
        request_id: Option<String>,
        #[arg(long, help = "包含已终结的队列项")]
        include_terminal: bool,
    },
    #[command(about = "只读查看指定交付任务详情、冻结版本与验收回执")]
    Delivery {
        #[arg(long, help = "交付任务 ID")]
        delivery_id: String,
    },
    #[command(about = "只读列出指定交付任务的 Mandate 版本链")]
    Mandates {
        #[arg(long, help = "交付任务 ID")]
        delivery_id: String,
    },
    #[command(about = "只读查看单个 Mandate 详情、自驱轮次与队列状态")]
    Mandate {
        #[arg(long, help = "Mandate ID")]
        mandate_id: String,
    },
    #[command(about = "只读查看本机受控验证器沙箱隔离能力")]
    VerifierCapability,
    #[command(about = "只读查看单条受控验证器原生凭据与输出摘录")]
    VerifierCredential {
        #[arg(long, help = "验证凭据 ID")]
        credential_id: String,
    },
    #[command(about = "只读查看指定交付任务的冻结候选版本快照")]
    DeliveryFrozen {
        #[arg(long, help = "交付任务 ID")]
        delivery_id: String,
        #[arg(long, help = "冻结版本 ID")]
        version_id: String,
        #[arg(long, help = "仅允许提取已获人工验收通过回执的冻结差异")]
        require_passed: bool,
        #[arg(long, help = "直接输出可被 git apply 使用的无损补丁文本")]
        patch: bool,
    },
    #[command(about = "只读查看指定交付任务的 L0 MR/CI 分诊绑定、条目与隔离草稿")]
    Triage {
        #[arg(long, help = "交付任务 ID")]
        delivery_id: String,
    },
    #[command(about = "迁移指引：请停服后用桌面随包维护组件执行 adopt")]
    Adopt {
        #[arg(long = "backup-dir", help = "独立的旧数据冷备目录（绝对路径）")]
        backup_dir: Option<PathBuf>,
        #[arg(
            long = "carry-recovery-required",
            help = "显式允许原样带入历史 recoveryRequired 作业，接管后在新工作台核实收口"
        )]
        carry_recovery_required: bool,
    },
    #[command(about = "迁移指引：请停服后用桌面随包维护组件执行 storage-upgrade-wal")]
    StorageUpgradeWal {
        #[arg(
            long = "cold-backup",
            help = "升级前独立 delete 冷备文件路径（绝对路径）"
        )]
        cold_backup: Option<PathBuf>,
    },
    #[command(about = "迁移指引：请停服后用桌面随包维护组件执行 storage-downgrade-delete")]
    StorageDowngradeDelete,
    #[command(
        about = "按已有用户授权从 stdin JSON 记录仓库决定，绝不启动桌面或提交 Git",
        after_help = "先 local-scan 核对 approval.basis 和材料。仅接受已核实仓库写权的真实决定。标准输入示例 {\"authority\":\"repository\",\"action\":\"confirm\",\"actor\":\"决定人\",\"requestId\":\"稳定来源ID\",\"basis\":\"核对过的版本摘要\"}。action 也可为 adopt（clauses 指定 FR 和 AC，materials 指定必要材料）。详见 docs/cli-help.md。"
    )]
    LocalDecide {
        #[arg(long, help = "授权的工程根目录")]
        root: PathBuf,
        #[arg(long, help = "已核对的主规格仓库相对路径")]
        spec_path: String,
    },
    #[command(
        about = "纯本地离线快速扫描仓库 Spec 元数据与 .yss/spec-ledger/ 账本（不启动工作台服务）"
    )]
    LocalScan {
        #[arg(long, default_value = ".", help = "目标工程根目录")]
        root: PathBuf,
        #[arg(long, help = "可选：仅校验单个仓库相对路径文件")]
        spec_path: Option<String>,
    },
}

const WORKBENCH_HELP: &str = r#"先启动 YSS Desktop，再打开已有工作台的浏览器页面
  yss workbench
  yss workbench --no-open

只读定位、查阅正文和证据
  yss workbench query --entity spec --q "<标题或主文件路径关键词>" --activity all --json
  yss workbench spec-reader --spec-id "<实际 Spec ID>" --json
  yss workbench clauses --source "docs/spec/<key>/<key>-spec.md" --root . --json
  yss workbench team --help

仅刷新已登记的来源
  yss workbench register --root . --source "docs/spec/<key>/<key>-spec.md" --refresh-only --json

离线核对仓库原件
  yss workbench local-scan --root . --json

在线命令只连接运行中的工作台。使用自定义数据目录时，在 workbench 后加原 --data-dir "<绝对路径>"。
浏览器入口取得一次性链接后退出。读取 JSON 请使用 snapshot 等子命令。"#;

const WORKBENCH_REGISTER_HELP: &str = r#"以实际工程根及主 Spec 路径登记或刷新
  yss workbench register --root "/absolute/project" --source "docs/spec/topic/spec.md" --json
  yss workbench --if-running register --root "/absolute/project" --source "docs/spec/topic/spec.md" --refresh-only --json

替换示例路径。--source 相对 --root，沿用同一主文件刷新已有登记及标题。
加上 --refresh-only 时仅刷新已登记的启用 Spec，未登记路径不会新建重复条目。
保存 result.projectId 和 result.specId 供后续操作使用。result.revision 为返回的工作台修订号。
使用自定义目录时，在 workbench 后加原 --data-dir。"#;

const WORKBENCH_SNAPSHOT_HELP: &str = r#"  yss workbench snapshot --json

在 result.projects 和 result.specs 中查看工程与 Spec。各项的 record.id 为登记 ID，
Spec 的 record.sourcePath 为工程相对主文件路径。使用自定义目录时，在 workbench 后加原 --data-dir。"#;

const WORKBENCH_QUERY_HELP: &str = r#"按关键词查找规格，可用 --project 或 --spec 限定范围
  yss workbench query --entity spec --q "<关键词>" --activity all --json
默认查询启用的 Spec，按最近更新排序。"#;

const WORKBENCH_CLAUSES_HELP: &str = r#"按实际来源查阅需求与验收，或限定工程、维度和关键词检索
  yss workbench clauses --source docs/spec/topic/topic-spec.md --root . --json
  yss workbench clauses --team-spec-id "<团队 Spec ID>" --json
  yss workbench clauses --root . --dimension ac --q "<关键词>" --json"#;

pub(crate) fn team_input<T: serde::de::DeserializeOwned>(
    input: &str,
    help: &str,
    required_fields: &[&str],
) -> Result<T> {
    const LIMIT: u64 = 1024 * 1024;
    let bytes = if input == "-" {
        let mut bytes = Vec::new();
        std::io::stdin().take(LIMIT + 1).read_to_end(&mut bytes)?;
        bytes
    } else {
        let path = crate::fs::absolute(std::path::Path::new(input))?;
        let parent = path
            .parent()
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "输入路径无效"))?;
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| YssError::new(ErrorCode::InvalidInput, "输入文件名无效"))?;
        crate::fs::Root::open(&std::fs::canonicalize(parent)?)?
            .read_checked(&crate::model::RelPath::new(name)?, LIMIT)?
            .bytes
    };
    crate::codec::decode_json(
        &bytes,
        crate::codec::Limits {
            bytes: LIMIT,
            ..crate::codec::Limits::manifest()
        },
    )
    .map_err(|mut error| {
        // Only typed decode errors carry a path once strict JSON validation has passed.
        let Some(path) = error.path.as_deref() else {
            return error;
        };
        if path == "."
            && let Ok(serde_json::Value::Object(object)) = serde_json::from_slice(&bytes)
        {
            let missing: Vec<_> = required_fields
                .iter()
                .copied()
                .filter(|field| !object.contains_key(*field))
                .collect();
            if !missing.is_empty() {
                error.message = format!("缺少必填字段 {}", missing.join("、"));
            }
        }
        error.message.push_str(&format!("。请运行 {help} 查看示例"));
        error
    })
}
#[derive(Args, Clone, Debug)]
#[command(group(
    clap::ArgGroup::new("spec_target")
        .required(true)
        .args(["spec_id", "source"])
))]
pub struct WorkbenchSpecSelector {
    #[arg(long, conflicts_with = "source", help = "已登记的实际 Spec ID")]
    pub spec_id: Option<String>,
    #[arg(
        long,
        conflicts_with = "spec_id",
        help = "已登记主 Spec 的仓库相对路径（与 --spec-id 二选一）"
    )]
    pub source: Option<String>,
    #[arg(
        long,
        requires = "source",
        help = "配合 --source 使用的工程根目录（省略时默认当前 Git 根）"
    )]
    pub root: Option<PathBuf>,
}

#[derive(Args)]
pub struct WorkbenchQueryArgs {
    #[arg(long, help = "指定工程根目录以定位工作台并筛选该工程")]
    pub root: Option<PathBuf>,
    // Old saved filters may accompany a link. Never send them to the reader.
    #[arg(long = "stage", aliases = ["progress-basis", "attention", "status", "content-status", "reminder"], hide = true)]
    pub ignored_filters: Vec<String>,
    #[arg(long = "include-closed", alias = "needs-reconfirmation", hide = true, action = clap::ArgAction::Count)]
    pub ignored_flags: u8,
    #[arg(long, value_enum, default_value = "spec", help = "查询已登记的 Spec")]
    pub entity: crate::workbench::model::WorkEntity,
    #[arg(long, default_value = "", help = "按标题、主文件路径等字段搜索关键词")]
    pub q: String,
    #[arg(long = "project", help = "按已登记工程 ID 筛选，可重复指定")]
    pub project_ids: Vec<String>,
    #[arg(long = "spec", help = "按已登记 Spec ID 筛选，可重复指定")]
    pub spec_ids: Vec<String>,
    #[arg(long, value_enum, default_value = "active", help = "按启用状态筛选")]
    pub activity: crate::workbench::model::ActivityScope,
    #[arg(long = "source-problems")]
    pub source_problems_only: bool,
    #[arg(long, value_enum, default_value = "updatedDesc")]
    pub sort: crate::workbench::model::WorkSort,
}
#[derive(Args)]
pub struct WorkbenchClausesArgs {
    #[arg(
        long,
        help = "单 Spec 寻址：已登记 Spec ID（与 --source、--team-spec-id 互斥）"
    )]
    pub spec_id: Option<String>,
    #[arg(
        long,
        help = "单 Spec 寻址：主 Spec 相对路径（配合 --root，与 --spec-id、--team-spec-id 互斥）"
    )]
    pub source: Option<String>,
    #[arg(
        long,
        help = "单 Spec 寻址：获准团队 Spec ID（与 --spec-id、--source 互斥）"
    )]
    pub team_spec_id: Option<String>,
    #[arg(
        long,
        help = "可选：工程根目录（单 Spec 配合 --source 或全局按仓库定位/筛选）"
    )]
    pub root: Option<PathBuf>,
    #[arg(long, help = "单 Spec 寻址时允许查阅已停用记录")]
    pub include_inactive: bool,
    #[arg(
        long,
        value_parser = ["fr", "ac"],
        default_value = "ac",
        help = "全局汇总维度：fr 或 ac"
    )]
    pub dimension: String,
    #[arg(
        long,
        default_value = "",
        help = "全局关键词检索（匹配编号、标题、规则或 Spec 标题）"
    )]
    pub q: String,
    #[arg(long = "project", help = "全局按已登记工程 ID 筛选，可重复指定")]
    pub project_ids: Vec<String>,
    #[arg(long = "team-project", help = "全局按团队项目 ID 筛选，可重复指定")]
    pub team_project_ids: Vec<String>,
    #[arg(long = "spec", help = "全局按已登记 Spec ID 筛选，可重复指定")]
    pub spec_ids: Vec<String>,
    #[arg(long = "bucket", aliases = ["authority-source", "scope"], hide = true)]
    pub ignored_filters: Vec<String>,
    #[arg(long = "include-closed", aliases = ["uncovered-only", "pending-oq-only", "drift-only"], hide = true, action = clap::ArgAction::Count)]
    pub ignored_flags: u8,
    #[arg(
        long,
        value_enum,
        default_value = "active",
        help = "全局按启用状态筛选"
    )]
    pub activity: crate::workbench::model::ActivityScope,
    #[arg(long, default_value_t = 0, help = "全局明细分页偏移量")]
    pub offset: usize,
    #[arg(long, default_value_t = 100, help = "全局明细分页条数（1–200）")]
    pub limit: usize,
}
#[derive(Args)]
pub struct Variables {
    #[arg(long, help = "完整 Spec Home 的产品标识，同时生成 Wiki 和产品导航")]
    pub project_key: Option<String>,
    #[arg(
        long,
        requires = "project_key",
        help = "用户输入的初始产品范围，不计入正式规格"
    )]
    pub product_scope: Option<String>,
    #[arg(long, help = "模板中的项目名；新安装默认使用目录名")]
    pub project_name: Option<String>,
    #[arg(long, help = "模板中的业务领域；新安装默认为待补充")]
    pub business_domain: Option<String>,
    #[arg(long, help = "模板中的团队规模；新安装默认为待补充")]
    pub team_size: Option<String>,
}
#[derive(Args)]
pub struct InstallArgs {
    #[arg(long, help = "目标项目的根目录")]
    pub root: PathBuf,
    #[arg(
        long,
        value_enum,
        help = "工程类型：spec 业务规格与产品 Home、backend 后端研发、frontend 前端研发、test 测试与联调、deploy 应用部署、maintain 运行维护、review 代码审查"
    )]
    pub profile: Profile,
    #[arg(
        long,
        value_enum,
        help = "安装范围：project 含项目资料；skills 安装技能及必要资源（默认 project）"
    )]
    pub installation: Option<InstallationKind>,
    #[arg(long, help = "仅预览，不写入目标或保存计划")]
    pub dry_run: bool,
    #[command(flatten)]
    pub vars: Variables,
}
#[derive(Args)]
pub struct SyncArgs {
    #[arg(long, default_value = ".", help = "已接入的项目目录")]
    pub root: PathBuf,
    #[arg(long, value_enum, help = "校验已安装的项目类型；不能切换 profile")]
    pub profile: Option<Profile>,
    #[arg(long, value_enum, help = "切换安装范围；省略时沿用原范围")]
    pub installation: Option<InstallationKind>,
    #[arg(long, help = "仅预览，不写入目标或保存计划")]
    pub dry_run: bool,
    #[command(flatten)]
    pub vars: Variables,
}
#[derive(Args)]
pub struct RootArgs {
    #[arg(long, default_value = ".", help = "本次操作的根目录")]
    pub root: PathBuf,
    #[arg(long, value_enum, help = "校验项目类型；须与已安装 profile 一致")]
    pub profile: Option<Profile>,
}
#[derive(Args)]
pub struct RecoverArgs {
    #[arg(long, default_value = ".", help = "需要恢复的项目或 CLI 工具目录")]
    pub root: PathBuf,
    #[arg(long, help = "仅预览恢复，不修改文件")]
    pub dry_run: bool,
}
#[derive(Subcommand)]
pub enum SkillsCommand {
    #[command(
        about = "只读列出当前 Profile 可用的技能及其项目安装状态",
        after_help = "示例\n  yss skills list --root ./my-project --json\n\n--root 指向已接入 YSS 的项目根目录，省略时使用当前目录。\nresult.available 列出可用技能，result.installed 按项目安装收据和 .agents/skills 下的实际文件列出状态。\n宿主还可通过个人目录或链接发现技能。要核实宿主能否调用，请检查该宿主启用的入口及其来源。"
    )]
    List(RootArgs),
    #[command(
        about = "补装指定技能及其依赖资源",
        after_help = "示例\n  yss skills list --root ./my-project --json\n  yss skills ensure setup-yss-harness --root ./my-project --dry-run\n\n显式指定 --root 为已接入 YSS 的项目根目录，省略时使用当前目录。\n从同一目录的 skills list 结果选择一个或多个可用技能，去掉 --dry-run 补装。"
    )]
    Ensure(EnsureArgs),
}
#[derive(Args)]
pub struct EnsureArgs {
    #[command(flatten)]
    pub root: RootArgs,
    #[arg(long, help = "仅预览，不写入目标或保存计划")]
    pub dry_run: bool,
    #[arg(required=true,num_args=1..,help="一个或多个技能名称；可用名称由 skills list 查看")]
    pub skills: Vec<String>,
}
#[derive(Subcommand)]
pub enum ScaffoldCommand {
    #[command(
        about = "生成最小 Vue 3 前端工程；不安装依赖",
        after_help = "示例：\n  yss scaffold frontend --project-name my-frontend --output-dir . --dry-run\n\n输出父目录必须已存在。默认要求目标不存在，可用 --into-empty 在已核验的独立空目录中生成。去掉 --dry-run 生成源码；需要技能时使用本次已核验的 CLI 执行 nextSteps 中的 attach skills，运行按任务另行安装依赖。完整工程接入由 Agent 按 setup-yss-harness 的 references/project-onboarding.md 检查 Git 边界，复用或按授权创建本地仓，核实远程、Issue tracker 和按需 Home；scaffold 不执行这些配置。"
    )]
    Frontend(FrontendScaffoldArgs),
    #[command(about = "查看可选平台、版本与配方")]
    Catalog,
    #[command(
        about = "生成含 client 契约模块的 DDD 分层 Java 空工程",
        after_help = "默认配方（技术参数按 catalog 条件补全）\n  yss scaffold ddd --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --dry-run\n\n选择 3.2\n  yss scaffold ddd --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --yss-components-version 3.2.0-SNAPSHOT --dry-run\n\n完整自定义组合\n  yss scaffold ddd --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --platform-profile spring-boot-3.5-jdk17 --spring-boot-version 3.5.16 --java-version 17 --parent-group-id com.example --parent-artifact-id custom-parent --parent-version 1.0.0 --yss-components-version 3.2.0-SNAPSHOT --dry-run\n\n显式值优先，仅补全唯一组合，有歧义时按提示补充参数。先运行 yss scaffold catalog 查看默认配方与版本。默认要求目标不存在，可用 --into-empty 在已核验的独立空目录中生成。需要技能时使用本次已核验的 CLI 执行 nextSteps 中的 attach --profile backend --installation skills。完整工程接入由 Agent 按 setup-yss-harness 的 references/project-onboarding.md 检查 Git 边界，复用或按授权创建本地仓，核实远程、Issue tracker 和按需 Home；scaffold 不执行这些配置。"
    )]
    Ddd(ScaffoldArgs),
    #[command(
        name = "ddd7",
        about = "生成七模块 DDD Java 工程，ACL 仅为空骨架，Web 属于 Adapter"
    )]
    Ddd7(ScaffoldArgs),
    #[command(
        about = "生成 MVC 分层 Java 空工程",
        after_help = "默认配方（技术参数按 catalog 条件补全）\n  yss scaffold mvc --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --dry-run\n\n选择 3.2\n  yss scaffold mvc --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --yss-components-version 3.2.0-SNAPSHOT --dry-run\n\n完整自定义组合\n  yss scaffold mvc --project-name sample-app --base-package com.example.sample --output-dir . --group-id com.example --project-version 1.0.0-SNAPSHOT --platform-profile spring-boot-3.5-jdk17 --spring-boot-version 3.5.16 --java-version 17 --parent-group-id com.example --parent-artifact-id custom-parent --parent-version 1.0.0 --yss-components-version 3.2.0-SNAPSHOT --dry-run\n\n显式值优先，仅补全唯一组合，有歧义时按提示补充参数。先运行 yss scaffold catalog 查看默认配方与版本。默认要求目标不存在，可用 --into-empty 在已核验的独立空目录中生成。需要技能时使用本次已核验的 CLI 执行 nextSteps 中的 attach --profile backend --installation skills。完整工程接入由 Agent 按 setup-yss-harness 的 references/project-onboarding.md 检查 Git 边界，复用或按授权创建本地仓，核实远程、Issue tracker 和按需 Home；scaffold 不执行这些配置。"
    )]
    Mvc(ScaffoldArgs),
}
#[derive(Args)]
pub struct FrontendScaffoldArgs {
    #[arg(
        long,
        requires = "home_id",
        help = "上游产品名称，与 --home-id 一起使用"
    )]
    pub product_name: Option<String>,
    #[arg(
        long,
        requires = "product_name",
        help = "上游 Home 的地图标识，仅生成可共享导航"
    )]
    pub home_id: Option<String>,
    #[arg(long, help = "工程名称，使用小写 kebab-case")]
    pub project_name: String,
    #[arg(long, help = "已存在的输出父目录，预览也必须存在")]
    pub output_dir: PathBuf,
    #[arg(
        long,
        help = "只在既有独立空目录中原地新增文件，保留系统元数据和安全的空 Git 仓库"
    )]
    pub into_empty: bool,
    #[arg(long, help = "仅预览，不创建工程或保存计划")]
    pub dry_run: bool,
}
#[derive(Args)]
pub struct ScaffoldArgs {
    #[arg(
        long,
        requires = "home_id",
        help = "上游产品名称，与 --home-id 一起使用"
    )]
    pub product_name: Option<String>,
    #[arg(
        long,
        requires = "product_name",
        help = "上游 Home 的地图标识，仅生成可共享导航"
    )]
    pub home_id: Option<String>,
    #[arg(long, help = "工程名称，使用小写 kebab-case")]
    pub project_name: String,
    #[arg(long, help = "Java 基础包名，例如 com.example.demo")]
    pub base_package: String,
    #[arg(long, help = "输出父目录；实际生成时须已存在")]
    pub output_dir: PathBuf,
    #[arg(long, help = "平台标识，使用 scaffold catalog 查看")]
    pub platform_profile: Option<String>,
    #[arg(long, help = "与平台匹配的精确 Spring Boot 版本")]
    pub spring_boot_version: Option<String>,
    #[arg(long, help = "与平台匹配的 Java 主版本，例如 17")]
    pub java_version: Option<u32>,
    #[arg(long, help = "生成工程的 Maven groupId")]
    pub group_id: String,
    #[arg(long, help = "生成工程的 Maven 版本")]
    pub project_version: String,
    #[arg(long, help = "父 POM 的 Maven groupId")]
    pub parent_group_id: Option<String>,
    #[arg(long, help = "父 POM 的 Maven artifactId")]
    pub parent_artifact_id: Option<String>,
    #[arg(long, help = "父 POM 的精确版本")]
    pub parent_version: Option<String>,
    #[arg(long, help = "YSS 组件 BOM 的精确版本")]
    pub yss_components_version: Option<String>,
    #[arg(
        long,
        help = "只在既有独立空目录中原地新增文件，保留系统元数据和安全的空 Git 仓库"
    )]
    pub into_empty: bool,
    #[arg(long, help = "仅预览，不创建工程或保存计划")]
    pub dry_run: bool,
}
#[derive(Args)]
pub struct UpgradeArgs {
    #[arg(
        long,
        value_enum,
        conflicts_with = "artifact",
        help = "在线发行来源；默认 github，不能与 --artifact 同用"
    )]
    pub source: Option<crate::network::ReleaseSource>,
    #[arg(
        long,
        help = "指定正式版本；在线省略时查询 latest 并校验正式版，离线指定时须与归档一致"
    )]
    pub to: Option<String>,
    #[arg(
        long,
        help = "默认使用实际程序所在的受管目录。显式指定时优先使用该目录，初装须指定新目录或空目录"
    )]
    pub tool_root: Option<PathBuf>,
    #[arg(long, requires = "sha256", help = "离线发行归档；须同时提供 --sha256")]
    pub artifact: Option<PathBuf>,
    #[arg(
        long,
        requires = "artifact",
        help = "离线归档的 64 位小写 SHA-256；须同时提供 --artifact"
    )]
    pub sha256: Option<String>,
    #[arg(long, help = "仅预览，不安装；在线预览仍访问发行信息")]
    pub dry_run: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Report<'a> {
    WorkbenchStatus(serde_json::Value),
    WorkbenchRawText(String),
    Help { help: String },
    Version(&'a BuildInfo),
    License { text: &'static str },
    Catalog(crate::scaffold::CatalogReport),
    Scaffold(Box<crate::scaffold::ScaffoldReport>),
    FrontendScaffold(crate::scaffold::frontend::FrontendReport),
    Upgrade(Box<crate::updater::UpgradeReport>),
    ToolDoctor(Box<crate::updater::ToolDoctorReport>),
    Project(Box<crate::project::ProjectReport>),
    Skills(crate::project::SkillsReport),
    Doctor(Box<crate::project::DoctorReport>),
    Transaction(crate::transaction::TransactionReport),
}

fn dispatch<'a>(
    command: Command,
    bundle: &[u8],
    build: &'a BuildInfo,
    cancel: &Cancellation,
) -> Result<Report<'a>> {
    cancel.check()?;
    match command {
        Command::Workbench(_) => {
            unreachable!("workbench has its own output and cancellation handling")
        }
        Command::Version => Ok(Report::Version(build)),
        Command::License => Ok(Report::License {
            text: include_str!("../LICENSE"),
        }),
        Command::Scaffold(ScaffoldCommand::Catalog) => Ok(Report::Catalog(
            crate::scaffold::catalog(&crate::bundle::load(bundle)?)?,
        )),
        Command::Scaffold(ScaffoldCommand::Frontend(args)) => Ok(Report::FrontendScaffold(
            crate::scaffold::frontend::generate(
                &crate::bundle::load(bundle)?,
                &crate::scaffold::frontend::FrontendRequest {
                    product_name: args.product_name,
                    home_id: args.home_id,
                    sibling_home: false,
                    pending_product: false,
                    input: crate::scaffold::frontend::FrontendInputs {
                        project_name: args.project_name,
                    },
                    output_dir: args.output_dir,
                    destination: crate::scaffold::Destination::from_flag(args.into_empty),
                    dry_run: args.dry_run,
                },
                cancel,
            )?,
        )),
        Command::Scaffold(ScaffoldCommand::Ddd7(args)) => {
            scaffold_report(args, crate::scaffold::Architecture::Ddd7, bundle, cancel)
        }
        Command::Scaffold(ScaffoldCommand::Ddd(args)) => {
            scaffold_report(args, crate::scaffold::Architecture::Ddd, bundle, cancel)
        }
        Command::Scaffold(ScaffoldCommand::Mvc(args)) => {
            scaffold_report(args, crate::scaffold::Architecture::Mvc, bundle, cancel)
        }
        Command::Init(args) => project_report(
            crate::project::ProjectRequest::Init(install_request(args)),
            bundle,
            cancel,
        ),
        Command::Attach(args) => project_report(
            crate::project::ProjectRequest::Attach(install_request(args)),
            bundle,
            cancel,
        ),
        Command::Sync(args) => project_report(
            crate::project::ProjectRequest::Sync(crate::project::SyncRequest {
                root: args.root,
                profile: args.profile,
                installation: args.installation,
                variables: variables(args.vars),
                dry_run: args.dry_run,
            }),
            bundle,
            cancel,
        ),
        Command::Skills(SkillsCommand::Ensure(args)) => project_report(
            crate::project::ProjectRequest::Ensure(crate::project::EnsureRequest {
                root: args.root.root,
                profile: args.root.profile,
                skills: args.skills.into_iter().collect(),
                dry_run: args.dry_run,
            }),
            bundle,
            cancel,
        ),
        Command::Skills(SkillsCommand::List(args)) => {
            let report = crate::project::list_skills(&args.root, &crate::bundle::load(bundle)?)?;
            if args.profile.is_some_and(|p| p != report.profile) {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "所选 profile 与安装身份不同",
                ));
            }
            Ok(Report::Skills(report))
        }
        Command::Doctor(args) => {
            if crate::updater::is_tool(&args.root)? {
                return Ok(Report::ToolDoctor(Box::new(crate::updater::doctor(
                    &args.root,
                )?)));
            }
            let report = crate::project::doctor(&args.root, &crate::bundle::load(bundle)?)?;
            if let Some(state) = &report.installation
                && args.profile.is_some_and(|p| p != state.profile)
            {
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "所选 profile 与安装身份不同",
                ));
            }
            Ok(Report::Doctor(Box::new(report)))
        }
        Command::Recover(args) => Ok(Report::Transaction(crate::transaction::recover(
            &args.root,
            args.dry_run,
            cancel,
        )?)),
        Command::Upgrade(args) => {
            let request = crate::updater::UpgradeRequest {
                source: args.source,
                to: args.to,
                tool_root: args.tool_root,
                artifact: args.artifact,
                sha256: args.sha256.map(TryInto::try_into).transpose()?,
                dry_run: args.dry_run,
            };
            Ok(Report::Upgrade(Box::new(crate::updater::execute(
                crate::updater::prepare(&request, build, cancel)?,
                cancel,
            )?)))
        }
    }
}

fn scaffold_report<'a>(
    args: ScaffoldArgs,
    architecture: crate::scaffold::Architecture,
    bundle: &[u8],
    cancel: &Cancellation,
) -> Result<Report<'a>> {
    use crate::scaffold::{ScaffoldInputOptions, ScaffoldRequest};
    let bundle = crate::bundle::load(bundle)?;
    let request = ScaffoldRequest {
        product_name: args.product_name,
        home_id: args.home_id,
        sibling_home: false,
        architecture,
        output_dir: args.output_dir,
        destination: crate::scaffold::Destination::from_flag(args.into_empty),
        dry_run: args.dry_run,
        input: crate::scaffold::resolve_inputs(
            &bundle,
            &ScaffoldInputOptions {
                project_name: args.project_name,
                base_package: args.base_package,
                platform_profile: args.platform_profile,
                spring_boot_version: args.spring_boot_version,
                java_version: args.java_version,
                group_id: args.group_id,
                project_version: args.project_version,
                parent_group_id: args.parent_group_id,
                parent_artifact_id: args.parent_artifact_id,
                parent_version: args.parent_version,
                yss_components_version: args.yss_components_version,
            },
        )?,
    };
    Ok(Report::Scaffold(Box::new(crate::scaffold::generate(
        &bundle, &request, cancel,
    )?)))
}
fn variables(args: Variables) -> std::collections::BTreeMap<String, String> {
    [
        ("projectName", args.project_name),
        ("projectKey", args.project_key),
        ("productScope", args.product_scope),
        ("businessDomain", args.business_domain),
        ("teamSize", args.team_size),
    ]
    .into_iter()
    .filter_map(|(key, value)| value.map(|v| (key.into(), v)))
    .collect()
}
fn install_request(args: InstallArgs) -> crate::project::InstallRequest {
    crate::project::InstallRequest {
        root: args.root,
        profile: args.profile,
        installation: args.installation,
        variables: variables(args.vars),
        dry_run: args.dry_run,
    }
}
fn project_report<'a>(
    request: crate::project::ProjectRequest,
    bundle: &[u8],
    cancel: &Cancellation,
) -> Result<Report<'a>> {
    let bundle = crate::bundle::load(bundle)?;
    let plan = crate::project::plan(&bundle, &request)?;
    Ok(Report::Project(Box::new(crate::project::execute(
        plan, cancel,
    )?)))
}

fn context_strings(error: &clap::Error, kind: ContextKind) -> &[String] {
    match error.get(kind) {
        Some(ContextValue::String(value)) => std::slice::from_ref(value),
        Some(ContextValue::Strings(values)) => values,
        _ => &[],
    }
}

fn public_arg<'a>(command: &'a clap::Command, label: &str) -> Option<&'a clap::Arg> {
    let long = label.strip_prefix("--");
    command.get_arguments().find(|arg| {
        !arg.is_hide_set()
            && (arg.to_string() == label || long.is_some_and(|name| arg.get_long() == Some(name)))
    })
}

fn arg_label(arg: &clap::Arg) -> String {
    if let Some(long) = arg.get_long() {
        format!("--{long}")
    } else if let Some(short) = arg.get_short() {
        format!("-{short}")
    } else {
        arg.to_string()
    }
}

fn argument_error(root: &clap::Command, error: &clap::Error) -> YssError {
    let mut command = root;
    let mut command_path = root.get_name().to_owned();
    // Clap sets the binary name of each subcommand it actually enters during parsing.
    while let Some(child) = command
        .get_subcommands()
        .find(|sc| sc.get_bin_name().is_some())
    {
        command = child;
        command_path.push(' ');
        command_path.push_str(command.get_name());
    }
    // Built-in help visits targets in a clone, so validate the usage prefix against the command tree.
    if error.kind() == ErrorKind::InvalidSubcommand
        && let Some(ContextValue::StyledStr(usage)) = error.get(ContextKind::Usage)
    {
        let usage = usage.to_string();
        let mut tokens = usage.split_whitespace();
        if tokens.next() == Some("Usage:")
            && command_path
                .split_whitespace()
                .all(|name| tokens.next() == Some(name))
        {
            for token in tokens {
                let Some(child) = command.get_subcommands().find(|child| {
                    child.get_name() == token && token != "help" && !child.is_hide_set()
                }) else {
                    break;
                };
                command = child;
                command_path.push(' ');
                command_path.push_str(command.get_name());
            }
        }
    }

    let operands = |kind| {
        context_strings(error, kind)
            .iter()
            .filter_map(|label| public_arg(command, label))
            .map(arg_label)
            .collect::<Vec<_>>()
            .join("、")
    };
    let args = operands(ContextKind::InvalidArg);
    let subject = if args.is_empty() {
        "参数".to_owned()
    } else {
        format!("参数 {args}")
    };
    let mut message = match error.kind() {
        ErrorKind::MissingRequiredArgument if !args.is_empty() => format!("缺少必填参数 {args}"),
        ErrorKind::MissingRequiredArgument => "缺少必填参数".into(),
        ErrorKind::MissingSubcommand => "缺少子命令".into(),
        ErrorKind::ArgumentConflict => {
            let prior = operands(ContextKind::PriorArg);
            if !args.is_empty() && args == prior {
                format!("{subject} 重复出现")
            } else if !args.is_empty() && !prior.is_empty() {
                format!("{subject} 与 {prior} 不能同时使用")
            } else {
                "参数不能同时使用".into()
            }
        }
        ErrorKind::InvalidValue | ErrorKind::ValueValidation => {
            let missing = error.kind() == ErrorKind::InvalidValue
                && context_strings(error, ContextKind::InvalidValue)
                    .first()
                    .is_some_and(String::is_empty);
            let mut message = if missing {
                format!("{subject} 缺少值")
            } else {
                format!("{subject} 的值无效")
            };
            if let Some(arg) = context_strings(error, ContextKind::InvalidArg)
                .first()
                .and_then(|label| public_arg(command, label))
            {
                let choices = arg.get_possible_values();
                let choices: Vec<_> = choices
                    .iter()
                    .filter(|choice| !choice.is_hide_set())
                    .map(|choice| choice.get_name())
                    .collect();
                if !choices.is_empty() {
                    message.push_str(&format!("，可选值为 {}", choices.join("、")));
                }
            }
            message
        }
        ErrorKind::NoEquals => format!("{subject} 的值须用等号连接"),
        ErrorKind::TooFewValues => format!("{subject} 缺少值"),
        ErrorKind::TooManyValues | ErrorKind::WrongNumberOfValues => {
            format!("{subject} 的值数量不正确")
        }
        ErrorKind::InvalidSubcommand => {
            let suggestions: Vec<_> = context_strings(error, ContextKind::SuggestedSubcommand)
                .iter()
                .filter_map(|name| command.find_subcommand(name))
                .filter(|child| !child.is_hide_set())
                .map(clap::Command::get_name)
                .collect();
            if suggestions.is_empty() {
                "无法识别子命令".into()
            } else {
                format!("无法识别子命令，可用子命令为 {}", suggestions.join("、"))
            }
        }
        ErrorKind::UnknownArgument => {
            let suggestions = operands(ContextKind::SuggestedArg);
            if suggestions.is_empty() {
                "无法识别参数".into()
            } else {
                format!("无法识别参数，可用参数为 {suggestions}")
            }
        }
        ErrorKind::InvalidUtf8 => "参数包含无效的 UTF-8 文本".into(),
        _ => "参数不正确".into(),
    };
    let help_command = format!("{command_path} --help");
    message.push_str(&format!("。请运行 {help_command} 查看用法"));
    YssError::new(ErrorCode::Argument, message).context("helpCommand", help_command)
}

pub fn run(
    mut args: Vec<OsString>,
    bundle_bytes: &[u8],
    build: &BuildInfo,
    cancel: &Cancellation,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> i32 {
    let json = args
        .iter()
        .take_while(|s| *s != "--")
        .fold(false, |value, arg| {
            if arg == "--json" || arg == "--json=true" {
                true
            } else if arg == "--json=false" {
                false
            } else {
                value
            }
        });
    // clap's synthetic help subcommand does not inherit global arguments.
    let boundary = args.iter().position(|a| a == "--").unwrap_or(args.len());
    if let Some(help) = args[..boundary].iter().position(|a| a == "help")
        && args[..help]
            .iter()
            .all(|a| matches!(a.to_str(), Some("--json" | "--json=true" | "--json=false")))
    {
        args.retain(|a| !matches!(a.to_str(), Some("--json" | "--json=true" | "--json=false")));
    }
    let mut parser = Cli::command();
    let parsed = parser
        .try_get_matches_from_mut(std::iter::once(OsString::from("yss")).chain(args))
        .and_then(|mut matches| Cli::from_arg_matches_mut(&mut matches));
    let (name, result) =
        match parsed {
            Ok(cli) if cli.version => ("version", Ok(Report::Version(build))),
            Ok(cli) => match cli.command {
                Some(command) => {
                    let name = command.name();
                    if let Command::Workbench(ref args) = command {
                        let raw_patch = !json
                            && matches!(
                                args.command,
                                Some(WorkbenchCommand::DeliveryFrozen { patch: true, .. })
                            );
                        let result = crate::workbench::client::execute(args, json, cancel, err)
                            .map(|result| match result {
                                Some(value) if raw_patch => {
                                    if let Some(patch) = value.get("patch").and_then(|v| v.as_str())
                                    {
                                        Report::WorkbenchRawText(patch.to_owned())
                                    } else {
                                        Report::WorkbenchStatus(value)
                                    }
                                }
                                Some(value) => Report::WorkbenchStatus(value),
                                None => Report::Help {
                                    help: String::new(),
                                },
                            });
                        (name, result)
                    } else {
                        (name, dispatch(command, bundle_bytes, build, cancel))
                    }
                }
                None => (
                    "help",
                    Ok(Report::Help {
                        help: parser.render_long_help().to_string(),
                    }),
                ),
            },
            Err(e) if e.kind() == ErrorKind::DisplayHelp => (
                "help",
                Ok(Report::Help {
                    help: e.to_string(),
                }),
            ),
            Err(error) => ("arguments", Err(argument_error(&parser, &error))),
        };
    let exit = result.as_ref().err().map_or(0, YssError::exit_code);
    let written = if json {
        match result {
            Ok(report) => output::write(out, &OutputEnvelope::ok(name, report)),
            Err(ref error) => output::write(out, &OutputEnvelope::<()>::error(name, error)),
        }
    } else {
        match result {
            Ok(Report::Help { help }) => out.write_all(help.as_bytes()).map_err(Into::into),
            Ok(Report::License { text }) => out.write_all(text.as_bytes()).map_err(Into::into),
            Ok(Report::WorkbenchRawText(text)) => {
                out.write_all(text.as_bytes()).map_err(Into::into)
            }
            Ok(report) => serde_json::to_writer_pretty(&mut *out, &report)
                .map_err(|_| YssError::new(ErrorCode::Io, "无法写出结果"))
                .and_then(|()| out.write_all(b"\n").map_err(Into::into)),
            Err(error) => writeln!(
                err,
                "{}{}",
                error.message,
                error.path.map(|p| format!("：{p}")).unwrap_or_default()
            )
            .and_then(|()| match error.context.get("hint") {
                Some(hint) => writeln!(err, "处理建议：{hint}"),
                None => Ok(()),
            })
            .map_err(Into::into),
        }
    };
    if written.is_err() {
        let _ = writeln!(err, "无法写出结果");
        1
    } else {
        exit
    }
}
