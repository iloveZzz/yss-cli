use super::{model::WorkbenchState, sources, store::Store};
use crate::error::{ErrorCode, Result, YssError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub(super) const KIND: &str = "specResearchSource";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResearchSource {
    id: String,
    project_id: String,
    title: String,
    reference: String,
    session: String,
    notes: String,
    spec_id: Option<String>,
    recorded_at: String,
}

#[derive(Deserialize, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind",
    deny_unknown_fields
)]
pub(crate) enum Operation {
    Record {
        id: String,
        title: String,
        reference: String,
        session: String,
        #[serde(default)]
        notes: String,
        spec_id: Option<String>,
    },
    Claim {
        id: String,
        spec_id: String,
    },
}

fn verify_project(state: &WorkbenchState, project: &str, spec: Option<&str>) -> Result<()> {
    if !sources::project(state, project)?.active {
        return Err(sources::invalid("所属工程已停用"));
    }
    if let Some(id) = spec
        && super::tasks::active_spec(state, id)?.project_id != project
    {
        return Err(sources::invalid("请核对调研来源与所选 Spec 的工程"));
    }
    Ok(())
}

pub(crate) fn read(store: &mut Store, project: &str) -> Result<Value> {
    sources::project(store.state(), project)?;
    let records: Vec<_> = store
        .records::<ResearchSource>(KIND)?
        .into_iter()
        .filter(|record| record.project_id == project)
        .collect();
    Ok(json!({"sources":records}))
}

pub(crate) fn update(store: &mut Store, project: &str, operation: Operation) -> Result<Value> {
    let value = match operation {
        Operation::Record {
            id,
            title,
            reference,
            session,
            notes,
            spec_id,
        } => {
            verify_project(store.state(), project, spec_id.as_deref())?;
            let old = store.record::<ResearchSource>(KIND, &id)?;
            let value = ResearchSource {
                id,
                project_id: project.into(),
                title,
                reference,
                session,
                notes,
                spec_id,
                recorded_at: old
                    .as_ref()
                    .map_or_else(sources::now, |source| source.recorded_at.clone()),
            };
            if value.id.trim().is_empty()
                || value.id.len() > 128
                || [&value.title, &value.reference, &value.session]
                    .iter()
                    .any(|text| text.trim().is_empty() || text.len() > 2048)
                || value.notes.len() > 4096
            {
                return Err(sources::invalid(
                    "调研来源需要有效编号、名称、原始出处和会话",
                ));
            }
            if let Some(old) = old {
                let mut requested = value;
                if requested.spec_id.is_none() {
                    requested.spec_id.clone_from(&old.spec_id);
                }
                if old == requested {
                    return Ok(json!(old));
                }
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "该调研来源编号已用于其他内容",
                ));
            }
            value
        }
        Operation::Claim { id, spec_id } => {
            verify_project(store.state(), project, Some(&spec_id))?;
            let mut source = store
                .record::<ResearchSource>(KIND, &id)?
                .filter(|source| source.project_id == project)
                .ok_or_else(|| sources::missing("调研来源不存在"))?;
            if let Some(current) = &source.spec_id {
                if current == &spec_id {
                    return Ok(json!(source));
                }
                return Err(YssError::new(
                    ErrorCode::Conflict,
                    "此调研来源已归入另一条 Spec",
                ));
            }
            source.spec_id = Some(spec_id);
            source
        }
    };
    store.put_record(KIND, &value.id, &value)?;
    Ok(json!(value))
}

pub(super) fn append_linked(
    text: &mut String,
    rows: Option<&Vec<(String, String)>>,
    spec: &str,
) -> Result<()> {
    let mut linked = Vec::new();
    for (_, row) in rows.into_iter().flatten() {
        let source: ResearchSource =
            serde_json::from_str(row).map_err(|_| sources::invalid("关联调研来源记录格式无效"))?;
        if source.spec_id.as_deref() == Some(spec) {
            linked.push(source);
        }
    }
    if !linked.is_empty() {
        text.push_str("\n## 已关联调研来源\n");
        for source in linked {
            text.push_str(&format!(
                "\n- {} · {} · 原会话 {}\n",
                source.title, source.reference, source.session
            ));
            if !source.notes.is_empty() {
                text.push_str(&source.notes);
                text.push('\n');
            }
        }
    }
    Ok(())
}
