// Mirror captureSpecVersion: the prototype entry represents the entire static bundle.
use super::{
    approval::{field, hash, invalid, items},
    *,
};
use crate::model::RelPath;
use sha2::{Digest, Sha256};

const MAX_CAPTURE_BYTES: u64 = 48 << 20;

#[derive(Default)]
pub(super) struct Capture {
    pub files: BTreeMap<String, Value>,
    pub groups: BTreeMap<String, Vec<String>>,
    pub errors: Vec<String>,
    inputs: BTreeMap<String, [String; 2]>,
    bytes: u64,
}

fn fingerprint(path: &str, kind: &str, bytes: &[u8]) -> Value {
    let mut v =
        json!({"path":path,"kind":kind,"size":bytes.len(),"sha256":hash(bytes),"isText":false});
    if !bytes.contains(&0)
        && let Ok(t) = std::str::from_utf8(bytes)
    {
        v["isText"] = json!(true);
        v["normalizedSha256"] = json!(hash(t.replace("\r\n", "\n").as_bytes()));
    }
    v
}
fn read(root: &Path, path: &str, max: u64) -> Result<Vec<u8>> {
    if !is_safe_rel_path(path) || path.split('/').any(|p| p.eq_ignore_ascii_case(".yss")) {
        return Err(invalid("材料路径不安全").at(path));
    }
    Ok(crate::fs::read_checked(root, &RelPath::new(path)?, max)?.bytes)
}
fn is_source(bytes: &[u8]) -> Result<bool> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| invalid("HTML 入口必须为 UTF-8"))?
        .to_ascii_lowercase();
    if text.contains("/@vite/client") {
        return Ok(true);
    }
    // As in developmentEntry, look for a resource URL or module import.
    // File names in an embedded manifest or syntax grammar are just data.
    for key in ["src", "href", "import", "from"] {
        for (i, _) in text.match_indices(key) {
            if i > 0
                && (text.as_bytes()[i - 1].is_ascii_alphanumeric()
                    || text.as_bytes()[i - 1] == b'_')
            {
                continue;
            }
            let tail = text[i + key.len()..].trim_start();
            let value = match key {
                "src" | "href" => {
                    let Some(rest) = tail.strip_prefix('=') else {
                        continue;
                    };
                    rest.trim_start()
                }
                "import" => tail.strip_prefix('(').unwrap_or(tail).trim_start(),
                _ => tail,
            };
            let path = match value.chars().next() {
                Some(quote @ ('"' | '\'')) => value[1..].split(quote).next(),
                _ if matches!(key, "src" | "href") => {
                    value.split(|c: char| c.is_whitespace() || c == '>').next()
                }
                _ => None,
            };
            let path = path
                .unwrap_or_default()
                .split(['?', '#'])
                .next()
                .unwrap_or_default();
            if path.starts_with("/src/")
                || path.starts_with("./src/")
                || [".ts", ".tsx", ".vue"]
                    .iter()
                    .any(|suffix| path.ends_with(suffix))
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
fn prototype(root: &Path, path: &str, limit: u64) -> Result<(String, BTreeMap<String, Vec<u8>>)> {
    const MAX: u64 = 32 << 20;
    if !matches!(
        path.rsplit('.')
            .next()
            .unwrap_or("")
            .to_lowercase()
            .as_str(),
        "html" | "htm"
    ) {
        return Err(invalid("原型需要静态 HTML 入口"));
    }
    let mut entry = path.to_string();
    let mut first = read(root, path, MAX.min(limit))?;
    if is_source(&first)? {
        if path.ends_with("dist/index.html") || path.rsplit('/').next() != Some("index.html") {
            return Err(invalid("原型尚未构建"));
        }
        entry = format!(
            "{}dist/index.html",
            path.strip_suffix("index.html").unwrap()
        );
        first = read(root, &entry, MAX.min(limit))?;
        if is_source(&first)? {
            return Err(invalid("原型尚未构建"));
        }
    }
    let dir = entry.rsplit_once('/').map_or("", |x| x.0);
    let mut budget = limit - first.len() as u64;
    let mut files = BTreeMap::from([(entry.clone(), first)]);
    let mut todo = vec![(dir.to_owned(), 0)];
    let mut count = 0;
    let repo = crate::fs::Root::open(root)?;
    while let Some((base, depth)) = todo.pop() {
        let parent = (!base.is_empty())
            .then(|| RelPath::new(&base))
            .transpose()?;
        for name in repo.list(parent.as_ref())? {
            count += 1;
            if count > 10000 || depth > 12 {
                return Err(invalid("原型目录过大"));
            }
            if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "src") {
                continue;
            }
            let file = if base.is_empty() {
                name
            } else {
                format!("{base}/{name}")
            };
            if file == entry {
                continue;
            }
            let path = RelPath::new(&file)?;
            if repo.entry_metadata(&path)?.is_some_and(|m| m.is_dir()) {
                todo.push((file, depth + 1));
                continue;
            }
            if let Some((_,ext))=file.rsplit_once('.') && "html htm js mjs css json svg png jpg jpeg webp avif bmp gif ico woff woff2 ttf wasm mp4 webm mp3 ogg".split_whitespace().any(|e|ext.eq_ignore_ascii_case(e)){
                let bytes=read(root,&file,MAX.min(budget))?;
                budget-=bytes.len() as u64;
                files.insert(file,bytes);
            }
        }
    }
    Ok((entry, files))
}

impl Capture {
    fn add(&mut self, root: &Path, path: &str, kind: &str) -> Result<()> {
        let (target, files) = if kind == "prototype" {
            prototype(root, path, MAX_CAPTURE_BYTES)?
        } else {
            (
                path.to_string(),
                BTreeMap::from([(path.to_string(), read(root, path, 16 << 20)?)]),
            )
        };
        // An explicitly linked supplement can also be inside the static bundle.
        // Charge each path once, but still verify both reads and digest both inputs.
        let added: u64 = files
            .iter()
            .filter(|(p, _)| !self.files.contains_key(*p))
            .map(|(_, bytes)| bytes.len() as u64)
            .sum();
        if self.bytes + added > MAX_CAPTURE_BYTES {
            return Err(invalid("规格材料超过可保存的范围"));
        }
        let mut sums = [Sha256::new(), Sha256::new()];
        self.groups
            .insert(path.to_owned(), files.keys().cloned().collect());
        for (p, bytes) in files {
            let f = fingerprint(&p, kind, &bytes);
            if !self.files.contains_key(&p) {
                self.bytes += bytes.len() as u64
            }
            if kind == "prototype" {
                for (i, sum) in sums.iter_mut().enumerate() {
                    sum.update((p.len() as u64).to_le_bytes());
                    sum.update(p.as_bytes());
                    if i == 1 && f["isText"] == true {
                        sum.update(Sha256::digest(
                            std::str::from_utf8(&bytes)
                                .unwrap()
                                .replace("\r\n", "\n")
                                .as_bytes(),
                        ));
                    } else {
                        sum.update(Sha256::digest(&bytes))
                    }
                }
            } else {
                self.inputs.insert(p.clone(), hashes(&f));
            }
            if let Some(previous) = self.files.get(&p) {
                if previous["sha256"] != f["sha256"] {
                    return Err(invalid("读取期间材料已变化"));
                }
                if previous["kind"] == "prototype" {
                    continue;
                }
            }
            self.files.insert(p, f);
        }
        if kind == "prototype" {
            self.inputs
                .insert(target, sums.map(|s| format!("{:x}", s.finalize())));
        }
        Ok(())
    }
    pub fn digest(&self, scope: &str, normalized: bool, rename: Option<(&str, &str)>) -> String {
        let mut entries: Vec<_> = self
            .inputs
            .iter()
            .map(|(p, s)| {
                let path = rename
                    .filter(|(from, _)| p == from)
                    .map_or(p.as_str(), |(_, to)| to);
                (path, &s[usize::from(normalized)])
            })
            .collect();
        entries.sort();
        hash(format!("{}\n", json!([scope, entries])).as_bytes())
    }
}
fn hashes(f: &Value) -> [String; 2] {
    let raw = field(f, "sha256");
    [
        raw.to_owned(),
        f["normalizedSha256"].as_str().unwrap_or(raw).to_owned(),
    ]
}
pub(super) fn capture(root: &Path, path: &str, text: &str, meta: &Value) -> Capture {
    let mut c = Capture {
        bytes: text.len() as u64,
        ..Default::default()
    };
    let f = fingerprint(path, "spec", text.as_bytes());
    c.inputs.insert(path.to_owned(), hashes(&f));
    c.files.insert(path.to_owned(), f);
    let mut targets = BTreeMap::new();
    let resources = items(meta, "resources");
    for r in resources {
        let p = field(r, "target");
        if r["usage"] == "reference" {
            continue;
        }
        if r["targetType"] != "local" || p == path {
            c.errors
                .push(format!("{} 需要核实本地材料", field(r, "label")));
            continue;
        }
        targets.insert(p.to_string(), field(r, "kind"));
    }
    if let Some((parent, name)) = path.rsplit_once('/')
        && let Some(key) = name.strip_suffix("-spec.md")
        && parent.rsplit('/').next() == Some(key)
    {
        let interaction = format!("{parent}/{key}-interaction.md");
        let source = format!("prototypes/{key}/index.html");
        let built = format!("prototypes/{key}/dist/index.html");
        let optional = |kind: &str| !resources.iter().any(|r| r["kind"] == kind);
        if optional("interaction")
            && !resources.iter().any(|r| r["target"] == interaction)
            && read(root, &interaction, MAX_SPEC_BYTES)
                .ok()
                .is_some_and(|b| !String::from_utf8_lossy(&b).contains("<!-- yss-spec"))
        {
            targets.entry(interaction).or_insert("interaction");
        }
        if optional("prototype")
            && !resources
                .iter()
                .any(|r| r["target"] == source || r["target"] == built)
        {
            for p in [built, source] {
                if read(root, &p, 32 << 20).is_ok() {
                    targets.insert(p, "prototype");
                    break;
                }
            }
        }
    }
    for (p, kind) in targets {
        if let Err(err) = c.add(root, &p, kind) {
            c.errors.push(format!("{p} · {}", err.message))
        }
    }
    c
}
