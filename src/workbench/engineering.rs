use crate::{
    bundle::{self, Bundle},
    cancel::Cancellation,
    codec,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root},
    model::{BuildInfo, InstallationKind, Profile, RelPath, Sha256},
    project::{self, ProjectRequest},
    scaffold::{self, GenerationContext},
    transaction, updater,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineeringOperation {
    Doctor,
    SkillsList,
    SkillsEnsure,
    Init,
    Attach,
    Sync,
    ScaffoldDdd,
    ScaffoldDdd7,
    ScaffoldMvc,
    ScaffoldFrontend,
    Recover,
    Upgrade,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpgradeOptions {
    pub source: Option<String>,
    pub to: Option<String>,
    pub artifact: Option<String>,
    pub sha256: Option<Sha256>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EngineeringRequest {
    pub operation: EngineeringOperation,
    pub root: String,
    pub profile: Option<Profile>,
    pub installation: Option<InstallationKind>,
    #[serde(default)]
    pub variables: BTreeMap<String, String>,
    #[serde(default)]
    pub skills: BTreeSet<String>,
    pub project_name: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub into_empty: bool,
    // Planning only. Final execution requires a new preview pinned to the created parent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pending_product: bool,
    pub backend: Option<scaffold::ScaffoldInputs>,
    pub upgrade: Option<UpgradeOptions>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EngineeringPreview {
    pub id: String,
    pub request: EngineeringRequest,
    pub report: Value,
    pub fingerprint: String,
    pub bundle_digest: String,
    pub created_at: String,
    pub context: GenerationContext,
}
fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::InvalidInput, message)
}
fn encode<T: Serialize>(value: &T) -> Result<Value> {
    serde_json::to_value(value).map_err(|_| invalid("无法编码工程操作结果"))
}
fn checked_root(path: &str, data_dir: &Path) -> Result<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(invalid("工程根目录必须为绝对路径"));
    }
    let path = fs::absolute(path)?;
    if path.starts_with(data_dir) || data_dir.starts_with(&path) {
        return Err(YssError::new(
            ErrorCode::UnsafePath,
            "工程操作不能覆盖工作台数据目录",
        ));
    }
    Ok(path)
}
fn field(name: &str, label: &str, kind: &str, required: bool, options: Value) -> Value {
    json!({"name":name,"label":label,"type":kind,"required":required,"options":options})
}
const MAX_BUNDLE_SKILL_BYTES: usize = 64 * 1024;
const SKILL_EXAMPLE_REF: &str = "references/example.md";

fn profile_key(profile: Profile) -> String {
    format!("{profile:?}").to_ascii_lowercase()
}

fn parse_skill_frontmatter(text: &str) -> (Option<String>, String, bool) {
    let normalized = text.replace("\r\n", "\n");
    let normalized = normalized.strip_prefix('\u{feff}').unwrap_or(&normalized);
    let mut name = None;
    let mut description = String::new();
    let mut manual_only = false;
    if let Some(rest) = normalized.strip_prefix("---\n")
        && let Some((header, _)) = rest.split_once("\n---")
    {
        for line in header.lines() {
            if let Some(val) = line.strip_prefix("name:") {
                let clean = val.trim().trim_matches(['\'', '"']).trim();
                if !clean.is_empty() {
                    name = Some(clean.to_owned());
                }
            } else if let Some(val) = line.strip_prefix("description:") {
                let clean = val.trim().trim_matches(['\'', '"']).trim();
                description = clean.chars().take(240).collect();
            } else if let Some(val) = line.strip_prefix("disable-model-invocation:")
                && val.trim() == "true"
            {
                manual_only = true;
            }
        }
        return (name, description, manual_only);
    }
    for line in normalized.lines() {
        if let Some(val) = line.strip_prefix("description:") {
            let clean = val.trim().trim_matches(['\'', '"']).trim();
            description = clean.chars().take(240).collect();
            break;
        }
    }
    (name, description, manual_only)
}

fn is_role_example_skill(name: &str) -> bool {
    matches!(
        name,
        "yss-integration-testing"
            | "yss-application-deploy"
            | "yss-service-maintenance"
            | "code-review"
    )
}

fn compute_skill_version(
    bundle: &Bundle,
    profile: Profile,
    dir_name: &str,
    skill_name: &str,
    content: &str,
) -> (String, bool) {
    let manifest_hash = Sha256::of(content.as_bytes()).to_string();
    let example_path = format!(".agents/skills/{dir_name}/{SKILL_EXAMPLE_REF}");
    let has_example_file = RelPath::new(&example_path)
        .ok()
        .and_then(|rel| bundle.profile(profile).ok()?.files.get(&rel))
        .is_some();
    if is_role_example_skill(skill_name)
        && content.contains(&format!("]({SKILL_EXAMPLE_REF})"))
        && let Ok(example_bytes) = bundle.read(profile, &example_path)
        && example_bytes.len() <= MAX_BUNDLE_SKILL_BYTES
    {
        let example_hash = Sha256::of(example_bytes).to_string();
        let composite = format!("{manifest_hash}\0{SKILL_EXAMPLE_REF}\0{example_hash}");
        return (Sha256::of(composite.as_bytes()).to_string(), true);
    }
    (manifest_hash, has_example_file)
}

