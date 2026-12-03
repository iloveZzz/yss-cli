use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use time::{OffsetDateTime, format_description::well_known::Rfc3339};

use super::{JobRecord, acceptance, reads::StoredRun};
use crate::{
    error::Result,
    workbench::{model::Stage, store::Store},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunActivity {
    pub run_id: String,
    pub job_id: String,
    pub stage: Stage,
    pub goal_version: String,
    pub spec_digest: String,
    pub status: String,
    pub project_ids: Vec<String>,
    pub read_only: Option<bool>,
    pub result_available: bool,
    pub acceptance: Vec<ProjectActivity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectActivity {
    pub project_id: String,
    pub status: AcceptanceStatus,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AcceptanceStatus {
    Writing,
    Accepted,
    NoWrite,
    Failed,
    NeedsVerification,
}

pub(super) fn read_activities<'a>(
    store: &mut Store,
    runs: impl Iterator<Item = &'a StoredRun>,
    jobs: &BTreeMap<&str, &JobRecord>,
) -> Result<BTreeMap<String, Vec<RunActivity>>> {
    let mut grouped = BTreeMap::<String, Vec<(Option<OffsetDateTime>, RunActivity)>>::new();
    for run in runs {
        let (Some(stage), Some(goal_version), Some(spec_digest)) =
            (run.lifecycle_stage, &run.goal_version, &run.spec_digest)
        else {
            continue;
        };
        let Some(job) = jobs.get(run.job_id.as_str()) else {
            continue;
        };
        let read_only = match run.read_only {
            Some(value) => Some(value),
            None => store
                .run_event(&run.job_id)?
                .and_then(|event| event.get("readOnly").and_then(serde_json::Value::as_bool)),
        };
        let accepted_projects: BTreeSet<_> = run
            .applied_files
            .iter()
            .filter(|file| file.job_id.as_deref() == Some(run.job_id.as_str()))
            .filter_map(|file| file.project_id.as_deref())
            .collect();
        let acceptance = acceptance::round_activity(
            store,
            &run.id,
            &run.job_id,
            run.binding_revision,
            &accepted_projects,
        )?;
        let result_available = job.terminal()
            && !run.workspaces.is_empty()
            && run.workspaces.iter().all(|w| w.result_snapshot.is_some());
        grouped.entry(run.spec_id.clone()).or_default().push((
            OffsetDateTime::parse(&job.created_at, &Rfc3339).ok(),
            RunActivity {
                run_id: run.id.clone(),
                job_id: run.job_id.clone(),
                stage,
                goal_version: goal_version.clone(),
                spec_digest: spec_digest.clone(),
                status: job.status.clone(),
                project_ids: run.project_ids.clone(),
                read_only,
                result_available,
                acceptance,
            },
        ));
    }
    Ok(grouped
        .into_iter()
        .map(|(id, mut entries)| {
            entries.sort_unstable_by(|a, b| (&b.0, &b.1.job_id).cmp(&(&a.0, &a.1.job_id)));
            (
                id,
                entries.into_iter().map(|(_, activity)| activity).collect(),
            )
        })
        .collect())
}
