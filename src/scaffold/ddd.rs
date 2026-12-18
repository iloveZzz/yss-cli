use super::{ASSETS, ScaffoldRequest, local_database, put, template};
use crate::{
    bundle::Bundle,
    error::Result,
    model::{RelPath, RenderedTree},
};
use std::collections::BTreeMap;

pub(super) const MODULES: &[&str] = &[
    "client",
    "domain",
    "application",
    "infrastructure",
    "adapter",
    "bootstrap",
];

pub(super) const WITH_ACL: &[&str] = &[
    "client",
    "domain",
    "application",
    "infrastructure",
    "adapter",
    "bootstrap",
    "acl",
];

pub(super) fn render(
    bundle: &Bundle,
    request: &ScaffoldRequest,
    vars: &BTreeMap<String, String>,
    tree: &mut RenderedTree,
) -> Result<()> {
    let input = &request.input;
    let name = &input.project_name;
    let acl = matches!(request.architecture, super::Architecture::Ddd7);
    let mut values = vars.clone();
    values.insert(
        "acl_module".into(),
        if acl {
            format!("        <module>{name}-acl</module>\n")
        } else {
            String::new()
        },
    );
    let acl_dependency = if acl {
        format!(
            "        <dependency>\n            <groupId>{}</groupId>\n            <artifactId>{name}-acl</artifactId>\n            <version>{}</version>\n        </dependency>\n",
            input.group_id, input.project_version
        )
    } else {
        String::new()
    };
    values.insert("acl_dependency".into(), acl_dependency);
    let vars = &values;
    if acl {
        put(
            tree,
            &format!("{name}-acl/README.md"),
            format!(
                "# {name}-acl\n\n权限扩展边界。由 Application 引用，不依赖业务实现。当前仅有 Maven 骨架，无默认授权、拒绝策略或业务数据。"
            ),
        )?;
    }
    let package = input.base_package.replace('.', "/");
    for module in if acl { WITH_ACL } else { MODULES } {
        let module_dir = format!("{name}-{module}");
        tree.directories.insert(RelPath::new(format!(
            "{module_dir}/src/main/java/{package}"
        ))?);
        tree.directories
            .insert(RelPath::new(format!("{module_dir}/src/main/resources"))?);
        put(
            tree,
            &format!("{module_dir}/pom.xml"),
            template(
                bundle,
                &format!("{ASSETS}/templates/pom/{module}-pom.xml.template"),
                vars,
            )?,
        )?;
    }
    tree.directories.insert(RelPath::new(format!(
        "{name}-adapter/{name}-web/src/main/java/{package}/rest"
    ))?);
    tree.directories.insert(RelPath::new("db")?);
    for (source, target) in [
        ("parent", "pom.xml".into()),
        ("web", format!("{name}-adapter/{name}-web/pom.xml")),
    ] {
        put(
            tree,
            &target,
            template(
                bundle,
                &format!("{ASSETS}/templates/pom/{source}-pom.xml.template"),
                vars,
            )?,
        )?;
    }
    let main = format!(
        "{name}-bootstrap/src/main/java/{package}/{}.java",
        super::context::application_class(name)
    );
    put(
        tree,
        &main,
        template(
            bundle,
            &format!("{ASSETS}/templates/java/bootstrap-application.java.template"),
            vars,
        )?,
    )?;
    for name in ["application.yml", "logback-spring.xml"] {
        put(
            tree,
            &format!("{}-bootstrap/src/main/resources/{name}", input.project_name),
            template(
                bundle,
                &format!("{ASSETS}/templates/config/{name}.template"),
                vars,
            )?,
        )?;
    }
    put(
        tree,
        &format!("{name}-bootstrap/src/main/resources/application-scaffold-local.yml"),
        local_database(name),
    )
}
