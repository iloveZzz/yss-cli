use super::not_ready;
use crate::{error::Result, fs::Root, model::RelPath, workbench::agent_protocol::PiModel};
use reqwest::Url;
use std::{collections::BTreeMap, fs, io::ErrorKind, os::unix::fs::MetadataExt, path::Path};
use toml::{Table, Value};

const CONFIG_LIMIT: u64 = 1024 * 1024;
const MODEL_FIELDS: &[&str] = &[
    "model",
    "name",
    "description",
    "base_url",
    "api_key",
    "env_key",
    "api_backend",
    "context_window",
    "reasoning_efforts",
    "temperature",
    "top_p",
    "max_completion_tokens",
    "extra_headers",
];
const CATALOG_FIELDS: &[&str] = &[
    "default",
    "default_reasoning_effort",
    "allowed_models",
    "hidden_models",
    "disabled_models",
];

// The text may contain provider credentials. Keep it out of Debug, errors and API responses.
#[derive(Default, PartialEq, Eq)]
pub(super) struct ModelConfig {
    pub(super) text: String,
    models: BTreeMap<String, Option<u16>>,
    pub(super) default_model: Option<String>,
}

fn config_error() -> crate::error::YssError {
    not_ready("configuration", "无法读取 Grok Build 的本机模型配置")
}

fn fields(source: &Table, allowed: &[&str]) -> Table {
    allowed
        .iter()
        .filter_map(|&key| source.get(key).map(|value| (key.into(), value.clone())))
        .collect()
}

// Return the Seatbelt exception required by this endpoint, if any.
fn endpoint(base: &str) -> Option<Option<u16>> {
    let url = Url::parse(base).ok()?;
    if !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() {
        return None;
    }
    if matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        && matches!(url.scheme(), "http" | "https")
    {
        return url.port_or_known_default().map(Some);
    }
    (url.scheme() == "https" && url.port_or_known_default() == Some(443)).then_some(None)
}

impl ModelConfig {
    pub(super) fn read(profile: &Path) -> Result<Self> {
        let path = RelPath::new("config.toml")?;
        match fs::symlink_metadata(profile.join(path.as_str())) {
            Ok(meta)
                if meta.is_file()
                    && meta.uid() == unsafe { libc::geteuid() }
                    && meta.mode() & 0o022 == 0
                    && meta.nlink() == 1 => {}
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            _ => return Err(config_error()),
        }
        let bytes = Root::open(profile)?
            .read_checked_single_link(&path, CONFIG_LIMIT)
            .map_err(|_| config_error())?
            .bytes;
        let source: Table = std::str::from_utf8(&bytes)
            .map_err(|_| config_error())?
            .parse()
            .map_err(|_| config_error())?;
        let mut config = Self::default();
        let mut projected = Table::new();
        if let Some(settings) = source.get("models").and_then(Value::as_table) {
            let settings = fields(settings, CATALOG_FIELDS);
            config.default_model = settings
                .get("default")
                .and_then(Value::as_str)
                .map(str::to_owned);
            if !settings.is_empty() {
                projected.insert("models".into(), Value::Table(settings));
            }
        }
        let mut entries = Table::new();
        for (id, entry) in source
            .get("model")
            .and_then(Value::as_table)
            .into_iter()
            .flatten()
        {
            let Some(entry) = entry
                .as_table()
                .filter(|_| PiModel::new("xai", id).is_some())
            else {
                continue;
            };
            let port = match entry.get("base_url") {
                Some(value) => {
                    let Some(port) = value.as_str().and_then(endpoint) else {
                        continue;
                    };
                    port
                }
                None => None,
            };
            let mut entry = fields(entry, MODEL_FIELDS);
            // Resolve only the model credential without forwarding arbitrary variables to Grok.
            if let Some(Value::String(key)) = entry.remove("env_key")
                && !key.is_empty()
                && key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                && let Ok(value) = std::env::var(&key)
            {
                entry.entry("api_key").or_insert(Value::String(value));
            }
            config.models.insert(id.clone(), port);
            entries.insert(id.clone(), Value::Table(entry));
        }
        if !entries.is_empty() {
            projected.insert("model".into(), Value::Table(entries));
        }
        config.text = toml::to_string(&projected).map_err(|_| config_error())?;
        Ok(config)
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.models.contains_key(id)
    }

    pub(super) fn port(&self, id: &str) -> Option<u16> {
        self.models.get(id).copied().flatten()
    }
}
