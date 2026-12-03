use super::{Runtime, conflict, sources};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    workbench::{
        agent::{AgentHost, AgentRuntime},
        agent_protocol::{self, PiModel, PiSession},
        dsh, grok,
        store::Store,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;

pub(super) const SESSION: &str = "botNativeSession";

#[derive(Deserialize, Serialize)]
#[serde(tag = "host", content = "session", rename_all = "lowercase")]
pub(super) enum AcpSession {
    Grok(grok::Session),
    Dsh(dsh::Session),
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub(super) enum HostSession {
    Acp(AcpSession),
    // Unversioned Bot records already store Pi's id and file directly.
    Pi(PiSession),
}

impl HostSession {
    pub(super) fn host(&self) -> AgentHost {
        match self {
            Self::Acp(AcpSession::Grok(_)) => AgentHost::Grok,
            Self::Acp(AcpSession::Dsh(_)) => AgentHost::Dsh,
            Self::Pi(_) => AgentHost::Pi,
        }
    }

    pub(super) fn available(&self, data_dir: &Path, run_id: &str, cwd: &Path) -> bool {
        match self {
            Self::Acp(AcpSession::Grok(session)) => {
                grok::session_available(data_dir, run_id, session)
            }
            Self::Acp(AcpSession::Dsh(session)) => {
                dsh::session_available(data_dir, run_id, &session.id)
            }
            Self::Pi(session) => agent_protocol::session_available(data_dir, run_id, cwd, session),
        }
    }
}

#[derive(Deserialize, Serialize)]
pub(super) struct NativeSession {
    pub session: HostSession,
    pub identity: String,
    pub model: PiModel,
    pub scope: Option<String>,
    #[serde(default)]
    pub context_key: Option<String>,
}

pub(super) fn load(store: &mut Store, conversation: &str) -> Result<Option<NativeSession>> {
    store.record(SESSION, conversation)
}

pub(super) fn save(store: &mut Store, conversation: &str, session: &NativeSession) -> Result<()> {
    store.put_record(SESSION, conversation, session)
}

pub(super) struct Prepared {
    pub backend: AgentRuntime,
    pub model: Option<PiModel>,
    pub identity: String,
}

impl Runtime {
    pub(super) fn validate(&self) -> Result<()> {
        if self.host == AgentHost::Codex {
            return Err(sources::invalid(
                "Bot 宿主须选择 Pi、Grok Build 或 DeepSeek Harness",
            ));
        }
        if let Some(model) = &self.model {
            model.validate_selection()?;
            if (self.host == AgentHost::Grok && model.provider != "xai")
                || (self.host == AgentHost::Dsh
                    && !matches!(
                        model.provider.as_str(),
                        "deepseek-official" | "deepseek-account"
                    ))
            {
                return Err(sources::invalid("所选模型与 Bot 宿主不匹配"));
            }
        }
        Ok(())
    }

    pub(super) fn prepare(
        &self,
        data_dir: &Path,
        protected: &[std::path::PathBuf],
        resumed_model: Option<&PiModel>,
        cancel: &Cancellation,
    ) -> Result<Prepared> {
        self.validate()?;
        let model = resumed_model.or(self.model.as_ref());
        if self.host == AgentHost::Pi {
            let pi = agent_protocol::require_runtime(cancel, protected, model, None)?;
            let identity = pi
                .identity()
                .ok_or_else(|| conflict("无法核对 Pi 运行身份"))?;
            return Ok(Prepared {
                model: pi.model.clone().or_else(|| model.cloned()),
                backend: AgentRuntime::Pi(pi),
                identity,
            });
        }
        let (status, issue_key) = match self.host {
            AgentHost::Grok => (grok::probe(cancel, protected, model, false), "grokIssue"),
            AgentHost::Dsh => (dsh::probe(data_dir, cancel, model, false), "dshIssue"),
            _ => unreachable!("validated Bot host"),
        };
        cancel.check()?;
        let (expected, identity) = checked_status(&status, issue_key)?;
        let backend = match self.host {
            AgentHost::Grok => AgentRuntime::Grok(grok::prepare_run(
                cancel, protected, model, &expected, &identity,
            )?),
            AgentHost::Dsh => {
                AgentRuntime::Dsh(dsh::prepare(data_dir, cancel, &expected, &identity)?)
            }
            _ => unreachable!("validated Bot host"),
        };
        Ok(Prepared {
            backend,
            model: Some(expected),
            identity,
        })
    }
}

fn checked_status(status: &Value, issue_key: &str) -> Result<(PiModel, String)> {
    let unavailable = || {
        YssError::new(
            ErrorCode::NotReady,
            status["message"].as_str().unwrap_or("Bot 宿主未就绪"),
        )
        .context(issue_key, status["issue"].as_str().unwrap_or("runtime"))
        .context("httpStatus", 409)
    };
    if status["available"] != true {
        return Err(unavailable());
    }
    let model = PiModel::new(
        status["model"]["provider"].as_str().unwrap_or_default(),
        status["model"]["id"].as_str().unwrap_or_default(),
    )
    .ok_or_else(|| conflict("无法核对 Bot 宿主的实际模型"))?;
    let identity = status["identity"]
        .as_str()
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .ok_or_else(|| conflict("无法核对 Bot 宿主的运行身份"))?;
    Ok((model, identity.into()))
}
