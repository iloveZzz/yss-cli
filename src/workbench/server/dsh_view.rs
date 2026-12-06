use crate::{
    error::{ErrorCode, Result, YssError},
    fs,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

const GRANT_LIFETIME: Duration = Duration::from_secs(45);
const VIEW_LIFETIME: Duration = Duration::from_secs(8 * 60 * 60);
const MAX_VIEWS: usize = 32;

struct Grant {
    expires: Instant,
    bridge: String,
    spec: Option<String>,
    job: Option<String>,
}

struct View {
    expires: Instant,
    pending: Option<HandoffRequest>,
}

#[derive(Default)]
pub(super) struct Views {
    grants: BTreeMap<String, Grant>,
    views: BTreeMap<String, View>,
    bridges: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct GrantRequest {
    pub(super) spec_id: Option<String>,
    pub(super) job_id: Option<String>,
    pub(super) notification_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct NoticeRequest {
    pub(super) after: Option<u64>,
    pub(super) notification_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ExchangeRequest {
    pub(super) grant: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TakeRequest {
    pub(super) bridge: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct HandoffRequest {
    pub(super) spec_id: String,
    pub(super) session_id: Option<String>,
}

impl Views {
    fn expire(&mut self) {
        let now = Instant::now();
        self.grants.retain(|_, grant| grant.expires > now);
        self.views.retain(|_, view| view.expires > now);
        self.bridges.retain(|_, key| self.views.contains_key(key));
    }

    pub(super) fn issue(
        &mut self,
        origin: &str,
        spec: Option<String>,
        job: Option<String>,
    ) -> Result<Value> {
        self.expire();
        if self.grants.len() >= MAX_VIEWS || self.views.len() >= MAX_VIEWS {
            return Err(YssError::new(
                ErrorCode::Locked,
                "DSH 工作台连接过多，请稍后重试",
            ));
        }
        let ticket = secret()?;
        let bridge = fs::unique_id()?;
        let url = format!("{origin}/#dsh={ticket}");
        self.grants.insert(
            ticket,
            Grant {
                expires: Instant::now() + GRANT_LIFETIME,
                bridge: bridge.clone(),
                spec,
                job,
            },
        );
        Ok(json!({"url":url,"bridge":bridge}))
    }

    pub(super) fn exchange(&mut self, ticket: &str) -> Result<Value> {
        self.expire();
        if self.views.len() >= MAX_VIEWS {
            return Err(YssError::new(
                ErrorCode::Locked,
                "DSH 工作台连接过多，请稍后重试",
            ));
        }
        let grant = self.grants.remove(ticket).ok_or_else(expired)?;
        let token = secret()?;
        let bearer = format!("Bearer {token}");
        self.views.insert(
            bearer.clone(),
            View {
                expires: Instant::now() + VIEW_LIFETIME,
                pending: None,
            },
        );
        self.bridges.insert(grant.bridge, bearer);
        Ok(json!({"token":token,"specId":grant.spec,"jobId":grant.job}))
    }

    pub(super) fn authorize(&mut self, bearer: &str) -> bool {
        self.expire();
        self.views.contains_key(bearer)
    }

    pub(super) fn handoff(&mut self, bearer: &str, request: HandoffRequest) -> Result<Value> {
        self.expire();
        let view = self.views.get_mut(bearer).ok_or_else(expired)?;
        if view.pending.is_some() {
            return Err(YssError::new(
                ErrorCode::Conflict,
                "DSH 尚在读取上一次打开请求",
            ));
        }
        view.pending = Some(request);
        Ok(json!({"submitted":true}))
    }

    pub(super) fn take(&mut self, bridge: &str) -> Value {
        self.expire();
        if let Some(view) = self
            .bridges
            .get(bridge)
            .and_then(|bearer| self.views.get_mut(bearer))
        {
            return match view.pending.take() {
                Some(request) => json!(request),
                None => json!({"specId":null}),
            };
        }
        if bridge.is_empty() || self.grants.values().any(|grant| grant.bridge == bridge) {
            json!({"specId":null})
        } else {
            json!({"specId":null,"inactive":true})
        }
    }

    pub(super) fn close(&mut self, bridge: &str) {
        self.grants.retain(|_, grant| grant.bridge != bridge);
        if let Some(bearer) = self.bridges.remove(bridge) {
            self.views.remove(&bearer);
        }
    }
}

fn secret() -> Result<String> {
    Ok(format!("{}{}", fs::unique_id()?, fs::unique_id()?))
}

fn expired() -> YssError {
    YssError::new(ErrorCode::NotReady, "请从 DSH 重新打开 YSS 工作台").context("httpStatus", 401)
}