// Only direct Markdown links in this skill can be fetched. Assets participate
// in version checks but are never served as executable content.
fn declared_references(text: &str) -> BTreeSet<&str> {
    text.split("](")
        .skip(1)
        .filter_map(|part| {
            let (path, _) = part.split_once(')')?;
            let path = path.split('#').next()?;
            let path = path.strip_prefix("./").unwrap_or(path);
            (path.starts_with("references/")
                && path.ends_with(".md")
                && path.len() <= 512
                && path.split('/').all(|segment| {
                    !segment.is_empty()
                        && segment != "."
                        && segment != ".."
                        && segment
                            .chars()
                            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
                })
                && RelPath::new(path).is_ok())
            .then_some(path)
        })
        .collect()
}

pub fn catalog(bundle_bytes: &[u8]) -> Result<Value> {
    let bundle = bundle::load(bundle_bytes)?;
    let root = field("root", "工程绝对路径", "path", true, json!([]));
    let profile = field(
        "profile",
        "工程类型",
        "select",
        true,
        json!(bundle.manifest.profiles.keys().collect::<Vec<_>>()),
    );
    let installation = field(
        "installation",
        "安装内容",
        "select",
        false,
        json!(["project", "skills"]),
    );
    let variables = field(
        "variables",
        "项目变量",
        "object",
        false,
        json!(["projectName", "businessDomain", "teamSize"]),
    );
    let mut operations = Vec::new();
    for (id, label, mutating, fields) in [
        ("doctor", "检查工程", false, vec![root.clone()]),
        ("skillsList", "查看技能", false, vec![root.clone()]),
        (
            "skillsEnsure",
            "安装技能",
            true,
            vec![
                root.clone(),
                field("skills", "技能", "skills", true, json!([])),
            ],
        ),
        (
            "init",
            "初始化空目录",
            true,
            vec![
                root.clone(),
                profile.clone(),
                installation.clone(),
                variables.clone(),
            ],
        ),
        (
            "attach",
            "接入已有工程",
            true,
            vec![
                root.clone(),
                profile.clone(),
                installation.clone(),
                variables.clone(),
            ],
        ),
        (
            "sync",
            "同步工程",
            true,
            vec![root.clone(), installation, variables],
        ),
        (
            "scaffoldDdd7",
            "生成七模块 DDD 工程",
            true,
            vec![
                root.clone(),
                field("backend", "后端配方", "backend", true, json!([])),
            ],
        ),
        (
            "scaffoldDdd",
            "生成六模块 DDD 工程",
            true,
            vec![
                root.clone(),
                field("backend", "后端配方", "backend", true, json!([])),
            ],
        ),
        (
            "scaffoldMvc",
            "生成 MVC 工程",
            true,
            vec![
                root.clone(),
                field("backend", "后端配方", "backend", true, json!([])),
            ],
        ),
        (
            "scaffoldFrontend",
            "生成前端工程",
            true,
            vec![
                root.clone(),
                field("projectName", "工程名", "text", true, json!([])),
            ],
        ),
        ("recover", "恢复未完成事务", true, vec![root.clone()]),
        (
            "upgrade",
            "升级 YSS 工具",
            true,
            vec![
                root,
                field(
                    "upgrade",
                    "升级来源与版本",
                    "upgrade",
                    true,
                    json!(["github", "gitlab"]),
                ),
            ],
        ),
    ] {
        operations.push(json!({"id":id,"label":label,"mutating":mutating,"fields":fields}));
    }
    let mut profiles = BTreeMap::new();
    let mut profile_catalog = BTreeMap::new();
    let mut skill_catalog = BTreeMap::new();
    for &profile in bundle.manifest.profiles.keys() {
        let pb = bundle.profile(profile)?;
        let available = pb.skills();
        let defaults = pb
            .installations
            .get(&InstallationKind::Project)
            .map(|inst| inst.defaults.clone())
            .unwrap_or_default();
        let optional: BTreeSet<String> = available.difference(&defaults).cloned().collect();
        let mut skill_refs = BTreeMap::new();
        let mut resources = BTreeMap::new();
        for dir_name in &available {
            let rel = format!(".agents/skills/{dir_name}/SKILL.md");
            if let Ok(bytes) = bundle.read(profile, &rel)
                && bytes.len() <= MAX_BUNDLE_SKILL_BYTES
                && let Ok(text) = std::str::from_utf8(bytes)
            {
                let (parsed_name, description, manual_only) = parse_skill_frontmatter(text);
                let skill_name = parsed_name.unwrap_or_else(|| dir_name.clone());
                let (fingerprint, has_example) =
                    compute_skill_version(&bundle, profile, dir_name, &skill_name, text);
                resources.insert(
                    dir_name.clone(),
                    skill_resources(&bundle, profile, dir_name, text)?,
                );
                skill_refs.insert(dir_name.clone(), fingerprint.clone());
                skill_catalog.entry(fingerprint).or_insert_with(|| {
                    json!({
                        "name": skill_name,
                        "description": description,
                        "manualOnly": manual_only,
                        "hasExample": has_example,
                    })
                });
            }
        }
        let key = profile_key(profile);
        profiles.insert(key.clone(), available);
        profile_catalog.insert(
            key.clone(),
            json!({
                "id": key,
                "defaultSkills": defaults,
                "optionalSkills": optional,
                "retiredSkills": pb.retired_skills,
                "skills": skill_refs,
                "resources": resources,
            }),
        );
    }
    Ok(json!({
        "operations": operations,
        "scaffold": scaffold::catalog(&bundle)?,
        "skills": profiles,
        "profileCatalog": profile_catalog,
        "skillCatalog": skill_catalog,
        "bundleDigest": bundle.digest,
        "processSource": BuildInfo::current().source,
        "processVersion": BuildInfo::current().version,
    }))
}

