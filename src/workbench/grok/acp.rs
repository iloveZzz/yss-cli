use super::not_ready;
use crate::{
    error::{ErrorCode, Result, YssError},
    workbench::agent::acp::{deny_permission, stdio::Adapter},
};
use serde_json::Value;

pub(super) const ADAPTER: Adapter = Adapter {
    name: "Grok Build",
    protocol_error: protocol,
    spawn_error: || not_ready("sandbox", "无法启动受控的 Grok Build 进程"),
    reply,
    callback: deny_permission,
};

pub(in crate::workbench) fn protocol(message: &str) -> YssError {
    not_ready("protocol", message)
}

pub(in crate::workbench) fn rate_limited() -> YssError {
    YssError::new(ErrorCode::Network, "Grok Build 暂时限制了模型请求")
        .context("grokIssue", "rateLimit")
}

pub(in crate::workbench) fn remote_error(error: &Value) -> YssError {
    let code = error["code"].as_i64();
    let status = error["data"]["http_status"].as_u64();
    if status == Some(402) {
        return not_ready("quota", "当前 Grok Build 账号的使用额度已用完");
    }
    if code == Some(-32003) || status == Some(429) {
        return rate_limited();
    }
    let message = error["message"].as_str().unwrap_or("").to_ascii_lowercase();
    if code == Some(-32000)
        || message.contains("authenticat")
        || message.contains("not logged")
        || message.contains("sign in")
        || message.contains("unauthorized")
    {
        return not_ready("credentials", "Grok Build 需要在专用配置中登录或重新登录");
    }
    protocol("Grok Build 拒绝了 ACP 请求")
}

pub(in crate::workbench) fn reply(frame: &Value) -> Result<Value> {
    if let Some(error) = frame.get("error") {
        return Err(remote_error(error));
    }
    frame
        .get("result")
        .cloned()
        .ok_or_else(|| protocol("Grok Build ACP 响应缺少结果"))
}
