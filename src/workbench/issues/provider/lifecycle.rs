//! Work item operations use the same pinned instance, project, and CLI as the Issues reader.
use super::{
    Endpoint, Platform, Repository, State, Value, clean_text, get, lookup, malformed, next_page,
    number, read_error, valid_number, verified_repository, with_query,
};
use crate::{
    cancel::Cancellation,
    error::Result,
    model::Sha256,
    workbench::merge_requests::providers::{classify, write},
};
use serde::{Deserialize, Serialize};
use serde_json::json;

const NOTE_PAGE_SIZE: usize = 25;
const NOTE_PAGE_LIMIT: u32 = 80;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct IssueKey {
    pub platform: Platform,
    pub origin: String,
    pub repository_id: u64,
    pub issue_id: u64,
    pub number: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct IssueState {
    pub open: bool,
    pub close_reason: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issue {
    pub key: IssueKey,
    pub url: String,
    pub title: String,
    pub state: IssueState,
    pub labels: Vec<String>,
    pub material_version: String,
    pub version: String,
}

#[derive(Clone)]
pub(crate) struct Actor {
    pub id: u64,
    pub name: String,
}

pub(crate) struct Note {
    pub id: u64,
    pub body: String,
    pub author: Actor,
    pub created_at: String,
    pub edited: bool,
}

pub(crate) struct Connection<'a> {
    repo: &'a Repository,
    endpoint: Endpoint,
    pub actor: Actor,
    pub project_id: u64,
    pub writable: bool,
}

fn actor(platform: Platform, value: &Value) -> Result<Actor> {
    let key = match platform {
        Platform::Github => "login",
        Platform::Gitlab => "username",
    };
    let name = value[key]
        .as_str()
        .filter(|name| {
            !name.is_empty()
                && name.len() <= 128
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.[]".contains(&byte))
        })
        .ok_or_else(malformed)?;
    Ok(Actor {
        id: number(value, "id").ok_or_else(malformed)?,
        name: name.into(),
    })
}

fn gitlab_edit(level: Option<u64>) -> bool {
    level.is_some_and(|level| level >= 30)
}

fn label_segment(label: &str) -> Result<String> {
    let mut encoded = reqwest::Url::parse("https://invalid.example/").map_err(|_| malformed())?;
    encoded
        .path_segments_mut()
        .map_err(|_| malformed())?
        .push(label);
    Ok(encoded.path().to_owned())
}

impl<'a> Connection<'a> {
    pub(crate) fn repository(&self) -> &Repository {
        self.repo
    }

    pub fn open(repo: &'a Repository, cancel: &Cancellation) -> Result<Self> {
        let endpoint = Endpoint::new(repo)?;
        let user = actor(repo.platform, &get(repo, "user", cancel)?.body)?;
        let project = verified_repository(repo, &endpoint, cancel)?;
        let project_id = number(&project, "id").ok_or_else(malformed)?;
        let permissions = &project["permissions"];
        let writable = match repo.platform {
            Platform::Github => ["triage", "push", "maintain", "admin"]
                .iter()
                .any(|key| permissions[*key].as_bool() == Some(true)),
            Platform::Gitlab => ["project_access", "group_access"]
                .iter()
                .any(|key| gitlab_edit(number(&permissions[*key], "access_level"))),
        };
        let connection = Self {
            repo,
            endpoint,
            actor: user,
            project_id,
            writable,
        };
        connection.check_actor(cancel)?;
        Ok(connection)
    }

    pub fn check_actor(&self, cancel: &Cancellation) -> Result<()> {
        let user = actor(self.repo.platform, &get(self.repo, "user", cancel)?.body)?;
        if user.id != self.actor.id {
            return Err(read_error("authentication", "执行期间平台登录身份发生变化"));
        }
        Ok(())
    }

    pub fn can_manage(&self, author: &Actor, cancel: &Cancellation) -> Result<bool> {
        if author.id == self.actor.id && self.writable {
            return Ok(true);
        }
        let repository = &self.endpoint.repository;
        let name = author.name.replace('[', "%5B").replace(']', "%5D");
        let path = match self.repo.platform {
            Platform::Github => format!("{repository}/collaborators/{name}/permission"),
            Platform::Gitlab => format!("{repository}/members/all/{}", author.id),
        };
        let response = get(self.repo, &path, cancel);
        let value = match response {
            Ok(response) => response.body,
            Err(error)
                if self.writable
                    && classify(&error).code == "permission"
                    && error.context.get("httpStatus").is_some_and(|s| s == "404") =>
            {
                // A writer can distinguish a missing member from an unreadable project.
                return Ok(false);
            }
            Err(error) => return Err(error),
        };
        Ok(match self.repo.platform {
            Platform::Github => {
                number(&value["user"], "id") == Some(author.id)
                    && (matches!(
                        value["permission"].as_str(),
                        Some("write" | "admin" | "maintain" | "triage")
                    ) || matches!(value["role_name"].as_str(), Some("maintain" | "triage")))
            }
            Platform::Gitlab => {
                number(&value, "id") == Some(author.id)
                    && gitlab_edit(number(&value, "access_level"))
            }
        })
    }

    pub fn issue(&self, requested: u64, cancel: &Cancellation) -> Result<Issue> {
        if !valid_number(requested) {
            return Err(malformed());
        }
        let (value, summary) = lookup(self.repo, requested, cancel)?
            .ok_or_else(|| read_error("permission", "无法定位所选工单或工作项"))?;
        let key = self.issue_key(requested, &value)?;
        let state = IssueState {
            open: summary.status == State::Open,
            close_reason: (summary.status == State::Closed)
                .then(|| value["state_reason"].as_str().and_then(clean_text))
                .flatten(),
        };
        let material_version = Sha256::of(
            json!([
                key.issue_id,
                &value["title"],
                &value["body"],
                &value["description"],
                &value["confidential"]
            ])
            .to_string()
            .as_bytes(),
        );
        let mut labels = summary.labels;
        labels.sort();
        let version = Sha256::of(
            json!([material_version.as_str(), state, labels])
                .to_string()
                .as_bytes(),
        );
        Ok(Issue {
            key,
            url: summary.url,
            title: summary.title.unwrap_or_default(),
            state,
            labels,
            material_version: material_version.as_str().into(),
            version: version.as_str().into(),
        })
    }

    fn issue_key(&self, requested: u64, value: &Value) -> Result<IssueKey> {
        if self.repo.platform == Platform::Gitlab
            && number(value, "project_id") != Some(self.project_id)
        {
            return Err(malformed());
        }
        Ok(IssueKey {
            platform: self.repo.platform,
            origin: self.repo.origin.clone(),
            repository_id: self.project_id,
            issue_id: number(value, "id").ok_or_else(malformed)?,
            number: requested,
        })
    }

    fn notes_path(&self, number: u64) -> String {
        let suffix = match self.repo.platform {
            Platform::Github => "comments",
            Platform::Gitlab => "notes",
        };
        format!("{}/{number}/{suffix}", self.endpoint.issues)
    }

    pub fn notes(&self, issue: &Issue, prefix: &str, cancel: &Cancellation) -> Result<Vec<Note>> {
        let path = self.notes_path(issue.key.number);
        let mut notes = Vec::new();
        let mut page = 1;
        loop {
            let page_number = page.to_string();
            let mut query = vec![("per_page", "25"), ("page", page_number.as_str())];
            if self.repo.platform == Platform::Gitlab {
                query.extend([("sort", "asc"), ("order_by", "created_at")]);
            }
            let response = with_query(self.repo, &path, &query, cancel)?;
            let values = response.body.as_array().ok_or_else(malformed)?;
            for value in values {
                let Some(body) = value["body"]
                    .as_str()
                    .filter(|body| body.starts_with(prefix))
                else {
                    continue;
                };
                if value["system"].as_bool() == Some(true) {
                    continue;
                }
                let user = match self.repo.platform {
                    Platform::Github => &value["user"],
                    Platform::Gitlab => &value["author"],
                };
                let created_at = value["created_at"].as_str().ok_or_else(malformed)?;
                let updated_at = value["updated_at"].as_str().ok_or_else(malformed)?;
                notes.push(Note {
                    id: number(value, "id").ok_or_else(malformed)?,
                    author: actor(self.repo.platform, user)?,
                    created_at: created_at.into(),
                    edited: created_at != updated_at,
                    body: body.into(),
                });
            }
            let Some(next) = next_page(&response.headers, page, values.len(), NOTE_PAGE_SIZE)?
            else {
                break;
            };
            if next > NOTE_PAGE_LIMIT {
                return Err(read_error(
                    "limit",
                    "工单活动超过可核对范围，请在原站检查历史",
                ));
            }
            page = next;
        }
        notes.sort_unstable_by_key(|note| note.id);
        if notes.windows(2).any(|pair| pair[0].id == pair[1].id) {
            return Err(read_error(
                "unavailable",
                "读取过程中工单活动发生变化，请重新核对",
            ));
        }
        Ok(notes)
    }

    pub fn append(&self, issue: &Issue, body: &str, cancel: &Cancellation) -> Result<u64> {
        self.require_write(cancel)?;
        let path = self.notes_path(issue.key.number);
        let response = write(self.repo, &path, "POST", &json!({ "body": body }), cancel)?;
        number(&response.body, "id").ok_or_else(malformed)
    }

    pub fn set_state(
        &self,
        issue: &Issue,
        desired: &IssueState,
        cancel: &Cancellation,
    ) -> Result<()> {
        self.require_write(cancel)?;
        let (method, body) = match self.repo.platform {
            Platform::Github if desired.open => ("PATCH", json!({ "state": "open" })),
            Platform::Github => (
                "PATCH",
                json!({ "state": "closed", "state_reason": desired.close_reason }),
            ),
            Platform::Gitlab => (
                "PUT",
                json!({ "state_event": if desired.open { "reopen" } else { "close" } }),
            ),
        };
        let path = format!("{}/{}", self.endpoint.issues, issue.key.number);
        write(self.repo, &path, method, &body, cancel)?;
        Ok(())
    }

    pub fn set_labels(
        &self,
        issue: &Issue,
        before: &[String],
        after: &[String],
        cancel: &Cancellation,
    ) -> Result<()> {
        self.require_write(cancel)?;
        let removing: Vec<_> = before
            .iter()
            .filter(|label| !after.contains(label))
            .cloned()
            .collect();
        let adding: Vec<_> = after
            .iter()
            .filter(|label| !before.contains(label))
            .cloned()
            .collect();
        for label in &adding {
            let tag = get(
                self.repo,
                &format!(
                    "{}/labels{}",
                    self.endpoint.repository,
                    label_segment(label)?
                ),
                cancel,
            )?
            .body;
            if !tag["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(label))
            {
                return Err(read_error("unavailable", "平台缺少本轮配置的阶段标签"));
            }
        }
        let path = format!("{}/{}", self.endpoint.issues, issue.key.number);
        match self.repo.platform {
            Platform::Github => {
                if !adding.is_empty() {
                    write(
                        self.repo,
                        &format!("{path}/labels"),
                        "POST",
                        &json!({"labels": adding}),
                        cancel,
                    )?;
                }
                for label in removing {
                    write(
                        self.repo,
                        &format!("{path}/labels{}", label_segment(&label)?),
                        "DELETE",
                        &Value::Null,
                        cancel,
                    )?;
                }
            }
            Platform::Gitlab => {
                let mut body = json!({});
                if !adding.is_empty() {
                    body["add_labels"] = json!(adding.join(","));
                }
                if !removing.is_empty() {
                    body["remove_labels"] = json!(removing.join(","));
                }
                write(self.repo, &path, "PUT", &body, cancel)?;
            }
        }
        Ok(())
    }

    pub fn issue_index(
        &self,
        label: Option<&str>,
        matches: impl Fn(&str) -> bool,
        cancel: &Cancellation,
    ) -> Result<Vec<IssueKey>> {
        let mut page = 1;
        let mut found = Vec::new();
        loop {
            let page_number = page.to_string();
            let state = if label.is_some() || self.repo.platform == Platform::Gitlab {
                "all"
            } else {
                "open"
            };
            let mut query = vec![
                ("per_page", "100"),
                ("page", page_number.as_str()),
                ("state", state),
            ];
            if self.repo.platform == Platform::Gitlab {
                query.push(("scope", "all"));
            }
            if let Some(label) = label {
                query.push(("labels", label));
            }
            let response = with_query(self.repo, &self.endpoint.issues, &query, cancel)?;
            let values = response.body.as_array().ok_or_else(malformed)?;
            for item in values {
                if super::is_pull_request(self.repo, item)
                    || super::is_other_work_item(self.repo, item)
                {
                    continue;
                }
                if let Some(label) = label {
                    let tags = item["labels"].as_array().ok_or_else(malformed)?;
                    if !tags
                        .iter()
                        .any(|tag| tag.as_str().or_else(|| tag["name"].as_str()) == Some(label))
                    {
                        continue;
                    }
                } else {
                    let open = matches!(item["state"].as_str(), Some("opened" | "open"));
                    let body = item[match self.repo.platform {
                        Platform::Github => "body",
                        Platform::Gitlab => "description",
                    }]
                    .as_str()
                    .unwrap_or_default();
                    if !open || !matches(body) {
                        continue;
                    }
                }
                let number = super::item_number(self.repo, item)?;
                let key = self.issue_key(number, item)?;
                if found.contains(&key) {
                    return Err(read_error(
                        "unavailable",
                        "工单集合在读取期间发生变化，请重新核对",
                    ));
                }
                found.push(key);
            }
            let Some(next) = next_page(&response.headers, page, values.len(), 100)? else {
                break;
            };
            if next > 40 {
                return Err(read_error(
                    "limit",
                    "候选工单尚未完整读取，请指定实际匹配工单",
                ));
            }
            page = next;
        }
        Ok(found)
    }

    pub fn claim_owner(&self, label: &str, cancel: &Cancellation) -> Result<Option<String>> {
        let path = format!(
            "{}/labels{}",
            self.endpoint.repository,
            label_segment(label)?
        );
        match get(self.repo, &path, cancel) {
            Ok(response) => {
                if response.body["name"].as_str() != Some(label) {
                    return Err(read_error("unavailable", "读取到不同的生命周期标记"));
                }
                response.body["description"]
                    .as_str()
                    .map(str::to_owned)
                    .map(Some)
                    .ok_or_else(malformed)
            }
            Err(error) if error.context.get("httpStatus").is_some_and(|s| s == "404") => Ok(None),
            Err(error) => Err(error),
        }
    }

    pub fn reserve_spec(&self, label: &str, owner: &str, cancel: &Cancellation) -> Result<bool> {
        self.require_write(cancel)?;
        let path = format!("{}/labels", self.endpoint.repository);
        let color = match self.repo.platform {
            Platform::Github => "64748b",
            Platform::Gitlab => "#64748b",
        };
        let written = write(
            self.repo,
            &path,
            "POST",
            &json!({
                "name": label, "color": color, "description": owner,
            }),
            cancel,
        );
        match written {
            Ok(response)
                if response.body["name"].as_str() == Some(label)
                    && response.body["description"].as_str() == Some(owner) =>
            {
                Ok(true)
            }
            Ok(_) => Err(read_error("unavailable", "生命周期启动标记尚待核对")),
            Err(error)
                if error
                    .context
                    .get("httpResponseStatus")
                    .is_some_and(|status| matches!(status.as_str(), "409" | "422")) =>
            {
                match self.claim_owner(label, cancel)? {
                    Some(observed) => Ok(observed == owner),
                    None => Err(error),
                }
            }
            Err(error) => Err(error),
        }
    }

    pub fn create_issue(&self, title: &str, body: &str, cancel: &Cancellation) -> Result<IssueKey> {
        self.create_issue_with_label(title, body, None, cancel)
    }

    pub fn create_issue_with_label(
        &self,
        title: &str,
        body: &str,
        label: Option<&str>,
        cancel: &Cancellation,
    ) -> Result<IssueKey> {
        self.require_write(cancel)?;
        let field = match self.repo.platform {
            Platform::Github => "body",
            Platform::Gitlab => "description",
        };
        let mut payload = json!({ "title": title, (field): body });
        if let Some(label) = label {
            payload["labels"] = match self.repo.platform {
                Platform::Github => json!([label]),
                Platform::Gitlab => json!(label),
            };
        }
        let response =
            write(self.repo, &self.endpoint.issues, "POST", &payload, cancel).map_err(|error| {
                match error.context.get("httpResponseStatus").map(String::as_str) {
                    Some(
                        "400" | "401" | "403" | "404" | "405" | "410" | "413" | "415" | "422"
                        | "429",
                    ) => error.context("issueCreateRejected", true),
                    _ => error,
                }
            })?;
        let number = super::item_number(self.repo, &response.body)?;
        self.issue_key(number, &response.body)
    }

    pub fn find_created(&self, marker: &str, cancel: &Cancellation) -> Result<Option<IssueKey>> {
        let values = match self.repo.platform {
            Platform::Github => {
                let query = format!("repo:{} in:body \"{}\"", self.repo.slug, marker);
                let response = with_query(
                    self.repo,
                    "search/issues",
                    &[("q", &query), ("per_page", "25")],
                    cancel,
                )?;
                if response.body["incomplete_results"].as_bool() != Some(false)
                    || number(&response.body, "total_count").is_some_and(|count| count > 25)
                {
                    return Err(read_error("unavailable", "平台工单搜索结果尚待核对"));
                }
                response.body["items"]
                    .as_array()
                    .cloned()
                    .ok_or_else(malformed)?
            }
            Platform::Gitlab => {
                let response = with_query(
                    self.repo,
                    &self.endpoint.issues,
                    &[
                        ("search", marker),
                        ("in", "description"),
                        ("per_page", "25"),
                    ],
                    cancel,
                )?;
                let items = response.body.as_array().cloned().ok_or_else(malformed)?;
                if next_page(&response.headers, 1, items.len(), 25)?.is_some() {
                    return Err(read_error("unavailable", "平台工单搜索结果尚待核对"));
                }
                items
            }
        };
        let (body_key, author_key) = match self.repo.platform {
            Platform::Github => ("body", "user"),
            Platform::Gitlab => ("description", "author"),
        };
        let marker = format!("<!-- {marker} -->");
        let mut found = values
            .iter()
            .filter(|item| {
                !super::is_pull_request(self.repo, item)
                    && !super::is_other_work_item(self.repo, item)
            })
            .filter(|item| {
                number(&item[author_key], "id") == Some(self.actor.id)
                    && item[body_key]
                        .as_str()
                        .is_some_and(|body| body.lines().any(|line| line == marker))
            });
        let Some(item) = found.next() else {
            return Ok(None);
        };
        if found.next().is_some() {
            return Err(read_error(
                "unavailable",
                "找到多条可能的建票结果，请到原站核对",
            ));
        }
        let requested = super::item_number(self.repo, item)?;
        let key = self.issue_key(requested, item)?;
        let (actual, _) = lookup(self.repo, requested, cancel)?
            .ok_or_else(|| read_error("permission", "无法读取找到的建票结果"))?;
        if self.issue_key(requested, &actual)? != key
            || number(&actual[author_key], "id") != Some(self.actor.id)
            || !actual[body_key]
                .as_str()
                .is_some_and(|body| body.lines().any(|line| line == marker))
        {
            return Err(read_error(
                "unavailable",
                "找到的建票记录已变化，请在原站核对",
            ));
        }
        Ok(Some(key))
    }

    pub fn require_write(&self, cancel: &Cancellation) -> Result<()> {
        if !self.writable {
            return Err(read_error(
                "permission",
                "当前平台身份缺少管理该项目工单的权限",
            ));
        }
        self.check_actor(cancel)
    }
}
