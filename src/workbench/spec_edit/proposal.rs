use super::*;

pub(in crate::workbench) const RECORD: &str = "specDshProposal";

#[derive(Clone, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Basis {
    spec_id: String,
    session_id: String,
    request_id: String,
    spec_digest: Sha256,
    checkout_digest: Sha256,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Operation {
    Target { path: String },
    Start { path: String, baseline: Sha256 },
    Complete { replacement: String },
    Failed,
    Status,
    Preview,
    Cancel,
    Apply { authorization: Sha256 },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::workbench) struct Request {
    basis: Basis,
    operation: Operation,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Generating,
    Proposed,
    Failed,
    Canceled,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::workbench) struct Proposal {
    basis: Basis,
    path: String,
    baseline: Sha256,
    status: Status,
    created_at: String,
    updated_at: String,
    replacement: Option<String>,
}

impl Proposal {
    pub(in crate::workbench) fn history(&self) -> Value {
        json!({
            "id":self.basis.request_id,"sessionId":self.basis.session_id,"host":"dsh",
            "specDigest":self.basis.spec_digest,"checkoutDigest":self.basis.checkout_digest,
            "status":self.status,"authorizedPath":self.path,
            "createdAt":self.created_at,"updatedAt":self.updated_at,
            "writes":{"items":[],"truncated":false},
        })
    }

    pub(in crate::workbench) fn matches(&self, spec: &str, session: Option<&str>) -> bool {
        self.basis.spec_id == spec && session.is_none_or(|id| self.basis.session_id == id)
    }

    pub(in crate::workbench) fn created_at(&self) -> &str {
        &self.created_at
    }
}

fn conflict(message: &str) -> YssError {
    YssError::new(ErrorCode::Conflict, message)
}

fn write(store: &mut Store, proposal: &mut Proposal) -> Result<()> {
    proposal.updated_at = sources::now();
    store.put_record(RECORD, &proposal.basis.request_id, proposal)
}

fn target(store: &Store, basis: &Basis, path: &str, cancel: &Cancellation) -> Result<Value> {
    // Compute a proof over exactly the same root, file identity and Git state used for writing.
    let proof_text = format!("YSS proposal baseline {}", basis.request_id);
    let preview = execute_with_writer(
        store.data_dir(),
        Edit {
            spec_id: &basis.spec_id,
            path,
            request_id: None,
            authorization: None,
            dsh_session_id: Some(&basis.session_id),
        },
        None,
        proof_text,
        cancel,
    )?;
    if preview["specDigest"].as_str() != Some(basis.spec_digest.as_str())
        || preview["checkoutDigest"].as_str() != Some(basis.checkout_digest.as_str())
    {
        return Err(conflict("采用版本或检出已变化，请重新核对目标文件"));
    }
    Ok(json!({"path":path,"before":preview["before"],"baseline":preview["authorization"]}))
}

