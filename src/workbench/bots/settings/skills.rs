use super::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::workbench::bots) struct Skill {
    pub id: String,
    pub name: String,
    description: String,
    source: String,
    pub fingerprint: String,
    enabled: bool,
    available: bool,
    reason: Option<String>,
    #[serde(skip)]
    pub content: String,
}

fn defaults(profile: &Profile, name: &str) -> bool {
    let names: &[&str] = match profile {
        Profile::Custom => &[],
        Profile::Spec => &[
            "yss-build-spec",
            "yss-design-ui",
            "yss-research",
            "yss-analyze-business",
        ],
        Profile::Frontend => &[
            "yss-frontend-application",
            "vue-best-practices",
            "shadcn-vue",
        ],
        Profile::Backend => &[
            "yss-domain",
            "yss-application",
            "yss-repository",
            "yss-web-controller",
        ],
    };
    names.contains(&name)
}

fn scan(
    path: &Path,
    prefix: &str,
    source: &str,
    allowed: impl Fn(&str) -> bool,
    options: &Options,
    profile: &Profile,
    cancel: &Cancellation,
) -> Result<Vec<Skill>> {
    let Ok(root) = Root::open(path) else {
        return Ok(Vec::new());
    };
    let directory = RelPath::new(".agents/skills")?;
    if !matches!(root.inspect(&directory), Ok(FileSnapshot::Directory { .. })) {
        return Ok(Vec::new());
    }
    let (entries, _) = root.source_entries(Some(&directory), &mut 256, cancel)?;
    let mut skills = Vec::new();
    for (name, metadata) in entries {
        if !metadata.is_dir() {
            continue;
        }
        let path = directory.join(&format!("{name}/SKILL.md"))?;
        let Ok(file) = root.read_checked_single_link(&path, 64 * 1024) else {
            continue;
        };
        let Ok(content) = String::from_utf8(file.bytes) else {
            continue;
        };
        let normalized = content.replace("\r\n", "\n");
        let Some(header) = normalized
            .trim_start_matches('\u{feff}')
            .strip_prefix("---\n")
            .and_then(|body| body.split_once("\n---"))
            .map(|(header, _)| header)
        else {
            continue;
        };
        let Ok(metadata) =
            crate::codec::decode_yaml(header.as_bytes(), crate::codec::Limits::yaml())
        else {
            continue;
        };
        if metadata["disable-model-invocation"] == true {
            continue;
        }
        let Some(description) = metadata["description"].as_str() else {
            continue;
        };
        let name = metadata["name"].as_str().unwrap_or(&name);
        let fingerprint = Sha256::of(content.as_bytes()).to_string();
        let id = format!("{prefix}/{}", path.as_str());
        let choice = options.skills.get(&id);
        let changed = choice.is_some_and(|choice| choice.fingerprint != fingerprint);
        let reason = if changed {
            Some("技能内容已更新，请重新核对这一版本".into())
        } else if !allowed(path.as_str()) {
            Some("技能来源不在本轮允许的工程目录中".into())
        } else {
            None
        };
        skills.push(Skill {
            id,
            name: name.into(),
            description: description.chars().take(240).collect(),
            source: source.into(),
            fingerprint,
            enabled: choice.map_or_else(|| defaults(profile, name), |choice| choice.enabled),
            available: reason.is_none(),
            reason,
            content,
        });
    }
    Ok(skills)
}

pub(super) fn catalog(
    options: &Options,
    profile: &Profile,
    project: Option<&ProjectRecord>,
    scope: &Scope,
    cancel: &Cancellation,
) -> Result<Vec<Skill>> {
    let mut list = if let Some(dirs) = directories::UserDirs::new() {
        scan(
            dirs.home_dir(),
            "personal",
            "本机技能",
            |_| true,
            options,
            profile,
            cancel,
        )?
    } else {
        Vec::new()
    };
    if let Some(project) = project.filter(|_| scope.permits_files()) {
        list.extend(scan(
            Path::new(&project.root_path),
            &project.id,
            &project.name,
            |path| {
                scope.mode == FolderMode::Default
                    || scope.directories.keys().any(|prefix| {
                        super::super::super::agent_workspace::path_in_folder(path, prefix)
                    })
            },
            options,
            profile,
            cancel,
        )?);
    }
    for (id, choice) in &options.skills {
        if !list.iter().any(|skill| &skill.id == id) {
            list.push(Skill {
                id: id.clone(),
                name: id.split('/').rev().nth(1).unwrap_or("原技能").into(),
                description: String::new(),
                source: id.split('/').next().unwrap_or_default().into(),
                fingerprint: choice.fingerprint.clone(),
                enabled: choice.enabled,
                available: false,
                reason: Some("原来源当前未发现或未关联该工程".into()),
                content: String::new(),
            });
        }
    }
    list.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));
    let configured = options
        .skills
        .keys()
        .filter_map(|id| id.split('/').rev().nth(1))
        .collect::<BTreeSet<_>>();
    let mut default_sources = BTreeSet::new();
    let mut remaining = 48 * 1024;
    for skill in &mut list {
        if !options.skills.contains_key(&skill.id)
            && skill.enabled
            && (configured.contains(skill.name.as_str())
                || !default_sources.insert(skill.name.clone()))
        {
            skill.enabled = false;
        }
        if skill.enabled && skill.available {
            if skill.content.len() <= remaining {
                remaining -= skill.content.len();
            } else {
                skill.available = false;
                skill.reason = Some("本轮技能内容达到上限".into());
            }
        }
    }
    Ok(list)
}

pub(in crate::workbench::bots) fn usable_skills(
    options: &Options,
    profile: &Profile,
    project: Option<&ProjectRecord>,
    scope: &Scope,
    cancel: &Cancellation,
) -> Result<Vec<Skill>> {
    Ok(catalog(options, profile, project, scope, cancel)?
        .into_iter()
        .filter(|skill| skill.enabled && skill.available)
        .collect())
}
