use super::*;

const BASIS: &str = "botDeliveryEvidenceBasis";
const MAX_BASIS_BYTES: usize = 96 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum BasisKind {
    CommandOutput,
    CiResult,
    ManualObservation,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BasisInput {
    kind: BasisKind,
    reference: Option<String>,
    text: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Basis {
    kind: BasisKind,
    reference: Option<String>,
    digest: Sha256,
    frozen_digest: String,
    operator: String,
    created_at: String,
}

impl BasisInput {
    fn into_basis(self, frozen: &FrozenRef) -> Result<(Basis, Vec<u8>)> {
        if self.text.trim().is_empty()
            || self.text.len() > MAX_BASIS_BYTES
            || self.text.contains('\0')
        {
            return Err(sources::invalid("请提供不超过 96 KiB 的非空文本凭证"));
        }
        let reference = if self.kind == BasisKind::CiResult {
            let reference = bounded(self.reference.as_deref().unwrap_or_default(), 2048, true)?;
            if reference.chars().any(char::is_control) {
                return Err(sources::invalid("CI 作业编号或链接须使用单行文字"));
            }
            Some(reference)
        } else {
            None
        };
        let bytes = self.text.into_bytes();
        Ok((
            Basis {
                kind: self.kind,
                reference,
                digest: Sha256::of(&bytes),
                frozen_digest: frozen.digest.clone(),
                operator: operator(),
                created_at: sources::now(),
            },
            bytes,
        ))
    }
}

impl Basis {
    fn text(&self, store: &Store, frozen: &FrozenRef) -> Option<String> {
        if self.frozen_digest != frozen.digest {
            return None;
        }
        store
            .blob(self.digest.as_str())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
    }
}

fn commit(
    store: &mut Store,
    task: &mut Task,
    evidence_id: &str,
    basis: &Basis,
    bytes: Vec<u8>,
) -> Result<Value> {
    task.version += 1;
    store.write_extensions(&CommitEffects {
        records: vec![
            write(TASK, &task.id, task)?,
            write(BASIS, evidence_id, basis)?,
        ],
        blobs: vec![(basis.digest.as_str().to_owned(), bytes)],
    })?;
    Ok(json!({"id": task.id, "version": task.version}))
}

pub(super) fn save(
    store: &mut Store,
    task: &mut Task,
    evidence_id: &str,
    frozen: &FrozenRef,
    input: BasisInput,
) -> Result<Value> {
    if !access(store, task, frozen.revision).full() {
        return Err(conflict("验收凭证所关联的工程已不可访问"));
    }
    let (basis, bytes) = input.into_basis(frozen)?;
    commit(store, task, evidence_id, &basis, bytes)
}

fn receipt_frozen<'a>(task: &'a Task, row: &Evidence) -> Option<&'a FrozenRef> {
    task.receipts
        .iter()
        .find(|receipt| {
            receipt.frozen.id == row.frozen_id
                && receipt.frozen.revision == row.revision
                && receipt.evidence_ids.contains(&row.id)
        })
        .map(|receipt| &receipt.frozen)
}

fn find<'a>(task: &'a Task, evidence_id: &str) -> Result<&'a Evidence> {
    key(evidence_id)?;
    task.evidence
        .iter()
        .find(|row| row.id == evidence_id)
        .ok_or_else(|| sources::missing("找不到此任务的验收凭证"))
}

pub(super) fn attach_to_receipt(
    store: &mut Store,
    task: &mut Task,
    expected_version: u64,
    evidence_id: &str,
    input: BasisInput,
) -> Result<Value> {
    let row = find(task, evidence_id)?;
    let frozen = receipt_frozen(task, row).ok_or_else(|| conflict("此凭证未被原验收回执引用"))?;
    if !access(store, task, frozen.revision).full() {
        return Err(conflict("验收凭证所关联的工程已不可访问"));
    }
    let (basis, bytes) = input.into_basis(frozen)?;
    if let Some(prior) = store.record::<Basis>(BASIS, evidence_id)? {
        if prior.digest == basis.digest
            && prior.kind == basis.kind
            && prior.reference == basis.reference
            && prior.text(store, frozen).is_some()
        {
            return Ok(json!({"id": task.id, "version": task.version}));
        }
        return Err(conflict("原回执已关联验证凭证"));
    }
    version(task.version, expected_version)?;
    commit(store, task, evidence_id, &basis, bytes)
}

pub(super) fn available(store: &mut Store, row: &Evidence, frozen: &FrozenRef) -> Result<bool> {
    Ok(store
        .record::<Basis>(BASIS, &row.id)?
        .is_some_and(|basis| basis.text(store, frozen).is_some()))
}

pub(super) fn view(
    store: &mut Store,
    task: &Task,
    row: &Evidence,
    full_access: bool,
    current: bool,
) -> Result<Value> {
    let frozen = task
        .freezes
        .iter()
        .find(|frozen| frozen.id == row.frozen_id && frozen.revision == row.revision);
    let basis: Option<Basis> = if full_access {
        store.record(BASIS, &row.id)?
    } else {
        None
    };
    let available = frozen
        .zip(basis.as_ref())
        .is_some_and(|(frozen, basis)| basis.text(store, frozen).is_some());
    let effective = if current && (available || full_access && row.input.outcome == Outcome::NotRun)
    {
        row.input.outcome
    } else {
        Outcome::Unverified
    };
    let can_attach_basis =
        full_access && basis.is_none() && frozen.is_some() && receipt_frozen(task, row).is_some();
    let mut result = encode(row)?;
    result["basisKind"] = encode(basis.as_ref().map(|basis| basis.kind))?;
    result["basisAvailable"] = json!(available);
    result["canAttachBasis"] = json!(can_attach_basis);
    result["effectiveOutcome"] = encode(effective)?;
    result["current"] = json!(current);
    Ok(result)
}

pub(super) fn open(store: &mut Store, task: &Task, evidence_id: &str) -> Result<Value> {
    let row = find(task, evidence_id)?;
    if !access(store, task, row.revision).full() {
        return Err(conflict("验收凭证所关联的工程已不可访问"));
    }
    let frozen = task
        .freezes
        .iter()
        .find(|frozen| frozen.id == row.frozen_id && frozen.revision == row.revision)
        .ok_or_else(|| sources::missing("凭证所关联的冻结版本已缺失"))?;
    let basis = store
        .record::<Basis>(BASIS, evidence_id)?
        .ok_or_else(|| sources::missing("未保存可回查的凭证原文"))?;
    let text = basis
        .text(store, frozen)
        .ok_or_else(|| sources::missing("凭证原文或摘要已无法核实"))?;
    Ok(
        json!({"id": row.id, "itemId": row.input.item_id, "jobId": row.input.job_id,
        "frozenId": frozen.id, "basis": basis, "text": text}),
    )
}