// Display-only dependencies. Keep in sync with projectSupportFiles in the workbench.
// Unlike references, these paths can never be requested through readBundleSkill.
fn support_files(dir_name: &str, text: &str) -> BTreeSet<String> {
    text.split("](")
        .skip(1)
        .filter_map(|part| {
            let path = part.split_once(')')?.0.split('#').next()?;
            let valid = |name: &str| {
                !name.is_empty()
                    && name.len() <= 100
                    && name
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            };
            if let Some(name) = path
                .strip_prefix("scripts/")
                .and_then(|v| v.strip_suffix(".mjs"))
            {
                return valid(name).then(|| format!(".agents/skills/{dir_name}/{path}"));
            }
            let file = path.strip_prefix("../../../.template-spec/")?;
            (file == "agents/spec-reader.md"
                || file
                    .strip_prefix("templates/")
                    .and_then(|v| v.strip_suffix(".md"))
                    .is_some_and(valid))
            .then(|| format!(".template-spec/{file}"))
        })
        .take(16)
        .collect()
}

fn skill_resources(bundle: &Bundle, profile: Profile, dir_name: &str, text: &str) -> Result<Value> {
    let pb = bundle.profile(profile)?;
    let prefix = format!(".agents/skills/{dir_name}/");
    let declared = declared_references(text);
    let mut references = BTreeMap::new();
    let mut assets = BTreeMap::new();
    for (path, file) in &pb.files {
        let Some(relative) = path.as_str().strip_prefix(&prefix) else {
            continue;
        };
        if declared.contains(relative) && file.descriptor.size <= MAX_BUNDLE_SKILL_BYTES as u64 {
            references.insert(relative, &file.descriptor.sha256);
        } else if relative.starts_with("assets/") {
            assets.insert(relative, &file.descriptor.sha256);
        }
    }
    let missing: Vec<_> = declared
        .iter()
        .filter(|path| !references.contains_key(**path))
        .collect();
    let mut support = BTreeMap::new();
    for file in support_files(dir_name, text) {
        let digest = pb
            .files
            .get(&RelPath::new(&file)?)
            .map(|f| &f.descriptor.sha256);
        support.insert(file, digest);
    }
    Ok(
        json!({"references":references,"assets":assets,"missing":missing,"support":support,
            "capabilities":{"declaredReferences":true,"assetDigests":true,"supportDigests":true}}),
    )
}

