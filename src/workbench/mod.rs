pub mod content;
pub mod history;
pub(crate) mod impact;
pub(crate) mod legacy_recovery;
pub mod lifecycle;
pub(crate) mod materials;
pub mod migration;
pub mod model;
pub(crate) mod node_runtime;
pub use node_runtime::package_runtime;
pub mod preview;
pub mod progress;
pub mod progress_agent;
pub mod progress_tracking;
mod project_lifecycle;
pub(crate) mod quality_loop;
pub mod query;
mod read_model;
pub mod registration;
pub(crate) mod research_sources;
pub mod server;
pub mod service;
pub mod session;
pub mod sources;
pub(crate) mod spec_edit;
pub(crate) mod sqlite;
pub(crate) mod status;
mod storage_maintenance;
pub(crate) mod storage_migration;
pub mod store;
mod sync;
pub mod tasks;
pub(crate) mod team;
mod wiki;

pub(crate) mod activities;
pub mod api;
pub mod artifacts;
pub mod backup;
mod bots;
mod checkout;
pub mod drafts;
pub mod jobs;

pub mod agent;
pub mod agent_protocol;
mod agent_scope;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
mod agent_sessions;
pub mod agent_workspace;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
mod assistant_ui;
mod ci_job;
#[cfg(all(target_os = "windows", target_arch = "x86_64"))]
#[allow(dead_code)]
mod command_recovery;
pub mod desktop_protocol;
mod dsh;
pub mod engineering;
pub mod integrations;
pub mod issue_lifecycle;
mod issues;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub mod managed_pi;
pub mod managed_tools;
mod merge_requests;
mod pnpm;
pub mod process;
