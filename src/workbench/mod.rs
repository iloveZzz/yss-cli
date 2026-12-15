//! 工程维护、团队客户端与本机工作台客户端。个人数据始终由工作台服务管理。
mod bot_cli;
pub(crate) mod client;
mod connection;
mod data_dir;
pub mod engineering;
mod instance_registry;
pub(crate) mod local_scan;
pub mod model;
mod operations;
mod routing;
pub mod team;

fn now() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .expect("UTC format")
}
