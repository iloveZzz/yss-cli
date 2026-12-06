//! Adopted Markdown stays in local storage or the original Git history.
use super::*;
use crate::workbench::{
    model::SourceDocument,
    sqlite::{CommitEffects, RecordWrite},
};
use std::time::Duration;

pub(super) const ADOPTED: &str = "issueLifecycleAdopted";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capture {
    path: String,
    digest: String,
    captured_at: String,
}

pub(super) fn read_git(
    root: &Path,
    commit: &str,
    path: &str,
    digest: &str,
    cancel: &Cancellation,
) -> Result<String> {
    if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(sources::invalid("采用的提交标识无效"));
    }
    let path = RelPath::new(path)?;
    let mut git = crate::fs::git::command(root);
    git.args(["cat-file", "blob", &format!("{commit}:{}", path.as_str())]);
    let bytes = super::super::process::run_command(git, cancel, Duration::from_secs(6))?;
    if Sha256::of(&bytes).as_str() != digest {
        return Err(conflict("Git 正文与原轮采用内容不一致"));
    }
    String::from_utf8(bytes).map_err(|_| sources::invalid("原轮 Spec 正文无法按 UTF-8 读取"))
}

pub(super) fn remember(store: &mut Store, spec: &str, scope: &Scope) -> Result<()> {
    let Some(expected) = &scope.source.file_digest else {
        return Ok(());
    };
    let key = hash(&(spec, &scope.adopted))?;
    if store.has_record(ADOPTED, &key)? {
        return Ok(());
    }
    let source = sources::read_source(store.state(), spec)?;
    if source.digest != *expected {
        return Err(changed("Spec 正文已经变化，请重新核对采用版本"));
    }
    let record = Capture {
        path: source.source_path,
        digest: source.digest.clone(),
        captured_at: source.read_at,
    };
    store.write_extensions(&CommitEffects {
        records: vec![RecordWrite {
            kind: ADOPTED.into(),
            id: key,
            payload: Some(
                serde_json::to_string(&record).map_err(|_| conflict("无法留存本轮采用正文"))?,
            ),
        }],
        blobs: vec![(source.digest, source.text.into_bytes())],
    })
}

pub(in crate::workbench) fn document(
    handle: &Arc<Mutex<Store>>,
    spec: &str,
    adopted: &str,
    round: Option<&str>,
    cancel: &Cancellation,
) -> Result<SourceDocument> {
    if adopted.len() != 64 || !adopted.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(sources::invalid("采用版本标识无效"));
    }
    let mut store = jobs::lock_store(handle)?;
    let item = sources::spec(store.state(), spec)?.clone();
    let project = sources::project(store.state(), &item.project_id)?.clone();
    let binding = current_binding(&mut store, spec, round)?;
    if round.is_some()
        && binding
            .as_ref()
            .is_some_and(|binding| binding.scope.adopted != adopted)
    {
        return Err(changed("请求的正文版本与轮次采用版本不一致"));
    }
    if let Some(captured) = store.record::<Capture>(ADOPTED, &hash(&(spec, adopted))?)? {
        let text = String::from_utf8(store.blob(&captured.digest)?)
            .map_err(|_| sources::invalid("历史正文无法按 UTF-8 读取"))?;
        return Ok(SourceDocument {
            source_path: captured.path,
            spec_id: spec.into(),
            text,
            digest: captured.digest,
            read_at: captured.captured_at,
        });
    }
    let snapshot = service::snapshot_for_spec(&mut store, spec, cancel)?;
    if snapshot
        .specs
        .first()
        .and_then(|spec| spec.content.artifact_digest.as_deref())
        == Some(adopted)
    {
        return sources::read_source(store.state(), spec);
    }
    drop(store);
    let scope = match binding.filter(|binding| binding.scope.adopted == adopted) {
        Some(binding) => Some(binding.scope),
        None => status(handle, spec, round, cancel)?
            .scope
            .filter(|scope| scope.adopted == adopted),
    };
    if let Some(scope) = scope {
        let source = &scope.source;
        let root = Path::new(&project.root_path);
        let (repository, path) = stable_location(root, &item.source_path, cancel)?;
        if repository == source.repository
            && (path == source.path
                || automatic::previous_paths(root, &path, cancel)?.contains(&source.path))
            && let (Some(commit), Some(digest)) =
                (source.commit.as_deref(), source.file_digest.as_deref())
            && let Ok(text) = read_git(root, commit, &source.path, digest, cancel)
        {
            return Ok(SourceDocument {
                source_path: item.source_path,
                spec_id: spec.into(),
                text,
                digest: digest.into(),
                read_at: sources::now(),
            });
        }
    }
    Err(sources::missing(
        "本机当前检出和已有 Git 对象中没有该轮采用正文",
    ))
}