fn read_bundle_skill(
    bundle_bytes: &[u8],
    profile: Profile,
    skill: &str,
    reference: Option<&str>,
) -> Result<Value> {
    if skill.is_empty()
        || skill.contains('/')
        || skill.contains('\\')
        || skill == "."
        || skill == ".."
    {
        return Err(invalid("技能名称不合法"));
    }
    let bundle = bundle::load(bundle_bytes)?;
    let skill_rel = format!(".agents/skills/{skill}/SKILL.md");
    let skill_bytes = bundle.read(profile, &skill_rel)?;
    if skill_bytes.len() > MAX_BUNDLE_SKILL_BYTES {
        return Err(invalid("技能文件超出 64 KiB 上限"));
    }
    let skill_text =
        std::str::from_utf8(skill_bytes).map_err(|_| invalid("技能文件不是有效 UTF-8"))?;
    let (parsed_name, description, manual_only) = parse_skill_frontmatter(skill_text);
    let skill_name = parsed_name.unwrap_or_else(|| skill.to_owned());
    let (fingerprint, has_example) =
        compute_skill_version(&bundle, profile, skill, &skill_name, skill_text);

    let (body, content_digest) = if let Some(ref_path) = reference {
        if !declared_references(skill_text).contains(ref_path) {
            return Err(invalid("引用不在技能正文声明的参考资料范围内"));
        }
        let ref_rel = format!(".agents/skills/{skill}/{ref_path}");
        let ref_bytes = bundle.read(profile, &ref_rel)?;
        if ref_bytes.len() > MAX_BUNDLE_SKILL_BYTES {
            return Err(invalid("技能引用文件超出 64 KiB 上限"));
        }
        let ref_text =
            std::str::from_utf8(ref_bytes).map_err(|_| invalid("技能引用文件不是有效 UTF-8"))?;
        (ref_text.to_owned(), Sha256::of(ref_bytes).to_string())
    } else {
        (skill_text.to_owned(), Sha256::of(skill_bytes).to_string())
    };
    let key = profile_key(profile);
    Ok(json!({
        "id": format!("bundle:{key}/{skill}"),
        "profile": key,
        "skill": skill,
        "name": skill_name,
        "description": description,
        "manualOnly": manual_only,
        "hasExample": has_example,
        "fingerprint": fingerprint,
        "contentDigest": content_digest,
        "reference": reference,
        "resources": skill_resources(&bundle, profile, skill, skill_text)?,
        "content": body,
        "bundleDigest": bundle.digest,
    }))
}
pub fn inspect(bundle_bytes: &[u8], root: &str) -> Result<Value> {
    let path = Path::new(root);
    if !path.is_absolute() {
        return Err(invalid("工程根目录必须为绝对路径"));
    }
    let bundle = bundle::load(bundle_bytes)?;
    let doctor = project::doctor(path, &bundle);
    let skills = project::list_skills(path, &bundle);
    let tool = updater::doctor(path);
    let tracker = read_tracker(root)?;
    Ok(
        json!({"root":fs::absolute(path)?,"doctor":doctor.as_ref().ok(),"doctorError":doctor.err(),
        "skills":skills.as_ref().ok(),"skillsError":skills.err(),"tool":tool.as_ref().ok(),
        "toolError":tool.err(),"tracker":tracker,"processVersion":BuildInfo::current().version,
        "bundleDigest":bundle.digest,"source":bundle.manifest.source,"processSource":BuildInfo::current().source}),
    )
}
fn project_request(request: &EngineeringRequest, dry_run: bool) -> Result<ProjectRequest> {
    let root = PathBuf::from(&request.root);
    Ok(match request.operation {
        EngineeringOperation::Init | EngineeringOperation::Attach => {
            let install = project::InstallRequest {
                root,
                profile: request.profile.ok_or_else(|| invalid("请选择工程类型"))?,
                installation: request.installation,
                variables: request.variables.clone(),
                dry_run,
            };
            if matches!(request.operation, EngineeringOperation::Init) {
                ProjectRequest::Init(install)
            } else {
                ProjectRequest::Attach(install)
            }
        }
        EngineeringOperation::Sync => ProjectRequest::Sync(project::SyncRequest {
            root,
            profile: request.profile,
            installation: request.installation,
            variables: request.variables.clone(),
            dry_run,
        }),
        EngineeringOperation::SkillsEnsure => ProjectRequest::Ensure(project::EnsureRequest {
            root,
            profile: request.profile,
            skills: request.skills.clone(),
            dry_run,
        }),
        _ => return Err(invalid("此操作不生成工程安装计划")),
    })
}
fn backend_request(
    request: &EngineeringRequest,
    dry_run: bool,
    destination: scaffold::Destination,
) -> Result<scaffold::ScaffoldRequest> {
    Ok(scaffold::ScaffoldRequest {
        product_name: request.variables.get("projectName").cloned(),
        home_id: request.variables.get("homeId").cloned(),
        sibling_home: request
            .variables
            .get("siblingHome")
            .is_some_and(|v| v == "true"),
        architecture: if matches!(request.operation, EngineeringOperation::ScaffoldDdd7) {
            scaffold::Architecture::Ddd7
        } else if matches!(request.operation, EngineeringOperation::ScaffoldDdd) {
            scaffold::Architecture::Ddd
        } else {
            scaffold::Architecture::Mvc
        },
        input: request
            .backend
            .clone()
            .ok_or_else(|| invalid("请选择并填写后端完整配方"))?,
        output_dir: PathBuf::from(&request.root),
        destination,
        dry_run,
    })
}
fn frontend_request(
    request: &EngineeringRequest,
    dry_run: bool,
    destination: scaffold::Destination,
) -> Result<scaffold::frontend::FrontendRequest> {
    Ok(scaffold::frontend::FrontendRequest {
        product_name: request.variables.get("projectName").cloned(),
        home_id: request.variables.get("homeId").cloned(),
        sibling_home: request
            .variables
            .get("siblingHome")
            .is_some_and(|v| v == "true"),
        pending_product: request.pending_product,
        input: scaffold::frontend::FrontendInputs {
            project_name: request
                .project_name
                .clone()
                .ok_or_else(|| invalid("请填写工程名"))?,
        },
        output_dir: PathBuf::from(&request.root),
        destination,
        dry_run,
    })
}
fn upgrade_request(request: &EngineeringRequest, dry_run: bool) -> Result<updater::UpgradeRequest> {
    let options = request
        .upgrade
        .as_ref()
        .ok_or_else(|| invalid("请填写升级参数"))?;
    let source = match options.source.as_deref() {
        None => None,
        Some("github") => Some(crate::network::ReleaseSource::Github),
        Some("gitlab") => Some(crate::network::ReleaseSource::Gitlab),
        _ => return Err(invalid("升级来源不受支持")),
    };
    Ok(updater::UpgradeRequest {
        source,
        to: options.to.clone(),
        tool_root: Some(PathBuf::from(&request.root)),
        artifact: options.artifact.as_ref().map(PathBuf::from),
        sha256: options.sha256.clone(),
        dry_run,
    })
}
fn project_report(plan: &project::ProjectPlan, operation: EngineeringOperation) -> Result<Value> {
    let mut report = encode(&plan.report)?;
    if matches!(
        operation,
        EngineeringOperation::Init | EngineeringOperation::Attach
    ) {
        let mut files = BTreeMap::new();
        match &plan.action {
            project::Action::New(tree) => {
                for (path, file) in &tree.files {
                    if path.as_str() != project::state::STATE_PATH {
                        files.insert(path, Sha256::of(&file.bytes));
                    }
                }
            }
            project::Action::Transaction(changes) => {
                for operation in &changes.operations {
                    if let transaction::Operation::Create { path, file } = operation {
                        files.insert(path, Sha256::of(&file.bytes));
                    }
                }
            }
            project::Action::Unchanged => (),
        }
        report["generatedFiles"] = encode(&files)?;
    }
    Ok(report)
}

