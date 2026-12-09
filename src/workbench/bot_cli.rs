use super::node_runtime::DirectNodeSession;
use crate::{
    cancel::Cancellation,
    cli::BotCommand,
    error::{ErrorCode, Result, YssError},
};
use serde_json::{Value, json};
use std::{
    thread,
    time::{Duration, Instant},
};

pub(super) fn execute(
    session: &DirectNodeSession,
    action: &BotCommand,
    cancel: &Cancellation,
) -> Result<Value> {
    let handshake = session.call("/api/node-session", None)?;
    if !handshake["capabilities"]
        .as_array()
        .is_some_and(|caps| caps.iter().any(|v| v == "bot-cli-v1"))
    {
        return Err(YssError::new(
            ErrorCode::NotReady,
            "当前工作台尚不支持普通 Bot CLI，请升级运行中的工作台服务",
        )
        .context("requiredCapability", "bot-cli-v1"));
    }
    match action {
        BotCommand::Run {
            request,
            assistant,
            project,
            conversation,
            task,
        } => {
            let mut body = json!({"requestId": request.request_id, "task": task});
            if let Some(id) = conversation {
                body["conversation"] = json!(id);
            } else {
                body["assistant"] = json!(assistant);
                body["project"] = json!(project);
            }
            match session.call("/api/bot-cli/run", Some(&body)) {
                Err(mut error)
                    if matches!(error.code, ErrorCode::Io | ErrorCode::NotReady)
                        && !error.context.contains_key("receiptState") =>
                {
                    let path = format!("/api/bot-cli/requests/{}", request.request_id);
                    let receipt = session.call(&path, None).ok();
                    if let Some(ref value) = receipt
                        && value["receiptState"] == "accepted"
                    {
                        return Ok(value.clone());
                    }
                    let state = receipt
                        .as_ref()
                        .and_then(|v| v["receiptState"].as_str())
                        .unwrap_or("unknown");
                    error = error
                        .context("requestId", &request.request_id)
                        .context("receiptState", state);
                    Err(error)
                }
                result => result,
            }
        }
        BotCommand::Status { request, wait } => {
            let path = format!("/api/bot-cli/requests/{}", request.request_id);
            let started = Instant::now();
            let budget = Duration::from_secs(u64::from(wait.unwrap_or(0)));
            cancel.check()?;
            let mut receipt =
                session.call_with_timeout(&path, None, (!budget.is_zero()).then_some(budget))?;
            loop {
                let settled = receipt["terminal"] == true
                    || receipt["jobStatus"] == "waitingInput"
                    || matches!(
                        receipt["receiptState"].as_str(),
                        Some("notAccepted" | "prepared")
                    );
                let left = budget.saturating_sub(started.elapsed());
                if wait.is_none() || settled || left.is_zero() {
                    receipt["waitExpired"] = json!(wait.is_some() && !settled && left.is_zero());
                    return Ok(receipt);
                }
                thread::sleep(left.min(Duration::from_millis(250)));
                cancel.check()?;
                let remaining = budget.saturating_sub(started.elapsed());
                if remaining.is_zero() {
                    receipt["waitExpired"] = json!(true);
                    return Ok(receipt);
                }
                match session.call_with_timeout(&path, None, Some(remaining)) {
                    Ok(latest) => receipt = latest,
                    Err(error)
                        if error.code == ErrorCode::NotReady && started.elapsed() >= budget =>
                    {
                        receipt["waitExpired"] = json!(true);
                        return Ok(receipt);
                    }
                    Err(error) => return Err(error),
                }
            }
        }
        BotCommand::Result(request) => session.call(
            &format!("/api/bot-cli/requests/{}/result", request.request_id),
            None,
        ),
        BotCommand::Stop(request) => session.call(
            &format!("/api/bot-cli/requests/{}/stop", request.request_id),
            Some(&json!({})),
        ),
    }
}
