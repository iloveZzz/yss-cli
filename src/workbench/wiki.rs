use super::{
    content,
    integrations::{self, BoundHome, HomeImport, HomeRow},
    jobs,
    model::WorkbenchState,
    preview,
    registration::percent_decode,
    sources,
    store::Store,
};
use crate::{
    cancel::Cancellation,
    error::{ErrorCode, Result, YssError},
    fs::{self, Root},
    model::{RelPath, Sha256},
};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::UNIX_EPOCH,
};

const MAX_CATALOG_BYTES: usize = 16 * 1024 * 1024;
const MAX_CATALOG_ENTRIES: usize = 8192;
const MAX_ORIGINAL_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Address {
    #[serde(default)]
    repo: String,
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Library {
    #[serde(default)]
    repo: String,
    directory: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Destination {
    Page {
        address: Address,
        #[serde(default)]
        fragment: String,
    },
    Link {
        from: Address,
        href: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Catalog {
    home_title: String,
    repo: String,
    directory: String,
    repositories: Vec<Repository>,
    status: &'static str,
    complete: bool,
    index: Option<Address>,
    pages: Vec<Page>,
}

#[derive(Serialize)]
struct Repository {
    id: String,
    title: String,
}

#[derive(Serialize)]
struct Page {
    address: Address,
    title: String,
    text: String,
    links: Vec<Link>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Link {
    label: String,
    href: String,
    chapter: Option<usize>,
    target: Option<Address>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Document {
    address: Address,
    fragment: String,
    repo_title: String,
    title: String,
    kind: &'static str,
    file_type: String,
    modified_at: Option<String>,
    read_at: String,
    digest: Option<String>,
    text: Option<String>,
    links: Vec<Link>,
    spec_id: Option<String>,
    preview_path: Option<String>,
}

struct Home {
    record: HomeImport,
    bound: Option<BoundHome>,
    stale: bool,
    state: WorkbenchState,
}

fn leaf(path: &str) -> &str {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path)
}

impl Home {
    fn load(store: &Arc<Mutex<Store>>, id: &str) -> Result<Self> {
        let (record, bound, state) = {
            let mut store = jobs::lock_store(store)?;
            let record: HomeImport = store
                .record("homeImport", id)?
                .ok_or_else(|| sources::missing("产品 Home 不存在"))?;
            (
                record,
                store.record::<BoundHome>("homeBinding", id)?,
                store.state().clone(),
            )
        };
        let current = Root::open(Path::new(&record.root))
            .and_then(|root| integrations::home_map_text(&root, &record.source_path))
            .ok();
        let stale = integrations::home_stale(&record, bound.as_ref(), current.as_deref())?;
        Ok(Self {
            record,
            bound,
            stale,
            state,
        })
    }

    fn repository(&self, key: &str) -> Result<(&str, &str, Option<&HomeRow>)> {
        if key.is_empty() {
            if self.state.projects.iter().any(|project| {
                !project.active
                    && fs::alias_key(&project.root_path) == fs::alias_key(&self.record.root)
            }) {
                return Err(binding_error(
                    "bindingReview",
                    leaf(&self.record.root),
                    "当前 Home 工程已停用",
                ));
            }
            return Ok((&self.record.root, leaf(&self.record.root), None));
        }
        let row = self
            .record
            .rows
            .iter()
            .find(|row| row.id == key)
            .ok_or_else(|| {
                binding_error("bindingRequired", key, "目标工程尚未绑定到此产品 Home")
            })?;
        let binding = self
            .bound
            .iter()
            .flat_map(|bound| &bound.bindings)
            .find(|binding| binding.entry_id == row.id)
            .ok_or_else(|| {
                binding_error("bindingRequired", key, "目标工程尚未绑定到此产品 Home")
            })?;
        if self.stale
            || !self.state.projects.iter().any(|project| {
                project.active
                    && Some(project.id.as_str()) == binding.project_id.as_deref()
                    && fs::alias_key(&project.root_path) == fs::alias_key(&binding.root_path)
            })
        {
            return Err(binding_error(
                "bindingReview",
                key,
                "目标工程的绑定需要重新核对",
            ));
        }
        Ok((&binding.root_path, &row.id, Some(row)))
    }

    fn repository_key(&self, alias: &str) -> Result<String> {
        if alias == leaf(&self.record.root) {
            return Ok(String::new());
        }
        let named = self.record.rows.iter().find(|row| row.id == alias);
        let remote_name = alias.to_ascii_lowercase();
        let mut ids = self
            .record
            .rows
            .iter()
            .filter(|row| {
                integrations::row_remote(row)
                    .and_then(|remote| remote.rsplit('/').next().map(str::to_owned))
                    .is_some_and(|name| name == remote_name)
                    || self
                        .bound
                        .iter()
                        .flat_map(|bound| &bound.bindings)
                        .any(|binding| {
                            binding.entry_id == row.id && leaf(&binding.root_path) == alias
                        })
            })
            .map(|row| row.id.as_str());
        let key = if let Some(row) = named {
            row.id.as_str()
        } else {
            let key = ids.next().unwrap_or(alias);
            if ids.next().is_some() {
                return Err(binding_error(
                    "bindingReview",
                    alias,
                    "目标工程名称有多个匹配，需核对绑定",
                ));
            }
            key
        };
        let (root, _, _) = self
            .repository(key)
            .map_err(|error| error.context("destinationRepo", alias))?;
        Ok(if fs::alias_key(root) == fs::alias_key(&self.record.root) {
            String::new()
        } else {
            key.to_owned()
        })
    }

    fn repositories(&self) -> Vec<Repository> {
        let mut repositories = vec![Repository {
            id: String::new(),
            title: leaf(&self.record.root).into(),
        }];
        for row in &self.record.rows {
            if let Ok((root, title, _)) = self.repository(&row.id)
                && fs::alias_key(root) != fs::alias_key(&self.record.root)
            {
                repositories.push(Repository {
                    id: row.id.clone(),
                    title: title.into(),
                });
            }
        }
        repositories
    }

    fn resolve(&self, from: &Address, href: &str) -> Result<(Address, String)> {
        checked_path(&from.path)?;
        let (raw_path, raw_fragment) = href.split_once('#').unwrap_or((href, ""));
        let fragment = percent_decode(raw_fragment)?;
        if raw_path.is_empty() {
            return Ok((from.clone(), fragment));
        }
        let decoded = percent_decode(raw_path)?;
        if decoded.starts_with('/') || decoded.contains(['\\', ':', '?']) {
            return Err(denied("链接必须是项目内相对路径或外部 HTTP(S) 地址"));
        }
        let mut parts: Vec<&str> = from
            .path
            .rsplit_once('/')
            .map(|(parent, _)| parent.split('/').collect())
            .unwrap_or_default();
        let mut sibling = false;
        for part in decoded.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    if sibling && parts.len() <= 1 {
                        return Err(denied("链接超出产品 Home 的工程范围"));
                    }
                    if parts.pop().is_none() {
                        sibling = true;
                    }
                }
                _ => parts.push(part),
            }
        }
        let (repo, path) = if sibling {
            let Some((alias, tail)) = parts.split_first() else {
                return Err(denied("链接超出产品 Home 的工程范围"));
            };
            let path = tail.join("/");
            checked_path(&path)?;
            let repo = self
                .repository_key(alias)
                .map_err(|error| error.context("destinationPath", &path))?;
            (repo, path)
        } else {
            (from.repo.clone(), parts.join("/"))
        };
        checked_path(&path)?;
        Ok((Address { repo, path }, fragment))
    }

    fn destination(&self, destination: Destination) -> Result<(Address, String)> {
        match destination {
            Destination::Page { address, fragment } => Ok((address, fragment)),
            Destination::Link { from, href } => {
                // A detached Home binding cannot be used even to follow a link from it.
                self.repository(&from.repo)?;
                self.resolve(&from, &href)
            }
        }
    }
}

fn binding_error(reason: &str, repo: &str, message: &str) -> YssError {
    YssError::new(ErrorCode::NotReady, message)
        .context("reason", reason)
        .context("httpStatus", 409)
        .context("destinationRepo", repo)
}

fn verify_binding(root: &Root, row: Option<&HomeRow>, cancel: &Cancellation) -> Result<()> {
    if let Some(row) = row {
        integrations::verify_home_binding_root(row, root, cancel).map_err(|error| {
            if error.code == ErrorCode::Cancelled {
                return error;
            }
            binding_error("bindingReview", &row.id, "目标工程的绑定需要重新核对").context(
                "hint",
                "确认当前检出目录的 Git origin 和仓内位置仍与产品 Home 的仓库地图一致。",
            )
        })?;
    }
    Ok(())
}

fn denied(message: &str) -> YssError {
    YssError::new(ErrorCode::UnsafePath, message)
        .context("reason", "unreadable")
        .context("httpStatus", 403)
}

fn checked_path(path: &str) -> Result<RelPath> {
    let rel = RelPath::new(path).map_err(|_| denied("无法访问此相对路径"))?;
    if path
        .split('/')
        .any(|part| matches!(part.to_ascii_lowercase().as_str(), ".git" | ".yss"))
    {
        return Err(denied("无法访问工程内部管理目录"));
    }
    Ok(rel)
}

fn missing(error: &YssError) -> bool {
    error
        .context
        .get("kind")
        .is_some_and(|kind| kind == "NotFound")
}

fn read_error(error: YssError, address: &Address, title: &str) -> YssError {
    let reason = if missing(&error) {
        "missingFile"
    } else {
        "unreadable"
    };
    let message = if missing(&error) {
        "找不到目标文件"
    } else {
        "当前无法访问该材料"
    };
    YssError::new(error.code, message)
        .context("reason", reason)
        .context("httpStatus", if missing(&error) { 404 } else { 403 })
        .context("destinationRepo", title)
        .context("destinationPath", &address.path)
}

fn markdown_file(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn describe(home: &Home, address: &Address, text: &str) -> (String, Vec<Link>) {
    let mut title = None;
    let mut heading = None;
    let mut heading_count = 0;
    let mut heading_text = String::new();
    let mut pending = None::<Link>;
    let mut links = Vec::new();
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
    for event in Parser::new_ext(text, options) {
        match event {
            Event::Start(Tag::Heading { .. }) => {
                heading = Some(heading_count);
                heading_count += 1;
                heading_text.clear();
            }
            Event::End(TagEnd::Heading(_)) => {
                if !heading_text.trim().is_empty() && title.is_none() {
                    title = Some(heading_text.trim().to_owned());
                }
            }
            Event::Start(Tag::Link { dest_url, .. }) => {
                let href = dest_url.into_string();
                let target = home.resolve(address, &href).ok().map(|(target, _)| target);
                pending = Some(Link {
                    label: String::new(),
                    href,
                    chapter: heading,
                    target,
                });
            }
            Event::End(TagEnd::Link) => {
                if let Some(mut link) = pending.take() {
                    if link.label.trim().is_empty() {
                        link.label.clone_from(&link.href);
                    }
                    links.push(link);
                }
            }
            Event::Text(value) | Event::Code(value) => {
                if title.is_none() && heading.is_some() {
                    heading_text.push_str(&value);
                }
                if let Some(link) = &mut pending {
                    link.label.push_str(&value);
                }
            }
            _ => {}
        }
    }
    let title = title.unwrap_or_else(|| sources::title("", &address.path));
    (title, links)
}

pub(super) fn catalog(
    store: &Arc<Mutex<Store>>,
    home_id: &str,
    library: Library,
    cancel: &Cancellation,
) -> Result<Catalog> {
    let home = Home::load(store, home_id)?;
    let directory = library.directory.as_deref().unwrap_or("").trim();
    let default = directory.is_empty();
    let directory = if default { "wiki" } else { directory };
    let (root_path, _, row) = home.repository(&library.repo)?;
    let mut view = Catalog {
        home_title: leaf(&home.record.root).into(),
        repositories: home.repositories(),
        repo: library.repo,
        directory: directory.into(),
        status: "ready",
        complete: true,
        index: None,
        pages: vec![],
    };
    let (root, path) = match Root::open(Path::new(root_path)).and_then(|root| {
        verify_binding(&root, row, cancel)?;
        let path = (directory != ".")
            .then(|| checked_path(directory))
            .transpose()?;
        if let Some(path) = &path
            && !root.source_metadata(path)?.is_dir()
        {
            return Err(denied("Wiki 位置不是目录"));
        }
        Ok((root, path))
    }) {
        Ok(value) => value,
        Err(error) if matches!(error.code, ErrorCode::NotReady | ErrorCode::Cancelled) => {
            return Err(error);
        }
        Err(error) => {
            view.status = if default && missing(&error) {
                "unconfigured"
            } else {
                "unreadable"
            };
            view.complete = false;
            return Ok(view);
        }
    };

    let index = if directory == "." {
        "index.md".into()
    } else {
        format!("{directory}/index.md")
    };
    let mut pending = vec![path];
    let mut limit = MAX_CATALOG_ENTRIES;
    let mut remaining = MAX_CATALOG_BYTES;
    // Read the home first, so it is still reachable when a large library exceeds index limits.
    if let Ok(text) = sources::text(&root, &index) {
        let address = Address {
            repo: view.repo.clone(),
            path: index.clone(),
        };
        let (title, links) = describe(&home, &address, &text);
        remaining -= text.len();
        view.index = Some(address.clone());
        view.pages.push(Page {
            address,
            title,
            text,
            links,
        });
    }
    while let Some(folder) = pending.pop() {
        cancel.check()?;
        if limit == 0 || remaining == 0 {
            view.complete = false;
            break;
        }
        let (entries, complete) = match root.source_entries(folder.as_ref(), &mut limit, cancel) {
            Ok(value) => value,
            Err(error) if error.code == ErrorCode::Cancelled => return Err(error),
            Err(_) => {
                view.complete = false;
                continue;
            }
        };
        view.complete &= complete;
        for (name, meta) in entries {
            cancel.check()?;
            if name.starts_with('.') {
                continue;
            }
            let path = match &folder {
                Some(folder) => folder.join(&name),
                None => RelPath::new(&name),
            };
            let Ok(path) = path else {
                view.complete = false;
                continue;
            };
            if meta.is_dir() {
                pending.push(Some(path));
            } else if markdown_file(path.as_str()) {
                if path.as_str() == index && view.index.is_some() {
                    continue;
                }
                if meta.len() > remaining as u64 {
                    view.complete = false;
                    continue;
                }
                let Ok(text) = sources::text(&root, path.as_str()) else {
                    view.complete = false;
                    continue;
                };
                if text.len() > remaining {
                    view.complete = false;
                    continue;
                }
                remaining -= text.len();
                let address = Address {
                    repo: view.repo.clone(),
                    path: path.into(),
                };
                let (title, links) = describe(&home, &address, &text);
                if address.path == index {
                    view.index = Some(address.clone());
                }
                view.pages.push(Page {
                    address,
                    title,
                    text,
                    links,
                });
            }
        }
    }
    root.revalidate()?;
    view.pages
        .sort_by(|a, b| a.address.path.cmp(&b.address.path));
    if view.pages.is_empty() {
        view.status = if view.complete { "empty" } else { "unreadable" };
    }
    Ok(view)
}

fn project_specs<'a>(
    home: &'a Home,
    root_path: &str,
) -> impl Iterator<Item = &'a super::model::SpecRecord> + use<'a> {
    let key = fs::alias_key(root_path);
    let project = home
        .state
        .projects
        .iter()
        .find(|project| project.active && fs::alias_key(&project.root_path) == key);
    home.state.specs.iter().filter(move |spec| {
        spec.active && project.is_some_and(|project| project.id == spec.project_id)
    })
}

fn prototype(home: &Home, root: &Root, root_path: &str, path: &str) -> Option<(String, String)> {
    project_specs(home, root_path).find_map(|spec| {
        let text = sources::text(root, &spec.source_path).ok()?;
        let metadata = content::metadata(&text).ok()?;
        let target = content::preview_target(spec, metadata.as_ref(), root, path)?;
        preview::check_entry(root, &target).ok()?;
        Some((spec.id.clone(), target))
    })
}

pub(super) fn open(
    store: &Arc<Mutex<Store>>,
    home_id: &str,
    destination: Destination,
    cancel: &Cancellation,
) -> Result<Document> {
    let home = Home::load(store, home_id)?;
    let (address, fragment) = home.destination(destination)?;
    let (root_path, repo_title, row) = home
        .repository(&address.repo)
        .map_err(|error| error.context("destinationPath", &address.path))?;
    let path = checked_path(&address.path)?;
    let root = Root::open(Path::new(root_path))
        .map_err(|error| read_error(error, &address, repo_title))?;
    verify_binding(&root, row, cancel)
        .map_err(|error| error.context("destinationPath", &address.path))?;
    let metadata = root
        .source_metadata(&path)
        .map_err(|error| read_error(error, &address, repo_title))?;
    if !metadata.is_file() {
        return Err(denied("目标不是可打开的普通文件"));
    }
    let modified_at = metadata
        .modified()
        .ok()
        .map(|time| time.into_std())
        .filter(|time| *time >= UNIX_EPOCH)
        .and_then(|time| {
            time::OffsetDateTime::from(time)
                .format(&time::format_description::well_known::Rfc3339)
                .ok()
        });
    let file_type = Path::new(&address.path)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("文件")
        .to_uppercase();
    let mut text = None;
    let mut links = vec![];
    let mut title = leaf(&address.path).into();
    let mut spec_id = None;
    let mut preview_path = None;
    let mut kind = "attachment";
    if markdown_file(&address.path) {
        let body = sources::text(&root, &address.path)
            .map_err(|error| read_error(error, &address, repo_title))?;
        (title, links) = describe(&home, &address, &body);
        text = Some(body);
        spec_id = project_specs(&home, root_path)
            .find(|spec| fs::alias_key(&spec.source_path) == fs::alias_key(&address.path))
            .map(|spec| spec.id.clone());
        kind = "markdown";
    } else if file_type == "HTML"
        && let Some((spec, target)) = prototype(&home, &root, root_path, &address.path)
    {
        kind = "prototype";
        spec_id = Some(spec);
        preview_path = Some(target);
    }
    root.revalidate()?;
    let digest = text
        .as_ref()
        .map(|text| Sha256::of(text.as_bytes()).as_str().to_owned());
    Ok(Document {
        address,
        fragment,
        repo_title: repo_title.into(),
        title,
        kind,
        file_type,
        modified_at,
        read_at: sources::now(),
        digest,
        text,
        links,
        spec_id,
        preview_path,
    })
}

pub(super) fn original(
    store: &Arc<Mutex<Store>>,
    home_id: &str,
    address: Address,
    cancel: &Cancellation,
) -> Result<Vec<u8>> {
    let home = Home::load(store, home_id)?;
    let (root_path, title, row) = home.repository(&address.repo)?;
    let path = checked_path(&address.path)?;
    let root =
        Root::open(Path::new(root_path)).map_err(|error| read_error(error, &address, title))?;
    verify_binding(&root, row, cancel)
        .map_err(|error| error.context("destinationPath", &address.path))?;
    let meta = root
        .source_metadata(&path)
        .map_err(|error| read_error(error, &address, title))?;
    if !meta.is_file() {
        return Err(denied("目标不是可打开的普通文件"));
    }
    if meta.len() > MAX_ORIGINAL_BYTES {
        return Err(
            sources::invalid("原件超过 16 MiB 下载上限，请使用显示的工程路径打开")
                .context("httpStatus", 413),
        );
    }
    let file = root.source_read(&path, MAX_ORIGINAL_BYTES)?;
    root.revalidate()?;
    Ok(file.bytes)
}