fn scaffold_report(
    bundle: &Bundle,
    request: &EngineeringRequest,
    context: &GenerationContext,
    current: Option<&Value>,
    cancel: &Cancellation,
) -> Result<Value> {
    let destination = match current {
        Some(report) if request.into_empty => scaffold::Destination::IntoEmpty {
            expected: Some(
                report["targetFingerprint"]
                    .as_str()
                    .ok_or_else(|| invalid("缺少空目录预览指纹"))?
                    .to_owned()
                    .try_into()?,
            ),
        },
        _ => scaffold::Destination::from_flag(request.into_empty),
    };
    let dry_run = current.is_none();
    let (mut report, files) = if matches!(request.operation, EngineeringOperation::ScaffoldFrontend)
    {
        let report = scaffold::frontend::generate(
            bundle,
            &frontend_request(request, dry_run, destination)?,
            cancel,
        )?;
        (encode(&report)?, report.publication.generated_files)
    } else {
        let report = scaffold::generate_with_context(
            bundle,
            &backend_request(request, dry_run, destination)?,
            context,
            cancel,
        )?;
        (encode(&report)?, report.publication.generated_files)
    };
    report["generatedFiles"] = encode(&files)?;
    Ok(report)
}

fn validate_destination(request: &EngineeringRequest) -> Result<()> {
    if request.into_empty
        && !matches!(
            request.operation,
            EngineeringOperation::ScaffoldDdd
                | EngineeringOperation::ScaffoldDdd7
                | EngineeringOperation::ScaffoldMvc
                | EngineeringOperation::ScaffoldFrontend
        )
    {
        return Err(invalid("intoEmpty 仅适用于脚手架生成"));
    }
    Ok(())
}

