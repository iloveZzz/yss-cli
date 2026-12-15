//! CLI 参数及发送给工作台的枚举。退役参数仅用于兼容解析。
use crate::{
    error::{ErrorCode, Result, YssError},
    model::RelPath,
};
use serde::{Deserialize, Serialize};
use std::str::FromStr;

#[derive(
    Debug,
    Clone,
    Copy,
    Default,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Serialize,
    Deserialize,
    clap::ValueEnum,
)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    #[default]
    Unmarked,
    Research,
    Analysis,
    Spec,
    Prototype,
    Handoff,
    Implementation,
    Verification,
    Delivery,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Unmarked,
    Todo,
    Doing,
    Blocked,
    Done,
    Canceled,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum WorkEntity {
    #[default]
    Spec,
    Task,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum ActivityScope {
    #[default]
    Active,
    Inactive,
    All,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
#[value(rename_all = "camelCase")]
pub enum WorkSort {
    #[default]
    UpdatedDesc,
    TitleAsc,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum ContentStatus {
    Unmarked,
    Draft,
    Ready,
    Confirmed,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum ResponseKind {
    Answer,
    Defer,
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum ProgressBasis {
    #[default]
    Personal,
    Effective,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "camelCase")]
pub enum ConfirmationDecision {
    Confirm,
    Reject,
}
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedPath {
    pub project_id: String,
    pub path: String,
}

impl FromStr for ChangedPath {
    type Err = crate::error::YssError;

    fn from_str(value: &str) -> Result<Self> {
        let invalid = |message| YssError::new(ErrorCode::InvalidInput, message);
        let (project_id, path) = value
            .split_once(':')
            .ok_or_else(|| invalid("变更路径使用 工程ID:相对路径"))?;
        if project_id.is_empty() {
            return Err(invalid("变更路径缺少工程 ID"));
        }
        Ok(Self {
            project_id: project_id.into(),
            path: RelPath::new(path)?.into(),
        })
    }
}
