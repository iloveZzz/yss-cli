//! Wire contract shared by the workbench service and the desktop shell.

use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u64 = 1;
pub const REQUIRED_CAPABILITIES: &[&str] = &[
    "challenge-v1",
    "flush-v1",
    "notification-v1",
    "attachment-v1",
    "quiesce-v1",
    "queue-pause-v1",
    "managed-shutdown-v1",
];
pub const ATTACHMENT_RENEW: &str = "attachment-renew-v1";

/// The service serializes its full build record. The shell can decode only
/// the fields it displays without changing the build record's other consumers.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo<B = DesktopBuild> {
    pub protocol: u64,
    pub instance_id: String,
    pub data_id: String,
    pub build: Option<B>,
    pub managed: bool,
    pub managed_owner_proof: Option<String>,
    pub capabilities: Vec<String>,
}

impl<B> DesktopInfo<B> {
    pub fn supports(&self, capability: &str) -> bool {
        self.capabilities.iter().any(|value| value == capability)
    }
}

#[derive(Deserialize)]
pub struct DesktopBuild {
    pub version: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenewAttachment {
    pub client_id: String,
    pub instance_id: String,
    pub managed_owner: Option<String>,
}
