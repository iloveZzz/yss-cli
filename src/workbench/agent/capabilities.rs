use super::{AgentHost, agent_protocol};
use serde::Serialize;
use serde_json::{Value, json};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum State {
    Available,
    RequiresCheck,
    NotApplicable,
}

#[derive(Serialize)]
struct Action<'a> {
    state: State,
    reason: Option<&'a str>,
}

impl<'a> Action<'a> {
    fn available() -> Self {
        Self {
            state: State::Available,
            reason: None,
        }
    }

    fn requires_check(reason: &'a str) -> Self {
        Self {
            state: State::RequiresCheck,
            reason: Some(reason),
        }
    }

    fn not_applicable(reason: &'a str) -> Self {
        Self {
            state: State::NotApplicable,
            reason: Some(reason),
        }
    }
}

pub(in crate::workbench) fn with_runtime_capabilities(
    host: AgentHost,
    mut status: Value,
    resuming: bool,
) -> Value {
    let supported = host.platform_supported();
    let ready = status["available"] == true && status["model"].is_object();
    let message = status["message"].as_str();
    let platform = message
        .filter(|_| !supported)
        .unwrap_or("当前平台不支持此 Agent CLI");
    let runtime = message.unwrap_or("请先核对本机运行配置和模型");
    let readiness = |when_ready| {
        if !supported {
            Action::not_applicable(platform)
        } else if !ready {
            Action::requires_check(runtime)
        } else {
            when_ready
        }
    };
    let resume = readiness(if resuming {
        Action::available()
    } else {
        Action::requires_check("请先选择可续接的原会话")
    });
    let fork = if host == AgentHost::Pi && agent_protocol::native_fork_supported() {
        readiness(Action::requires_check("请核对来源轮次、Pi 版本与工程检出"))
    } else {
        Action::not_applicable("当前 Agent CLI 或平台不支持原生分叉")
    };
    let commands = |kind: &str| {
        if host != AgentHost::Pi {
            return Action::not_applicable("此 Agent CLI 的工作台会话不提供命令执行");
        }
        let capability = &status["capabilities"][kind];
        let reason = capability["reason"].as_str();
        match capability["state"].as_str() {
            Some("unsupported") => {
                Action::not_applicable(reason.unwrap_or("当前平台不支持此命令模式"))
            }
            Some("available") => readiness(Action::available()),
            _ => Action::requires_check(reason.unwrap_or("请先核对命令运行条件")),
        }
    };
    let actions = json!({
        "projectScope": if host.primary_project_only() { "primaryProject" } else { "workspace" },
        "nativeResume": resume,
        "nativeFork": fork,
        "sandboxCommands": commands("sandbox"),
        "hostCommands": commands("hostCommands"),
        "readProject": readiness(Action::available()),
        "editProject": readiness(Action::requires_check("请核对本轮工程检出和编辑授权")),
    });
    status["actions"] = actions;
    status
}