fn report(
    bundle: &Bundle,
    request: &EngineeringRequest,
    context: &GenerationContext,
    cancel: &Cancellation,
) -> Result<Value> {
    cancel.check()?;
    let path = Path::new(&request.root);
    match request.operation {
        EngineeringOperation::Doctor => encode(&project::doctor(path, bundle)?),
        EngineeringOperation::SkillsList => encode(&project::list_skills(path, bundle)?),
        EngineeringOperation::Init
        | EngineeringOperation::Attach
        | EngineeringOperation::Sync
        | EngineeringOperation::SkillsEnsure => project_report(
            &project::plan(bundle, &project_request(request, true)?)?,
            request.operation,
        ),
        EngineeringOperation::ScaffoldDdd
        | EngineeringOperation::ScaffoldDdd7
        | EngineeringOperation::ScaffoldMvc
        | EngineeringOperation::ScaffoldFrontend => {
            scaffold_report(bundle, request, context, None, cancel)
        }
        EngineeringOperation::Recover => encode(&transaction::recover(path, true, cancel)?),
        EngineeringOperation::Upgrade => encode(
            &updater::prepare(
                &upgrade_request(request, true)?,
                &BuildInfo::current(),
                cancel,
            )?
            .report,
        ),
    }
}
fn snapshot_tree(
    root: &Root,
    directory: &RelPath,
    out: &mut BTreeMap<String, FileSnapshot>,
) -> Result<()> {
    let snapshot = root.inspect(directory)?;
    out.insert(directory.as_str().into(), snapshot.clone());
    if matches!(snapshot, FileSnapshot::Directory { .. }) {
        for name in root.list(Some(directory))? {
            if out.len() > 40_000 {
                return Err(invalid("事务材料超过检查上限"));
            }
            snapshot_tree(root, &RelPath::new(format!("{directory}/{name}"))?, out)?;
        }
    }
    Ok(())
}
fn fingerprint(
    request: &EngineeringRequest,
    report: &Value,
    context: &GenerationContext,
    bundle: &Bundle,
) -> Result<String> {
    let path = Path::new(&request.root);
    if request.into_empty {
        // The report already includes a digest of the parent, target, system files and
        // complete .git inventory. Inspecting this child through its parent would
        // cross a nested repository boundary.
        let snapshot =
            json!({"request":request,"report":report,"context":context,"bundle":bundle.digest});
        return Ok(Sha256::of(&codec::encode_json(&snapshot)?).to_string());
    }
    if matches!(request.operation, EngineeringOperation::SkillsList) {
        // This read-only operation re-runs the query at execution time. Pin its
        // result and project identity without opening unrelated managed files.
        let root = Root::open(path)?;
        root.revalidate()?;
        let snapshot = json!({
            "request": request, "report": report, "context": context,
            "bundle": bundle.digest, "identity": root.identity
        });
        return Ok(Sha256::of(&codec::encode_json(&snapshot)?).as_str().into());
    }
    let mut files = BTreeMap::new();
    let identity;
    if path.exists() {
        let root = Root::open(path)?;
        identity = if matches!(request.operation, EngineeringOperation::Recover) {
            json!({"root":root.identity,"control":root.inspect(&RelPath::new(".yss")?)?,
                "lock":root.control_lock_identity()?})
        } else {
            encode(&root.identity)?
        };
        let mut paths = BTreeSet::from([
            ".yss/project.json".to_owned(),
            ".yss/tool.json".into(),
            ".yss/scaffold.json".into(),
        ]);
        for key in ["changes", "preserved"] {
            if let Some(items) = report.get(key).and_then(Value::as_array) {
                for item in items {
                    if let Some(path) = item
                        .as_str()
                        .or_else(|| item.get("path").and_then(Value::as_str))
                    {
                        paths.insert(path.into());
                    }
                }
            }
        }
        if let Ok((Some(state), _)) = project::state::detect(&root) {
            paths.extend(state.managed.keys().map(|p| p.as_str().to_owned()));
        }
        if let Some(name) = request
            .project_name
            .as_ref()
            .or_else(|| request.backend.as_ref().map(|b| &b.project_name))
        {
            paths.insert(name.clone());
        }
        if matches!(request.operation, EngineeringOperation::Upgrade) {
            paths.insert(updater::release::binary_name(&BuildInfo::current().target)?.into());
        }
        for path in paths {
            let path = RelPath::new(path)?;
            files.insert(path.as_str().into(), root.inspect(&path)?);
        }
        snapshot_tree(&root, &RelPath::new(".yss/transactions")?, &mut files)?;
        root.revalidate()?;
    } else {
        let parent = path
            .parent()
            .ok_or_else(|| invalid("工程根目录没有父目录"))?;
        let root = Root::open(parent)?;
        let name = RelPath::new(
            path.file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| invalid("工程目录名无效"))?,
        )?;
        identity = encode(&root.identity)?;
        files.insert(name.as_str().into(), root.inspect(&name)?);
    }
    let artifact = request
        .upgrade
        .as_ref()
        .and_then(|u| u.artifact.as_ref())
        .map(|artifact| {
            let path = Path::new(artifact);
            let parent = Root::open(path.parent().ok_or_else(|| invalid("归档路径无父目录"))?)?;
            parent
                .read_checked(
                    &RelPath::new(
                        path.file_name()
                            .and_then(|n| n.to_str())
                            .ok_or_else(|| invalid("归档名无效"))?,
                    )?,
                    crate::model::MAX_ASSET,
                )
                .map(|f| f.snapshot)
        })
        .transpose()?;
    Ok(Sha256::of(&codec::encode_json(&json!({"request":request,"report":report,"context":context,"bundle":bundle.digest,"identity":identity,"files":files,"artifact":artifact}))?).as_str().into())
}
fn build_preview(
    data_dir: &Path,
    bundle_bytes: &[u8],
    mut request: EngineeringRequest,
    cancel: &Cancellation,
) -> Result<EngineeringPreview> {
    validate_destination(&request)?;
    request.root = checked_root(&request.root, data_dir)?.display().to_string();
    let bundle = bundle::load(bundle_bytes)?;
    let context = GenerationContext::capture()?;
    let report = if request.pending_product {
        // Check the single missing product directory through the existing parent.
        // No temporary checkout and no executable preview for a path without a parent.
        let path = Path::new(&request.root);
        let init = matches!(request.operation, EngineeringOperation::Init);
        let product = if init {
            path.parent().ok_or_else(|| invalid("工程缺少产品目录"))?
        } else if matches!(
            request.operation,
            EngineeringOperation::ScaffoldDdd
                | EngineeringOperation::ScaffoldDdd7
                | EngineeringOperation::ScaffoldMvc
                | EngineeringOperation::ScaffoldFrontend
        ) && !request.into_empty
        {
            path
        } else {
            return Err(invalid("仅新建工程支持待创建的产品目录"));
        };
        let parent = Root::open(
            product
                .parent()
                .ok_or_else(|| invalid("产品目录缺少父目录"))?,
        )?;
        let name = RelPath::new(
            product
                .file_name()
                .and_then(|v| v.to_str())
                .ok_or_else(|| invalid("产品目录名无效"))?,
        )?;
        if parent.inspect(&name)? != FileSnapshot::Missing {
            return Err(invalid("产品目录已变化，请重新预览"));
        }
        let mut projected = request.clone();
        if init {
            // Render the new tree using the missing slot, preserving the actual project name.
            let child = RelPath::new(
                path.file_name()
                    .and_then(|v| v.to_str())
                    .ok_or_else(|| invalid("工程名无效"))?,
            )?;
            projected.root = product.display().to_string();
            projected
                .variables
                .entry("projectName".into())
                .or_insert_with(|| child.as_str().to_owned());
        }
        let mut result = report(&bundle, &projected, &context, cancel)?;
        if init {
            result["root"] = json!(request.root);
        }
        parent.revalidate()?;
        if parent.inspect(&name)? != FileSnapshot::Missing {
            return Err(invalid("产品目录已变化，请重新预览"));
        }
        result
    } else {
        report(&bundle, &request, &context, cancel)?
    };
    // Pin a moving online latest release to the exact previewed version.
    if matches!(request.operation, EngineeringOperation::Upgrade)
        && let Some(options) = &mut request.upgrade
        && options.artifact.is_none()
    {
        options.to = report
            .get("targetVersion")
            .and_then(Value::as_str)
            .map(str::to_owned);
    }
    Ok(EngineeringPreview {
        id: fs::unique_id()?,
        fingerprint: if request.pending_product {
            Sha256::of(&codec::encode_json(
                &json!({"pending":request,"report":report,"bundle":bundle.digest}),
            )?)
            .to_string()
        } else {
            fingerprint(&request, &report, &context, &bundle)?
        },
        request,
        report,
        bundle_digest: bundle.digest.as_str().into(),
        created_at: super::now(),
        context,
    })
}
fn run_preview(
    data_dir: &Path,
    bundle_bytes: &[u8],
    preview: EngineeringPreview,
    cancel: &Cancellation,
) -> Result<Value> {
    if preview.request.pending_product {
        return Err(invalid("须在创建产品目录后重新预览工程"));
    }
    validate_destination(&preview.request)?;
    checked_root(&preview.request.root, data_dir)?;
    cancel.check()?;
    let bundle = bundle::load(bundle_bytes)?;
    let verify = |current: &Value| {
        if (matches!(preview.request.operation, EngineeringOperation::Recover)
            && *current != preview.report)
            || bundle.digest.as_str() != preview.bundle_digest
            || fingerprint(&preview.request, current, &preview.context, &bundle)?
                != preview.fingerprint
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "工程、Bundle、参数或文件已改变，请重新预览",
            ));
        }
        Ok(())
    };
    let mut project_plan = if matches!(
        preview.request.operation,
        EngineeringOperation::Init
            | EngineeringOperation::Attach
            | EngineeringOperation::Sync
            | EngineeringOperation::SkillsEnsure
    ) {
        Some(project::plan(
            &bundle,
            &project_request(&preview.request, true)?,
        )?)
    } else {
        None
    };
    let current = match &project_plan {
        Some(plan) => project_report(plan, preview.request.operation)?,
        None if matches!(preview.request.operation, EngineeringOperation::Recover) => Value::Null,
        None => report(&bundle, &preview.request, &preview.context, cancel)?,
    };
    if !matches!(preview.request.operation, EngineeringOperation::Recover) {
        verify(&current)?;
    }
    cancel.check()?;
    let request = &preview.request;
    let result = match request.operation {
        EngineeringOperation::Doctor | EngineeringOperation::SkillsList => current,
        EngineeringOperation::Init
        | EngineeringOperation::Attach
        | EngineeringOperation::Sync
        | EngineeringOperation::SkillsEnsure => {
            let mut plan = project_plan.take().expect("prepared project plan");
            plan.report.dry_run = false;
            if matches!(
                request.operation,
                EngineeringOperation::Init | EngineeringOperation::Attach
            ) {
                plan.report.next_steps = crate::guidance::project_next_steps(
                    plan.report.profile,
                    plan.report.installation,
                );
            } else if matches!(request.operation, EngineeringOperation::SkillsEnsure) {
                plan.report.next_steps = crate::guidance::ensure_next_steps(&request.skills);
            }
            let mut report = encode(&project::execute(plan, cancel)?)?;
            if let Some(files) = current.get("generatedFiles") {
                report["generatedFiles"] = files.clone();
            }
            report
        }
        EngineeringOperation::ScaffoldDdd
        | EngineeringOperation::ScaffoldDdd7
        | EngineeringOperation::ScaffoldMvc
        | EngineeringOperation::ScaffoldFrontend => {
            scaffold_report(&bundle, request, &preview.context, Some(&current), cancel)?
        }
        EngineeringOperation::Recover => encode(&transaction::recover_reviewed(
            Path::new(&request.root),
            cancel,
            &|report| verify(&encode(report)?),
        )?)?,
        EngineeringOperation::Upgrade => {
            let plan = updater::prepare(
                &upgrade_request(request, false)?,
                &BuildInfo::current(),
                cancel,
            )?;
            if plan.report.archive_sha256.as_str()
                != preview
                    .report
                    .get("archiveSha256")
                    .and_then(Value::as_str)
                    .unwrap_or("")
            {
                return Err(YssError::new(
                    ErrorCode::ConcurrentChange,
                    "升级发行摘要已改变，请重新预览",
                ));
            }
            if fingerprint(request, &current, &preview.context, &bundle)? != preview.fingerprint {
                return Err(YssError::new(
                    ErrorCode::ConcurrentChange,
                    "下载升级包期间安装状态已改变，请重新预览",
                ));
            }
            let report = updater::execute(plan, cancel)?;
            let process_build = BuildInfo::current();
            let disk_build = updater::doctor(Path::new(&report.root))
                .ok()
                .and_then(|doctor| doctor.installation)
                .map(|receipt| receipt.build);
            let mut result = encode(&report)?;
            result["diskVersion"] = json!(report.target_version);
            result["processBuild"] = json!(process_build);
            result["diskBuild"] = json!(disk_build);
            result["restartRequired"] = json!(disk_build.as_ref() != Some(&process_build));
            result
        }
    };
    Ok(result)
}

