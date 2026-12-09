mod bot_cli;
#[allow(dead_code)]
pub mod content;
pub mod history;
pub(crate) mod impact;
pub(crate) mod instance_registry;
pub(crate) mod legacy_recovery;
pub mod lifecycle;
pub(crate) mod local_scan;
pub(crate) mod materials;
pub mod migration;
#[allow(dead_code)]
pub mod model;
pub(crate) mod node_runtime;
pub use node_runtime::package_runtime;
pub mod preview;
#[allow(dead_code)]
pub mod progress;
#[allow(dead_code)]
pub mod progress_agent;
mod project_lifecycle;
#[allow(dead_code)]
pub(crate) mod quality_loop;
pub mod query;
#[allow(dead_code)]
mod read_model;
#[allow(dead_code)]
pub mod registration;
pub(crate) mod research_sources;
#[allow(dead_code)]
pub mod service;
pub mod session;
#[allow(dead_code)]
pub mod sources;
#[allow(dead_code)]
pub(crate) mod spec_edit;
#[allow(dead_code)]
pub(crate) mod sqlite;
pub(crate) mod status;
pub(crate) mod storage_migration;
#[allow(dead_code)]
pub mod store;
#[allow(dead_code)]
mod sync;
pub mod tasks;
pub(crate) mod team;

#[allow(dead_code)]
pub(crate) mod activities;
#[allow(dead_code)]
pub mod artifacts;
mod checkout;
pub mod drafts;
#[allow(dead_code)]
pub mod jobs;

#[allow(dead_code)]
pub mod agent;
#[allow(dead_code)]
pub mod agent_protocol;
#[allow(dead_code)]
mod agent_scope;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
#[allow(dead_code)]
mod agent_sessions;
#[allow(dead_code)]
pub mod agent_workspace;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
#[allow(dead_code)]
mod assistant_ui;
#[allow(dead_code)]
mod ci_job;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
#[allow(dead_code)]
mod command_recovery;
#[allow(dead_code)]
mod dsh;
pub mod engineering;
#[allow(dead_code)]
pub mod integrations;
#[allow(dead_code)]
pub mod issue_lifecycle;
#[allow(dead_code)]
mod issues;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub mod managed_pi;
pub mod managed_tools;
#[allow(dead_code)]
mod merge_requests;
mod pnpm;
#[allow(dead_code)]
pub mod process;