pub(in crate::workbench) fn operate(
    shared: &Arc<Mutex<Store>>,
    request: Request,
    cancel: &Cancellation,
) -> Result<Value> {
    let Request { basis, operation } = request;
    validate_request_id(&basis.request_id)?;
    if !basis.request_id.starts_with("dsh-edit-")
        || !valid_dsh_session_id(&basis.session_id, &basis.spec_id)
    {
        return Err(sources::invalid("修改建议的原生轮次无效"));
    }
    let mut store = super::super::jobs::lock_store(shared)?;
    cancel.check()?;
    if let Operation::Target { path } = operation {
        return target(&store, &basis, &path, cancel);
    }
    let prior = store.record::<Proposal>(RECORD, &basis.request_id)?;
    if let Some(record) = &prior
        && record.basis != basis
    {
        return Err(conflict("该轮绑定了不同的会话或检出"));
    }
    if let Operation::Start { path, baseline } = operation {
        if let Some(record) = prior {
            if record.path != path || record.baseline != baseline {
                return Err(conflict("该轮已绑定另一份发送范围"));
            }
            return Ok(json!({"dispatch":false,"round":record.history()}));
        }
        if store
            .record::<Receipt>(super::RECORD, &basis.request_id)?
            .is_some()
            || store
                .record::<ReviewReceipt>(REVIEW_RECORD, &basis.request_id)?
                .is_some()
            || store
                .record::<Unaccepted>(UNACCEPTED_RECORD, &basis.request_id)?
                .is_some()
        {
            return Err(conflict("该轮已受理过其他操作"));
        }
        for other in store.records::<Proposal>(RECORD)? {
            if other.basis.session_id == basis.session_id
                && matches!(other.status, Status::Generating | Status::Proposed)
                && store
                    .record::<Receipt>(super::RECORD, &other.basis.request_id)?
                    .is_none()
            {
                return Err(conflict("该会话已有待核对的修改建议"));
            }
        }
        let current = target(&store, &basis, &path, cancel)?;
        if current["baseline"].as_str() != Some(baseline.as_str()) {
            return Err(conflict("文件自核对后已变化，请重新核对发送范围"));
        }
        let mut proposal = Proposal {
            basis,
            path,
            baseline,
            status: Status::Generating,
            created_at: sources::now(),
            updated_at: String::new(),
            replacement: None,
        };
        write(&mut store, &mut proposal)?;
        return Ok(json!({"dispatch":true,"round":proposal.history(),"before":current["before"]}));
    }
    let mut proposal = prior.ok_or_else(|| sources::missing("原修改建议尚未受理"))?;
    if let Some(receipt) = store.record::<Receipt>(super::RECORD, &basis.request_id)? {
        if matches!(operation, Operation::Status | Operation::Apply { .. }) {
            return Ok(receipt.history());
        }
        return Err(conflict("原轮已有实际结果，请查阅回执"));
    }
    match operation {
        Operation::Status => Ok(proposal.history()),
        Operation::Complete { replacement } if proposal.status == Status::Generating => {
            if replacement.len() as u64 > TEXT_LIMIT || replacement.contains('\0') {
                return Err(sources::invalid("模型建议超过支持的文本范围"));
            }
            proposal.replacement = Some(replacement);
            proposal.status = Status::Proposed;
            write(&mut store, &mut proposal)?;
            Ok(proposal.history())
        }
        Operation::Failed if proposal.status == Status::Generating => {
            proposal.status = Status::Failed;
            write(&mut store, &mut proposal)?;
            Ok(proposal.history())
        }
        Operation::Cancel if matches!(proposal.status, Status::Generating | Status::Proposed) => {
            proposal.status = Status::Canceled;
            proposal.replacement = None;
            write(&mut store, &mut proposal)?;
            Ok(proposal.history())
        }
        Operation::Preview | Operation::Apply { .. } if proposal.status == Status::Proposed => {
            let Some(replacement) = proposal.replacement.take() else {
                return Err(sources::invalid("原轮缺少可核对的文本建议"));
            };
            let current = target(&store, &basis, &proposal.path, cancel)?;
            if current["baseline"].as_str() != Some(proposal.baseline.as_str()) {
                return Err(conflict("生成建议后文件或检出已变化，请重新开始一轮"));
            }
            let data_dir = store.data_dir().to_path_buf();
            let mut edit = Edit {
                spec_id: &basis.spec_id,
                path: &proposal.path,
                request_id: None,
                authorization: None,
                dsh_session_id: Some(&basis.session_id),
            };
            if let Operation::Apply { authorization } = operation {
                edit.request_id = Some(&basis.request_id);
                edit.authorization = Some(&authorization);
                execute_with_writer(&data_dir, edit, Some(&mut store), replacement, cancel)
            } else {
                execute_with_writer(&data_dir, edit, None, replacement, cancel)
            }
        }
        _ => Err(conflict("该原轮目前不接受此操作，请核对建议或回执状态")),
    }
}
