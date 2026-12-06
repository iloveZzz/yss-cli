use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    workbench::{
        agent::ProjectMode,
        agent_protocol::{PiModel, ThinkingLevel},
        agent_workspace::Workspace,
        jobs::JobContext,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub(super) mod tools;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Session {
    pub id: String,
    pub identity: String,
    pub scope_identity: String,
}

fn unavailable(issue: &str, message: &str) -> YssError {
    YssError::new(ErrorCode::NotReady, message).context("dshIssue", issue)
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub(super) fn remote_error(error: &Value) -> YssError {
    let code = error["code"].as_i64();
    let message = error["message"].as_str().unwrap_or("").to_ascii_lowercase();
    if code == Some(-32000)
        || [
            "credential",
            "authenticat",
            "unauthorized",
            "api key",
            "sign in",
        ]
        .iter()
        .any(|term| message.contains(term))
    {
        return unavailable(
            "credentials",
            "请先在本机 DeepSeek Harness 中登录或核对模型授权",
        );
    }
    unavailable("protocol", "DeepSeek Harness 未确认本次 ACP 请求")
}

pub(super) struct Runtime {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    installation: macos::Installation,
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    model: PiModel,
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
impl Runtime {
    pub(super) fn require_delivery_profile(&self) -> Result<()> {
        if self.installation.version() != "0.2.3-alpha.4" {
            return Err(unavailable(
                "deliveryProfile",
                "当前 DSH 构建尚未核对 Bot 工程任务的隔离 Profile",
            ));
        }
        Ok(())
    }
}

pub(super) fn probe(
    data_dir: &Path,
    cancel: &Cancellation,
    selected: Option<&PiModel>,
    refresh: bool,
) -> Value {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    let outcome = macos::probe(data_dir, cancel, selected, refresh);
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    let outcome: Result<Value> = {
        let _ = (data_dir, cancel, selected, refresh);
        Err(platform())
    };
    outcome.unwrap_or_else(|error| {
        json!({
            "host":"dsh", "available":false, "message":error.message,
            "issue":error.context.get("dshIssue"), "models":[]
        })
    })
}

pub(super) fn prepare(
    data_dir: &Path,
    cancel: &Cancellation,
    expected: &PiModel,
    identity: &str,
) -> Result<Runtime> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        let installation = macos::Installation::discover(data_dir, cancel)?;
        if installation.identity != identity {
            return Err(unavailable(
                "runtimeChanged",
                "DeepSeek Harness 的安装或登录配置已变化，请重新检测",
            ));
        }
        Ok(Runtime {
            installation,
            model: expected.clone(),
        })
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (data_dir, cancel, expected, identity);
        Err(platform())
    }
}

#[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
fn platform() -> YssError {
    unavailable("platform", "当前平台尚未验证 DeepSeek Harness 的本机隔离")
}

pub(super) fn session_available(data_dir: &Path, run_id: &str, session_id: &str) -> bool {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        macos::has_session(data_dir, run_id, session_id)
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (data_dir, run_id, session_id);
        false
    }
}

pub(super) fn delete_session(data_dir: &Path, run_id: &str) -> Result<()> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        macos::delete_session(data_dir, run_id)
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (data_dir, run_id);
        Ok(())
    }
}

pub(super) struct Turn<'a> {
    pub data_dir: &'a Path,
    pub run_id: &'a str,
    pub project: &'a Path,
    pub excluded: &'a [PathBuf],
    pub files: Option<(&'a [Workspace], &'a str, ProjectMode)>,
    pub scope_identity: &'a str,
    pub prompt: &'a str,
    pub resume: Option<&'a Session>,
    pub effort: Option<ThinkingLevel>,
    pub context: &'a JobContext,
    pub delivery: Option<&'a DeliveryAccess>,
}

#[derive(Clone)]
pub(super) struct DeliveryAccess {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub paths: Vec<String>,
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    pub verify: std::sync::Arc<dyn Fn() -> Result<()> + Send + Sync>,
}

pub(super) fn run(
    runtime: Runtime,
    turn: Turn<'_>,
    persist: impl FnOnce(Session, Value) -> Result<()>,
    before_prompt: impl FnOnce() -> Result<()>,
) -> Result<()> {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        macos::run(runtime, turn, persist, before_prompt)
    }
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    {
        let _ = (
            runtime,
            turn.data_dir,
            turn.run_id,
            turn.project,
            turn.excluded,
            turn.files,
            turn.scope_identity,
            turn.prompt,
            turn.resume,
            turn.effort,
            turn.context,
            turn.delivery,
            persist,
            before_prompt,
        );
        Err(platform())
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod edit;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod macos;