fn needs_recovery(result: &Value) -> bool {
    result
        .pointer("/transaction/cleanup")
        .or_else(|| result.get("cleanup"))
        .and_then(Value::as_str)
        == Some("pending")
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum WorkerRequest {
    Catalog,
    Inspect {
        root: String,
    },
    ReadBundleSkill {
        profile: Profile,
        skill: String,
        reference: Option<String>,
    },
    Preview {
        data_dir: PathBuf,
        request: Box<EngineeringRequest>,
    },
    Execute {
        data_dir: PathBuf,
        preview: Box<EngineeringPreview>,
        #[serde(default)]
        require_bound_recovery: bool,
    },
}

// stderr is a bounded, path-free side channel. stdout remains one result envelope.
fn worker_progress(phase: crate::progress::Phase, done: usize, total: usize) {
    use crate::progress::Phase;
    use std::io::Write;
    let name = match phase {
        Phase::Prepare => "prepare",
        Phase::Write => "write",
        Phase::Verify => "verify",
        Phase::Cleanup => "cleanup",
        Phase::Rollback => "rollback",
    };
    let _ = writeln!(
        std::io::stderr().lock(),
        "yss-progress/1 {name} {done} {total}"
    );
}

/// Run a single operation for the Node workbench. The caller owns the job database.
pub fn worker(bundle_bytes: &[u8], bytes: &[u8], cancel: &Cancellation) -> Result<Value> {
    cancel.check()?;
    let input: WorkerRequest = codec::decode_json(bytes, codec::Limits::manifest())?;
    match input {
        WorkerRequest::Catalog => catalog(bundle_bytes),
        WorkerRequest::Inspect { root } => inspect(bundle_bytes, &root),
        WorkerRequest::ReadBundleSkill {
            profile,
            skill,
            reference,
        } => read_bundle_skill(bundle_bytes, profile, &skill, reference.as_deref()),
        WorkerRequest::Preview { data_dir, request } => encode(&build_preview(
            &fs::absolute(&data_dir)?,
            bundle_bytes,
            *request,
            cancel,
        )?),
        WorkerRequest::Execute {
            data_dir,
            preview,
            require_bound_recovery,
        } => {
            // Older workers reject this mandatory field before entering execute.
            if matches!(preview.request.operation, EngineeringOperation::Recover)
                != require_bound_recovery
            {
                return Err(invalid(
                    "恢复请求与当前工作台不兼容，请更新工作台并重新预览",
                ));
            }
            let observe = matches!(
                preview.request.operation,
                EngineeringOperation::Init
                    | EngineeringOperation::Attach
                    | EngineeringOperation::Sync
                    | EngineeringOperation::SkillsEnsure
                    | EngineeringOperation::ScaffoldDdd
                    | EngineeringOperation::ScaffoldDdd7
                    | EngineeringOperation::ScaffoldMvc
                    | EngineeringOperation::ScaffoldFrontend
            );
            let execute = || run_preview(&fs::absolute(&data_dir)?, bundle_bytes, *preview, cancel);
            let report = if observe {
                crate::progress::observe(worker_progress, execute)?
            } else {
                execute()?
            };
            Ok(json!({"recoveryRequired": needs_recovery(&report), "report": report}))
        }
    }
}

fn text(root: &Root, path: &str) -> Result<String> {
    let checked = root.read_checked(&RelPath::new(path)?, 2 * 1024 * 1024)?;
    String::from_utf8(checked.bytes).map_err(|_| invalid("资料必须为 UTF-8"))
}
fn read_tracker(root: &str) -> Result<Value> {
    let root = Root::open(Path::new(root))?;
    let path = project::ISSUE_TRACKER_PATH;
    if root.inspect(&RelPath::new(path)?)? == fs::FileSnapshot::Missing {
        return Ok(Value::Null);
    }
    let source = match text(&root, path) {
        Ok(source) => source,
        Err(error) if error.context.get("kind").is_some_and(|k| k == "NotFound") => {
            return Ok(Value::Null);
        }
        Err(error) => return Err(error),
    };
    let mut fields = BTreeMap::new();
    for line in source.lines() {
        let line = line.trim().trim_start_matches('-').trim();
        if let Some((key, value)) = line.split_once(':').or_else(|| line.split_once('：')) {
            let key = key.trim().trim_matches('`').to_ascii_lowercase();
            if [
                "platform",
                "provider",
                "host",
                "url",
                "project",
                "projectid",
                "projectpath",
                "repository",
                "root",
                "平台",
                "实例",
                "项目",
                "项目路径",
            ]
            .contains(&key.as_str())
            {
                let value = value.trim().trim_matches(['`', '\"', '\'']);
                let safe_url = if value.contains("://") {
                    reqwest::Url::parse(value).is_ok_and(|url| {
                        url.username().is_empty()
                            && url.password().is_none()
                            && url.query().is_none()
                    })
                } else {
                    true
                };
                if value.len() < 2048 && safe_url && !value.chars().any(char::is_control) {
                    fields.insert(key, value.to_owned());
                }
            }
        }
    }
    // 旧模板的 GitHub 空仓库和可选 root 只是占位。
    if fields.get("platform").map(String::as_str) == Some("github")
        && fields.get("repository").map(String::as_str) == Some("")
        && fields
            .keys()
            .all(|key| matches!(key.as_str(), "platform" | "repository" | "root"))
    {
        fields.clear();
    }
    Ok(json!({"sourcePath":path,"fields":fields,"sourceDigest":Sha256::of(source.as_bytes())}))
}
