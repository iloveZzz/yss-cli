mod context;
mod ddd;
pub mod frontend;
mod mvc;
use crate::{
    bundle::Bundle,
    cancel::Cancellation,
    codec,
    error::{ErrorCode, Result, YssError},
    fs::{self, FileSnapshot, Root},
    model::{FileDescriptor, Profile, RelPath, RenderedTree, Sha256, SourceProvenance},
};
pub use context::{Coordinates, GenerationContext};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};
const ASSETS: &str = ".agents/skills/yss-ddd-scaffold-generator/assets";

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Architecture {
    Ddd,
    Ddd7,
    Mvc,
}
#[derive(Debug, Clone)]
pub struct ScaffoldInputOptions {
    pub project_name: String,
    pub base_package: String,
    pub platform_profile: Option<String>,
    pub spring_boot_version: Option<String>,
    pub java_version: Option<u32>,
    pub group_id: String,
    pub project_version: String,
    pub parent_group_id: Option<String>,
    pub parent_artifact_id: Option<String>,
    pub parent_version: Option<String>,
    pub yss_components_version: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScaffoldInputs {
    pub project_name: String,
    pub base_package: String,
    pub platform_profile: String,
    pub spring_boot_version: String,
    pub java_version: u32,
    pub group_id: String,
    pub project_version: String,
    pub parent_group_id: String,
    pub parent_artifact_id: String,
    pub parent_version: String,
    pub yss_components_version: String,
}
pub struct ScaffoldRequest {
    pub product_name: Option<String>,
    pub home_id: Option<String>,
    pub sibling_home: bool,
    pub architecture: Architecture,
    pub input: ScaffoldInputs,
    pub output_dir: PathBuf,
    pub destination: Destination,
    pub dry_run: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldReport {
    pub root: String,
    pub input: ScaffoldInputs,
    pub status: &'static str,
    pub dry_run: bool,
    pub files: usize,
    #[serde(flatten)]
    pub publication: Publication,
    pub modules: Vec<String>,
    pub source: SourceProvenance,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    pub next_steps: Vec<crate::guidance::NextStep>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogReport {
    pub architectures: [&'static str; 3],
    pub product_home: bool,
    pub into_empty: bool,
    pub frontend: frontend::FrontendCatalog,
    pub source: SourceProvenance,
    pub platforms: Vec<PlatformChoice>,
    pub default_recipe_id: Option<String>,
    pub required_flags: Vec<&'static str>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformChoice {
    pub id: String,
    pub spring_boot_version: String,
    pub java_version: u32,
    pub recipes: Vec<RecipeChoice>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeChoice {
    pub id: String,
    pub parent: Coordinates,
    pub bom: Coordinates,
    pub evidence_status: String,
    pub blockers: Vec<String>,
    pub verification_scope: BTreeMap<String, serde_json::Value>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    format: String,
    format_version: u32,
    architecture: Architecture,
    input: ScaffoldInputs,
    context: GenerationContext,
    source: SourceProvenance,
    bundle_digest: Sha256,
    platform: context::Platform,
    modules: Vec<String>,
    files: BTreeMap<RelPath, FileDescriptor>,
    directories: BTreeSet<RelPath>,
}
pub fn catalog(bundle: &Bundle) -> Result<CatalogReport> {
    let input = context::catalog(bundle)?;
    let platforms = input
        .profiles
        .into_iter()
        .map(|profile| {
            let recipes = input
                .compatibility
                .iter()
                .filter(|r| {
                    r.profile_id == profile.id
                        && r.spring_boot_version == profile.spring_boot_version
                })
                .map(|r| RecipeChoice {
                    id: r.id.clone(),
                    parent: r.parent.clone(),
                    bom: r.bom.clone(),
                    evidence_status: r.status.clone(),
                    blockers: r.blockers.clone(),
                    verification_scope: r.verification_scope.clone(),
                })
                .collect();
            PlatformChoice {
                id: profile.id,
                spring_boot_version: profile.spring_boot_version,
                java_version: profile.java_version,
                recipes,
            }
        })
        .collect();
    Ok(CatalogReport {
        architectures: ["ddd7", "ddd", "mvc"],
        product_home: true,
        into_empty: true,
        frontend: frontend::catalog(bundle)?,
        source: bundle.manifest.source.clone(),
        platforms,
        default_recipe_id: input.default_recipe_id,
        required_flags: vec![
            "project-name",
            "base-package",
            "output-dir",
            "group-id",
            "project-version",
        ],
    })
}
pub fn resolve_inputs(bundle: &Bundle, requested: &ScaffoldInputOptions) -> Result<ScaffoldInputs> {
    context::resolve(&context::catalog(bundle)?, requested)
}
pub(super) fn upstream(product: Option<&str>, home: Option<&str>, sibling: bool) -> Result<String> {
    match (product, home) {
        (None, None) => Ok("上游产品 Home 尚未绑定。".into()),
        (Some(name), Some(id))
            if !name.trim().is_empty()
                && name.chars().count() <= 96
                && !id.is_empty()
                && (id.chars().count() <= 100 || id.len() <= 128)
                && name
                    .chars()
                    .all(|c| c.is_alphanumeric() || " _.-".contains(c))
                && id.chars().all(|c| c.is_alphanumeric() || "_.-".contains(c)) =>
        {
            if sibling {
                if !id.ends_with("-spec")
                    || !id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                {
                    return Err(YssError::new(ErrorCode::InvalidInput, "上游工程名无效"));
                }
                return Ok(format!(
                    "产品「{name}」的上游 Home 为 `{id}`。[仓库地图](../{id}/REPOSITORIES.md) · [产品范围](../{id}/wiki/scope.md) · [业务规格](../{id}/docs/spec/)"
                ));
            }
            Ok(format!(
                "产品「{name}」的上游 Home 标识为 `{id}`。按工作台或本机绑定定位 Home，查阅仓库地图 `REPOSITORIES.md`、范围 `wiki/scope.md` 和规格 `docs/spec/`。"
            ))
        }
        _ => Err(YssError::new(
            ErrorCode::InvalidInput,
            "产品名称与 Home 标识须成对提供，不含路径或控制符",
        )),
    }
}
fn modules(architecture: Architecture) -> Vec<String> {
    let names = match architecture {
        Architecture::Ddd => ddd::MODULES,
        Architecture::Ddd7 => ddd::WITH_ACL,
        Architecture::Mvc => &["server", "service", "repository"],
    };
    names.iter().map(|&name| name.to_owned()).collect()
}
pub fn render(
    bundle: &Bundle,
    request: &ScaffoldRequest,
    context: &GenerationContext,
) -> Result<RenderedTree> {
    context.validate()?;
    let platform = context::validate(bundle, &request.input)?;
    let vars = context::variables(&request.input, &platform, context);
    let mut tree = RenderedTree::default();
    match request.architecture {
        Architecture::Ddd | Architecture::Ddd7 => ddd::render(bundle, request, &vars, &mut tree)?,
        Architecture::Mvc => mvc::render(bundle, &request.input, &vars, &mut tree)?,
    }
    copy_wrapper(bundle, &mut tree)?;
    if !tree.files.contains_key(&RelPath::new("README.md")?) {
        let name = &request.input.project_name;
        let (style, entry, scope) = match request.architecture {
            Architecture::Ddd7 => (
                "七模块 DDD",
                "bootstrap",
                "Web 位于 Adapter 下。Application 可引用独立的 ACL 空模块，业务权限、角色和策略尚未实现。",
            ),
            Architecture::Ddd => ("六模块 DDD", "bootstrap", "Web 位于 Adapter 下。"),
            Architecture::Mvc => (
                "分层 MVC",
                "server",
                "Server 负责启动，Service 承载服务，Repository 负责持久化。",
            ),
        };
        let home = upstream(
            request.product_name.as_deref(),
            request.home_id.as_deref(),
            request.sibling_home,
        )?;
        let modules = modules(request.architecture).join("、");
        put(
            &mut tree,
            "README.md",
            format!(
                "# {name}\n\n{home}\n\n后端 · {style} · {modules}。{scope}生成来源与初始配方见 `.yss/scaffold.json`，当前结构以根 pom.xml 为准。\n\n## 构建与本机自检\n\n使用 Java {}、Spring Boot {} 和项目 Maven Wrapper。准备配方所需 Maven 仓与本机依赖后执行 `./mvnw clean package`。生成不会自动构建或启动。\n\n仅用于本机空工程自检，启用 Maven 与 Spring 的 scaffold-local 配置加载内存数据库，无需业务库或业务账号。\n\n```sh\n./mvnw -o -Pscaffold-local -DskipTests clean package\njava -jar {name}-{entry}/target/{name}-{entry}-{}.jar --spring.profiles.active=scaffold-local --server.address=127.0.0.1 --server.port=18080\n```\n\n另开终端执行 `curl -fsS http://127.0.0.1:18080/actuator/health`，确认 UP 后在原终端按 Ctrl+C 停止。",
                platform.java_version, platform.spring_boot_version, request.input.project_version
            ),
        )?;
    }
    for (path, file) in &tree.files {
        if let Ok(text) = std::str::from_utf8(&file.bytes) {
            if text.contains("{{") || text.contains("__YSS_") {
                return Err(
                    YssError::new(ErrorCode::InvalidInput, "生成文件包含未替换占位符").at(path),
                );
            }
            for line in text.lines() {
                let trimmed = line.trim();
                if let Some(value) = trimmed.strip_prefix("password:") {
                    let value = value.trim();
                    if !matches!(value, "" | "\"\"" | "''") && !value.starts_with("${") {
                        return Err(
                            YssError::new(ErrorCode::InvalidInput, "模板包含固定凭据").at(path)
                        );
                    }
                }
                if trimmed.contains("<password>")
                    && !trimmed.contains("${env.")
                    && !trimmed.contains("<password></password>")
                {
                    return Err(
                        YssError::new(ErrorCode::InvalidInput, "模板包含固定 Maven 凭据").at(path),
                    );
                }
            }
        }
    }
    for path in tree.files.keys().chain(tree.directories.clone().iter()) {
        for parent in path.parents() {
            tree.directories.insert(RelPath::new(parent)?);
        }
    }
    let files = tree
        .files
        .iter()
        .map(|(path, file)| {
            (
                path.clone(),
                FileDescriptor::new(&file.bytes, fs::observable_mode(file.mode)),
            )
        })
        .collect();
    let receipt = Receipt {
        format: "yss.scaffold".into(),
        format_version: 1,
        architecture: request.architecture,
        input: request.input.clone(),
        context: context.clone(),
        source: bundle.manifest.source.clone(),
        bundle_digest: bundle.digest.clone(),
        platform,
        modules: modules(request.architecture),
        files,
        directories: tree.directories.clone(),
    };
    tree.insert(
        RelPath::new(".yss/scaffold.json")?,
        codec::encode_json(&receipt)?,
        0o644,
    )?;
    fs::validate_tree(&tree)?;
    Ok(tree)
}
pub fn generate(
    bundle: &Bundle,
    request: &ScaffoldRequest,
    cancel: &Cancellation,
) -> Result<ScaffoldReport> {
    generate_with_context(bundle, request, &GenerationContext::capture()?, cancel)
}
pub fn generate_with_context(
    bundle: &Bundle,
    request: &ScaffoldRequest,
    context: &GenerationContext,
    cancel: &Cancellation,
) -> Result<ScaffoldReport> {
    cancel.check()?;
    let tree = render(bundle, request, context)?;
    let warnings = context::recipe_warnings(bundle, &request.input)?;
    let output = fs::absolute(&request.output_dir)?;
    let target = output.join(&request.input.project_name);
    let files = tree.files.len();
    let publication = publish(
        &target,
        tree,
        &request.destination,
        request.dry_run,
        true,
        cancel,
    )?;
    Ok(ScaffoldReport {
        root: target.display().to_string(),
        input: request.input.clone(),
        status: if request.dry_run {
            "planned"
        } else {
            "generated"
        },
        dry_run: request.dry_run,
        files,
        publication,
        modules: modules(request.architecture),
        source: bundle.manifest.source.clone(),
        warnings,
        next_steps: if request.dry_run {
            Vec::new()
        } else {
            crate::guidance::scaffold_next_steps(Profile::Backend, &target)
        },
    })
}
fn put(tree: &mut RenderedTree, path: &str, mut text: String) -> Result<()> {
    if !text.ends_with('\n') {
        text.push('\n');
    }
    tree.insert(RelPath::new(path)?, text.into_bytes(), 0o644)
}
fn template(bundle: &Bundle, path: &str, vars: &BTreeMap<String, String>) -> Result<String> {
    let bytes = bundle.read(Profile::Spec, path)?;
    let text = std::str::from_utf8(bytes)
        .map_err(|_| YssError::new(ErrorCode::InvalidInput, "模板不是 UTF-8"))?;
    context::replace(text, vars)
}
fn copy_wrapper(bundle: &Bundle, tree: &mut RenderedTree) -> Result<()> {
    let prefix = format!("{ASSETS}/wrapper/");
    for (path, file) in &bundle.profile(Profile::Spec)?.files {
        if let Some(path) = path.as_str().strip_prefix(&prefix) {
            tree.insert(
                RelPath::new(path)?,
                bundle.bytes(file)?.to_vec(),
                if path == "mvnw" {
                    0o755
                } else {
                    file.descriptor.mode
                },
            )?;
        }
    }
    if !tree.files.contains_key(&RelPath::new("mvnw")?) {
        return Err(YssError::new(ErrorCode::InvalidInput, "缺少 Maven Wrapper"));
    }
    Ok(())
}
fn local_database(name: &str) -> String {
    format!(
        "# 仅通过 scaffold-local 显式启用，不用于生产。\nspring:\n  datasource:\n    url: jdbc:h2:mem:{};DB_CLOSE_DELAY=-1\n    username: sa\n    password: \"\"\n    driver-class-name: org.h2.Driver\n  sql:\n    init:\n      mode: never\n  cloud:\n    discovery:\n      enabled: false\n    service-registry:\n      auto-registration:\n        enabled: false\n    nacos:\n      discovery:\n        enabled: false\n      config:\n        enabled: false\n  cache:\n    type: none\n",
        name.replace('-', "_")
    )
}

pub enum Destination {
    New,
    IntoEmpty { expected: Option<Sha256> },
}
impl Destination {
    pub fn from_flag(into_empty: bool) -> Self {
        if into_empty {
            Self::IntoEmpty { expected: None }
        } else {
            Self::New
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Publication {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_fingerprint: Option<Sha256>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transaction: Option<crate::transaction::TransactionReport>,
    #[serde(skip)]
    pub generated_files: BTreeMap<RelPath, Sha256>,
}

fn publish(
    target: &std::path::Path,
    tree: RenderedTree,
    destination: &Destination,
    dry_run: bool,
    allow_missing_parent_preview: bool,
    cancel: &Cancellation,
) -> Result<Publication> {
    cancel.check()?;
    let generated_files = tree
        .files
        .iter()
        .filter(|(path, _)| path.as_str() != ".yss/scaffold.json")
        .map(|(path, file)| (path.clone(), Sha256::of(&file.bytes)))
        .collect();
    let mut publication = Publication {
        target_fingerprint: None,
        transaction: None,
        generated_files,
    };
    match destination {
        Destination::New => {
            let output = target
                .parent()
                .ok_or_else(|| YssError::new(ErrorCode::Argument, "目标缺少父目录"))?;
            if output.try_exists()? {
                let root = Root::open(output)?;
                let name = RelPath::new(
                    target
                        .file_name()
                        .and_then(|s| s.to_str())
                        .ok_or_else(|| YssError::new(ErrorCode::Argument, "工程目录名无效"))?,
                )?;
                if root.inspect(&name)? != FileSnapshot::Missing {
                    return Err(YssError::new(
                        ErrorCode::Conflict,
                        "脚手架目标已存在，核验空目录后可显式使用 --into-empty",
                    )
                    .at(target.display()));
                }
            } else if !dry_run || !allow_missing_parent_preview {
                return Err(YssError::new(ErrorCode::Argument, "请先创建输出父目录"));
            }
            if !dry_run {
                fs::publish_new_tree(target, &tree, cancel)?;
            }
        }
        Destination::IntoEmpty { expected } => {
            let baseline = fs::empty::EmptyTarget::inspect(target)?;
            let fingerprint = baseline.fingerprint()?;
            if expected.as_ref().is_some_and(|value| value != &fingerprint) {
                return Err(YssError::new(
                    ErrorCode::ConcurrentChange,
                    "空目录或 Git 状态已改变，请重新预览",
                ));
            }
            publication.target_fingerprint = Some(fingerprint);
            if !dry_run {
                publication.transaction = Some(crate::transaction::apply_scaffold(
                    target, &baseline, tree, cancel,
                )?);
            }
        }
    }
    Ok(publication)
}
