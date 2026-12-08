use super::{model::*, storage_migration, store};
use crate::{
    codec::{self, Limits},
    error::{ErrorCode, Result, YssError},
    fs::{FileIdentity, FileSnapshot, Root},
    model::RelPath,
};
use rusqlite::{
    Connection, OpenFlags, OptionalExtension, TransactionBehavior, params, params_from_iter,
    types::Value,
};
use serde::{Serialize, de::DeserializeOwned};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Duration,
};

mod maintenance;

const APPLICATION_ID: i64 = 0x59535357;
const SCHEMA_VERSION: i64 = 3;
const SCHEMA: &str = "CREATE TABLE workbench_meta (id INTEGER PRIMARY KEY CHECK(id=1), database_id TEXT NOT NULL, source_sha256 TEXT, initial_revision INTEGER NOT NULL, model_version INTEGER NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE projects (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE TABLE specs (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE tasks (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE stage_records (spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED, stage TEXT NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(spec_id,stage));
CREATE TABLE saved_views (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL);
CREATE TABLE question_responses (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE confirmations (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL, payload TEXT NOT NULL, spec_id TEXT NOT NULL REFERENCES specs(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE history (position INTEGER PRIMARY KEY, payload TEXT NOT NULL)";

pub(crate) const EXTENSION_SCHEMA: &str = "CREATE TABLE workbench_records (kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(kind,id));
CREATE TABLE artifact_blobs (sha256 TEXT PRIMARY KEY NOT NULL, bytes BLOB NOT NULL);
CREATE TABLE job_events (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)";

const JOB_EVENT_INDEX: &str = "CREATE INDEX job_events_job_id_id ON job_events(job_id,id)";
const NODE_RECEIPTS: &str = "CREATE TABLE node_receipts (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL)";

#[derive(Clone)]
pub(crate) struct RecordWrite {
    pub kind: String,
    pub id: String,
    pub payload: Option<String>,
}

#[derive(Default)]
pub(crate) struct CommitEffects {
    pub records: Vec<RecordWrite>,
    pub blobs: Vec<(String, Vec<u8>)>,
}

pub(crate) struct EventWrite<'a> {
    pub job_id: &'a str,
    pub kind: &'a str,
    pub payload: &'a serde_json::Value,
}

/// A bounded notification projection: never return prompts, answers or tool output.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopNotificationEvent {
    pub id: u64,
    pub job_id: String,
    pub kind: String,
    pub title: String,
    pub request_id: Option<String>,
    pub status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopPendingEvent {
    pub event_id: u64,
    pub job_id: String,
    pub request_id: String,
    pub title: String,
}

pub(crate) enum ExtensionChange<'a> {
    Event(EventWrite<'a>),
    DeleteJobHistory {
        agent_run_id: Option<&'a str>,
        job_ids: &'a BTreeSet<String>,
    },
}

pub(crate) type ExtensionRecords = BTreeMap<String, Vec<(String, String)>>;

// Earlier workbench builds understand historical Codex records. Keep new DSH
// records readable on rollback while restoring the real host in current builds.
fn compatibility_record(kind: &str, payload: &str, writing: bool) -> Result<Option<String>> {
    let (key, metadata) = match kind {
        "job" => ("agentHost", "agentSelection"),
        "agentRun" | "agentRound" => ("host", "hostSettings"),
        _ => return Ok(None),
    };
    const MARKER: &str = "dshRecord";
    if writing && !payload.contains("\"dsh\"") || !writing && !payload.contains("\"dshRecord\"") {
        return Ok(None);
    }
    let mut value: serde_json::Value =
        serde_json::from_str(payload).map_err(|_| invalid("扩展记录格式无效"))?;
    if writing && value[key] == "dsh" {
        value[key] = serde_json::json!("codex");
        value[MARKER] = serde_json::json!(true);
        // Old builds can rewrite a job after dismissal. They preserve the
        // settings as JSON, while dropping fields unknown to the old record.
        if value[metadata].is_null() {
            value[metadata] = serde_json::json!({});
        }
        if let Some(fields) = value[metadata].as_object_mut() {
            fields.insert(MARKER.into(), serde_json::json!(true));
        }
    } else if !writing
        && value[key] == "codex"
        && (value[MARKER] == true || value[metadata][MARKER] == true)
    {
        value[key] = serde_json::json!("dsh");
        if let Some(fields) = value.as_object_mut() {
            fields.remove(MARKER);
        }
        if let Some(fields) = value[metadata].as_object_mut()
            && fields.remove(MARKER).is_some()
            && fields.is_empty()
        {
            value[metadata] = serde_json::Value::Null;
        }
    } else {
        return Ok(None);
    }
    Ok(Some(value.to_string()))
}

fn read_compatibility_record(kind: &str, payload: String) -> Result<String> {
    Ok(compatibility_record(kind, &payload, false)?.unwrap_or(payload))
}

fn extension_records(connection: &Connection, kinds: &[&str]) -> Result<ExtensionRecords> {
    let mut records = BTreeMap::new();
    if kinds.is_empty() || scalar(connection, "PRAGMA user_version")? < 2 {
        return Ok(records);
    }
    let mut statement = connection
        .prepare("SELECT id,payload FROM workbench_records WHERE kind=?1 ORDER BY id")
        .map_err(sql_error)?;
    for kind in kinds {
        let rows: Vec<(String, String)> = statement
            .query_map([kind], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(sql_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql_error)?;
        let rows = rows
            .into_iter()
            .map(|(id, payload)| Ok((id, read_compatibility_record(kind, payload)?)))
            .collect::<Result<_>>()?;
        records.insert((*kind).to_owned(), rows);
    }
    Ok(records)
}

fn insert_event(
    connection: &Connection,
    job_id: &str,
    kind: &str,
    payload: &str,
    at: &str,
) -> Result<u64> {
    connection
        .execute(
            "INSERT INTO job_events(job_id,kind,payload,created_at) VALUES(?1,?2,?3,?4)",
            params![job_id, kind, payload, at],
        )
        .map_err(sql_error)?;
    Ok(connection.last_insert_rowid() as u64)
}

fn write_effects(connection: &Connection, effects: &CommitEffects) -> Result<()> {
    for record in &effects.records {
        if let Some(payload) = &record.payload {
            let compatible = compatibility_record(&record.kind, payload, true)?;
            let payload = compatible.as_deref().unwrap_or(payload);
            connection.execute("INSERT INTO workbench_records(kind,id,payload) VALUES(?1,?2,?3) ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload", params![record.kind, record.id, payload]).map_err(sql_error)?;
        } else {
            connection
                .execute(
                    "DELETE FROM workbench_records WHERE kind=?1 AND id=?2",
                    params![record.kind, record.id],
                )
                .map_err(sql_error)?;
        }
    }
    for (digest, bytes) in &effects.blobs {
        let actual = crate::model::Sha256::of(bytes).as_str().to_owned();
        if &actual != digest {
            return Err(invalid("字节对象摘要不匹配"));
        }
        connection
            .execute(
                "INSERT OR IGNORE INTO artifact_blobs(sha256,bytes) VALUES(?1,?2)",
                params![digest, bytes],
            )
            .map_err(sql_error)?;
    }
    Ok(())
}

fn delete_job_events(connection: &Connection, job_id: &str) -> Result<()> {
    connection
        .execute("DELETE FROM job_events WHERE job_id=?1", [job_id])
        .map_err(sql_error)?;
    Ok(())
}

struct Table {
    name: &'static str,
    columns: &'static [&'static str],
    keys: usize,
    payload: usize,
}
const TABLES: &[Table] = &[
    Table {
        name: "projects",
        columns: &["id", "position", "payload"],
        keys: 1,
        payload: 2,
    },
    Table {
        name: "specs",
        columns: &["id", "position", "payload", "project_id"],
        keys: 1,
        payload: 2,
    },
    Table {
        name: "tasks",
        columns: &["id", "position", "payload", "spec_id"],
        keys: 1,
        payload: 2,
    },
    Table {
        name: "stage_records",
        columns: &["spec_id", "stage", "position", "payload"],
        keys: 2,
        payload: 3,
    },
    Table {
        name: "saved_views",
        columns: &["id", "position", "payload"],
        keys: 1,
        payload: 2,
    },
    Table {
        name: "question_responses",
        columns: &["id", "position", "payload", "spec_id"],
        keys: 1,
        payload: 2,
    },
    Table {
        name: "confirmations",
        columns: &["id", "position", "payload", "spec_id"],
        keys: 1,
        payload: 2,
    },
    Table {
        name: "history",
        columns: &["position", "payload"],
        keys: 1,
        payload: 1,
    },
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DatabaseIdentity {
    pub id: String,
    pub source_sha256: Option<String>,
    pub initial_revision: u64,
}
pub(crate) struct Database {
    connection: Connection,
    name: RelPath,
    file_identity: FileIdentity,
    identity: DatabaseIdentity,
    schema_version: i64,
    data_version: i64,
    node_projection: bool,
}

fn invalid(message: &str) -> YssError {
    YssError::new(ErrorCode::UnsupportedFormat, message)
}
fn sql_error(error: rusqlite::Error) -> YssError {
    let code = match error.sqlite_error_code() {
        Some(rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => {
            ErrorCode::Locked
        }
        Some(rusqlite::ErrorCode::ReadOnly) => ErrorCode::RecoveryRequired,
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase) => {
            ErrorCode::UnsupportedFormat
        }
        _ => ErrorCode::Io,
    };
    // SQL errors can include user payloads; expose only the numeric SQLite code.
    let mut result = YssError::new(
        code,
        match code {
            ErrorCode::Locked => "工作台数据库忙，请稍后重试",
            ErrorCode::RecoveryRequired => "数据库需要写入恢复；请启动新版工作台后再查询",
            ErrorCode::UnsupportedFormat => "工作台数据库损坏或格式无效；原文件已保留",
            _ => "工作台数据库操作失败；请保留数据并核实",
        },
    );
    if let Some(error) = error.sqlite_error() {
        result = result.context("sqliteCode", error.extended_code);
    }
    result
}
fn scalar(connection: &Connection, sql: &str) -> Result<i64> {
    connection
        .query_row(sql, [], |r| r.get(0))
        .map_err(sql_error)
}
fn check_files(root: &Root, name: &RelPath) -> Result<FileIdentity> {
    root.revalidate()?;
    let identity = root.regular_file_identity(name)?;
    for suffix in ["-journal", "-wal", "-shm"] {
        let sidecar = RelPath::new(format!("{}{suffix}", name.as_str()))?;
        match root.regular_file_identity(&sidecar) {
            Ok(_) if suffix != "-journal" => {
                return Err(invalid("不支持的数据库日志模式；文件已保留"));
            }
            Ok(_) => {}
            Err(e) if e.context.get("kind").is_some_and(|k| k == "NotFound") => {}
            Err(e) => return Err(e),
        }
    }
    Ok(identity)
}
fn revalidate_file(root: &Root, name: &RelPath, expected: &FileIdentity) -> Result<()> {
    if check_files(root, name)? != *expected {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "数据库文件被外部替换，请重启核实",
        ));
    }
    Ok(())
}
fn open(root: &Root, name: &RelPath, writable: bool) -> Result<(Connection, FileIdentity)> {
    let identity = check_files(root, name)?;
    let flags = if writable {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } | OpenFlags::SQLITE_OPEN_NOFOLLOW
        | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let connection =
        Connection::open_with_flags(root.path.join(name.as_str()), flags).map_err(sql_error)?;
    connection
        .busy_timeout(Duration::from_secs(1))
        .map_err(sql_error)?;
    if check_files(root, name)? != identity {
        return Err(YssError::new(
            ErrorCode::ConcurrentChange,
            "数据库文件在打开期间改变",
        ));
    }
    Ok((connection, identity))
}
fn configure(connection: &Connection) -> Result<()> {
    connection
        .execute_batch(
            "PRAGMA synchronous=EXTRA; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF",
        )
        .map_err(sql_error)?;
    if scalar(connection, "PRAGMA synchronous")? != 3
        || scalar(connection, "PRAGMA foreign_keys")? != 1
    {
        return Err(invalid("SQLite 持久化设置不符合要求"));
    }
    Ok(())
}
fn check_schema(connection: &Connection) -> Result<i64> {
    check_projection_schema(connection, false)
}
fn check_projection_schema(connection: &Connection, node_projection: bool) -> Result<i64> {
    let version = scalar(connection, "PRAGMA user_version")?;
    if scalar(connection, "PRAGMA application_id")? != APPLICATION_ID
        || !(1..=SCHEMA_VERSION).contains(&version)
        || node_projection && version != SCHEMA_VERSION
    {
        return Err(invalid("不支持的工作台数据库版本；原文件已保留"));
    }
    let mut expected: Vec<&str> = SCHEMA.split(';').map(str::trim).collect();
    if version >= 2 {
        expected.extend(EXTENSION_SCHEMA.split(';').map(str::trim));
        expected.push("CREATE TABLE sqlite_sequence(name,seq)");
    }
    if version >= 3 {
        expected.push(JOB_EVENT_INDEX);
    }
    let mut statement = connection.prepare("SELECT CASE WHEN length(CAST(sql AS BLOB))<=4096 THEN sql ELSE '' END FROM sqlite_schema WHERE sql IS NOT NULL LIMIT 32").map_err(sql_error)?;
    let mut actual = statement
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(sql_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql_error)?;
    if node_projection && actual.iter().any(|sql| sql == NODE_RECEIPTS) {
        expected.push(NODE_RECEIPTS);
    }
    expected.sort();
    actual.sort();
    if actual != expected {
        return Err(invalid("工作台数据库结构已改变；拒绝执行未知结构"));
    }
    let mode: String = connection
        .query_row("PRAGMA journal_mode", [], |r| r.get(0))
        .map_err(sql_error)?;
    if mode != "delete" {
        return Err(invalid("不支持的数据库日志模式"));
    }
    Ok(version)
}
fn metadata(connection: &Connection) -> Result<(DatabaseIdentity, u64)> {
    if scalar(connection, "SELECT COUNT(*) FROM workbench_meta")? != 1 {
        return Err(invalid("数据库元信息无效"));
    }
    let (id, source, initial, version, revision): (String, Option<String>, i64, u32, i64) = connection.query_row(
        "SELECT CASE WHEN length(database_id)=32 THEN database_id END, CASE WHEN source_sha256 IS NULL OR length(source_sha256)=64 THEN source_sha256 ELSE 0 END,initial_revision,model_version,revision FROM workbench_meta WHERE id=1", [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    ).map_err(sql_error)?;
    if version != 3
        || revision < 0
        || initial < 0
        || revision > 9_007_199_254_740_991
        || initial > revision
    {
        return Err(invalid("数据库状态版本或 revision 无效"));
    }
    Ok((
        DatabaseIdentity {
            id,
            source_sha256: source,
            initial_revision: initial as u64,
        },
        revision as u64,
    ))
}

fn save_upgrade_backup(
    root: &Root,
    source: &Connection,
    version: i64,
    expected: &(DatabaseIdentity, u64),
) -> Result<()> {
    // Revisions only track the main model. Always copy the exact source snapshot,
    // including job events, extension records, blobs and SQLite sequence counters.
    let token = crate::fs::unique_id()?;
    let staged = RelPath::new(format!("workbench-schema-backup-{token}.tmp"))?;
    let (identity, revision) = expected;
    let name = RelPath::new(format!(
        "workbench.schema-v{version}-backup-{}-r{revision}-{token}.sqlite3",
        identity.id
    ))?;
    root.create_file(&staged, &[], 0o600)?;
    let (mut backup, file_identity) = open(root, &staged, true)?;
    configure(&backup)?;
    let copied = rusqlite::backup::Backup::new(source, &mut backup)
        .map_err(sql_error)?
        .step(-1)
        .map_err(sql_error)?;
    if !matches!(copied, rusqlite::backup::StepResult::Done) {
        return Err(YssError::new(
            ErrorCode::Locked,
            "数据库升级备份未完成，请稍后重试",
        ));
    }
    let integrity: String = backup
        .query_row("PRAGMA integrity_check(1)", [], |row| row.get(0))
        .map_err(sql_error)?;
    if integrity != "ok" || check_schema(&backup)? != version || metadata(&backup)? != *expected {
        return Err(invalid("升级备份与当前数据库不一致"));
    }
    backup.close().map_err(|(_, error)| sql_error(error))?;
    root.publish_streamed(&staged, &name, &file_identity)
}

#[derive(PartialEq)]
struct Record {
    key: String,
    values: Vec<Value>,
}
fn record<T: Serialize>(
    value: &T,
    key: String,
    mut keys: Vec<Value>,
    position: Option<usize>,
    parent: Option<&str>,
) -> Result<Record> {
    if let Some(position) = position {
        keys.push(Value::Integer(position as i64));
    }
    keys.push(Value::Text(
        serde_json::to_string(value).map_err(|_| invalid("记录无法编码"))?,
    ));
    if let Some(parent) = parent {
        keys.push(Value::Text(parent.into()));
    }
    Ok(Record { key, values: keys })
}
fn records(state: &WorkbenchState) -> Result<Vec<Vec<Record>>> {
    macro_rules! rows {
        ($field:ident) => {
            state
                .$field
                .iter()
                .enumerate()
                .map(|(i, r)| {
                    record(
                        r,
                        r.id.clone(),
                        vec![Value::Text(r.id.clone())],
                        Some(i),
                        None,
                    )
                })
                .collect::<Result<Vec<_>>>()?
        };
        ($field:ident,$parent:ident) => {
            state
                .$field
                .iter()
                .enumerate()
                .map(|(i, r)| {
                    record(
                        r,
                        r.id.clone(),
                        vec![Value::Text(r.id.clone())],
                        Some(i),
                        Some(&r.$parent),
                    )
                })
                .collect::<Result<Vec<_>>>()?
        };
    }
    Ok(vec![
        rows!(projects),
        rows!(specs, project_id),
        rows!(tasks, spec_id),
        state
            .stage_records
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let stage = serde_json::to_value(r.stage)
                    .map_err(|_| invalid("阶段无法编码"))?
                    .as_str()
                    .ok_or_else(|| invalid("阶段无效"))?
                    .to_owned();
                record(
                    r,
                    format!("{}/{}", r.spec_id, stage),
                    vec![Value::Text(r.spec_id.clone()), Value::Text(stage)],
                    Some(i),
                    None,
                )
            })
            .collect::<Result<Vec<_>>>()?,
        rows!(saved_views),
        rows!(question_responses, spec_id),
        rows!(confirmations, spec_id),
        state
            .history
            .iter()
            .enumerate()
            .map(|(i, r)| record(r, i.to_string(), vec![Value::Integer(i as i64)], None, None))
            .collect::<Result<Vec<_>>>()?,
    ])
}
fn apply_delta(
    connection: &Connection,
    before: &[Vec<Record>],
    next: &[Vec<Record>],
) -> Result<()> {
    for (table, (old_rows, new_rows)) in TABLES.iter().zip(before.iter().zip(next)) {
        let old: BTreeMap<_, _> = old_rows.iter().map(|r| (&r.key, r)).collect();
        let new: BTreeMap<_, _> = new_rows.iter().map(|r| (&r.key, r)).collect();
        let where_key = table.columns[..table.keys]
            .iter()
            .map(|c| format!("{c}=?"))
            .collect::<Vec<_>>()
            .join(" AND ");
        for (key, row) in &old {
            if !new.contains_key(key) {
                connection
                    .execute(
                        &format!("DELETE FROM {} WHERE {where_key}", table.name),
                        params_from_iter(&row.values[..table.keys]),
                    )
                    .map_err(sql_error)?;
            }
        }
        for row in new_rows {
            if let Some(previous) = old.get(&row.key) {
                let changed: Vec<_> = (table.keys..row.values.len())
                    .filter(|&i| row.values[i] != previous.values[i])
                    .collect();
                if changed.is_empty() {
                    continue;
                }
                let assignments = changed
                    .iter()
                    .map(|&i| format!("{}=?", table.columns[i]))
                    .collect::<Vec<_>>()
                    .join(",");
                let values = changed
                    .iter()
                    .map(|&i| &row.values[i])
                    .chain(row.values[..table.keys].iter());
                connection
                    .execute(
                        &format!("UPDATE {} SET {assignments} WHERE {where_key}", table.name),
                        params_from_iter(values),
                    )
                    .map_err(sql_error)?;
            } else {
                let placeholders = vec!["?"; table.columns.len()].join(",");
                connection
                    .execute(
                        &format!(
                            "INSERT INTO {} ({}) VALUES ({placeholders})",
                            table.name,
                            table.columns.join(",")
                        ),
                        params_from_iter(&row.values),
                    )
                    .map_err(sql_error)?;
            }
        }
    }
    Ok(())
}
fn load_table<T: DeserializeOwned>(
    connection: &Connection,
    table: &Table,
    budget: &mut usize,
) -> Result<(Vec<T>, Vec<Vec<Value>>)> {
    let columns = table
        .columns
        .iter()
        .map(|&c| {
            if c == "payload" {
                format!("CASE WHEN length(CAST(payload AS BLOB))<={MAX_STATE} THEN payload END")
            } else {
                format!("CASE WHEN length(CAST({c} AS BLOB))<=4096 THEN {c} END")
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    let mut statement = connection
        .prepare(&format!(
            "SELECT {columns} FROM {} ORDER BY position",
            table.name
        ))
        .map_err(sql_error)?;
    let mut rows = statement.query([]).map_err(sql_error)?;
    let mut result = vec![];
    let mut stored = vec![];
    while let Some(row) = rows.next().map_err(sql_error)? {
        if result.len() >= 1_000_000 {
            return Err(invalid("数据库记录数量超限"));
        }
        let values = (0..table.columns.len())
            .map(|i| row.get::<_, Value>(i))
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql_error)?;
        let Value::Text(payload) = &values[table.payload] else {
            return Err(invalid("数据库记录超限或格式无效"));
        };
        *budget = budget
            .checked_add(payload.len())
            .ok_or_else(|| invalid("数据超限"))?;
        if *budget > MAX_STATE as usize {
            return Err(invalid("数据库逻辑状态超过 16 MiB 上限"));
        }
        result.push(
            codec::decode_json(
                payload.as_bytes(),
                Limits {
                    bytes: MAX_STATE,
                    ..Limits::manifest()
                },
            )
            .map_err(|_| invalid("数据库记录格式无效"))?,
        );
        stored.push(values);
    }
    Ok((result, stored))
}

impl Database {
    pub(crate) fn create_staged(
        root: &Root,
        name: &RelPath,
        identity: &DatabaseIdentity,
        state: &WorkbenchState,
    ) -> Result<()> {
        store::validate_state(state)?;
        store::validate_state_limits(state)?;
        root.create_file(name, &[], 0o600)?;
        let (mut connection, file_identity) = open(root, name, true)?;
        configure(&connection)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        transaction.execute_batch(SCHEMA).map_err(sql_error)?;
        transaction
            .execute_batch(EXTENSION_SCHEMA)
            .map_err(sql_error)?;
        transaction
            .execute_batch(JOB_EVENT_INDEX)
            .map_err(sql_error)?;
        transaction
            .pragma_update(None, "application_id", APPLICATION_ID)
            .map_err(sql_error)?;
        transaction
            .pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(sql_error)?;
        let initial =
            i64::try_from(identity.initial_revision).map_err(|_| invalid("初始 revision 无效"))?;
        transaction
            .execute(
                "INSERT INTO workbench_meta VALUES(1,?1,?2,?3,3,?4)",
                params![
                    identity.id,
                    identity.source_sha256,
                    initial,
                    state.revision as i64
                ],
            )
            .map_err(sql_error)?;
        apply_delta(
            &transaction,
            &records(&WorkbenchState::default())?,
            &records(state)?,
        )?;
        transaction.commit().map_err(sql_error)?;
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(sql_error)?;
        if integrity != "ok"
            || scalar(&connection, "SELECT COUNT(*) FROM pragma_foreign_key_check")? != 0
        {
            return Err(invalid("迁移数据库完整性校验失败"));
        }
        connection.close().map_err(|(_, e)| sql_error(e))?;
        if check_files(root, name)? != file_identity {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "迁移数据库身份改变",
            ));
        }
        let mut db = Self::open_read_only(root, name)?;
        if db.identity() != identity || db.load_state(root)? != *state {
            return Err(invalid("迁移后的状态与原状态不一致"));
        }
        Ok(())
    }
    fn open_existing(
        root: &Root,
        name: &RelPath,
        writable: bool,
        node_projection: bool,
    ) -> Result<Self> {
        let (mut connection, file_identity) = open(root, name, writable)?;
        let transaction = connection.transaction().map_err(sql_error)?;
        let schema_version = check_projection_schema(&transaction, node_projection)?;
        let (identity, _) = metadata(&transaction)?;
        let data_version = scalar(&transaction, "PRAGMA data_version")?;
        transaction.commit().map_err(sql_error)?;
        revalidate_file(root, name, &file_identity)?;
        Ok(Self {
            connection,
            name: name.clone(),
            file_identity,
            identity,
            schema_version,
            data_version,
            node_projection,
        })
    }
    pub(crate) fn open_read_only(root: &Root, name: &RelPath) -> Result<Self> {
        Self::open_existing(root, name, false, false)
    }
    pub(super) fn open_node_projection(root: &Root, name: &RelPath) -> Result<Self> {
        Self::open_existing(root, name, false, true)
    }
    pub(crate) fn open_read_write(
        root: &Root,
        name: &RelPath,
        expected: &DatabaseIdentity,
        marker: &FileSnapshot,
    ) -> Result<Self> {
        storage_migration::revalidate_active_snapshot(root, marker)?;
        let database = Self::open_existing(root, name, true, false)?;
        if database.identity() != expected {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "数据库与存储标记不匹配",
            ));
        }
        storage_migration::revalidate_active_snapshot(root, marker)?;
        configure(&database.connection)?;
        Ok(database)
    }
    pub(crate) fn upgrade_schema(&mut self, root: &Root, marker: &FileSnapshot) -> Result<()> {
        if self.schema_version == SCHEMA_VERSION {
            return Ok(());
        }
        self.revalidate(root)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        // Keep the source read transaction open through the copy and promote it
        // to a write transaction only after the backup is verified and published.
        let transaction = self.connection.transaction().map_err(sql_error)?;
        let version = check_schema(&transaction)?;
        let before = metadata(&transaction)?;
        if version != self.schema_version
            || before.0 != self.identity
            || scalar(&transaction, "PRAGMA data_version")? != self.data_version
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "数据库在结构升级前改变，请重启核实",
            ));
        }
        save_upgrade_backup(root, &transaction, version, &before)?;
        revalidate_file(root, &self.name, &self.file_identity)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        if version == 1 {
            transaction
                .execute_batch(EXTENSION_SCHEMA)
                .map_err(sql_error)?;
            transaction
                .pragma_update(None, "user_version", 2)
                .map_err(sql_error)?;
        }
        transaction
            .execute_batch(JOB_EVENT_INDEX)
            .map_err(sql_error)?;
        transaction
            .pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(sql_error)?;
        check_schema(&transaction)?;
        revalidate_file(root, &self.name, &self.file_identity)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        if let Err(error) = transaction.commit() {
            let error = sql_error(error);
            if error.code == ErrorCode::Locked && self.connection.is_autocommit() {
                return Err(error);
            }
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "数据库结构升级提交结果待核实，请重启工作台",
            ));
        }
        if self.revalidate(root).is_err()
            || storage_migration::revalidate_active_snapshot(root, marker).is_err()
            || !check_schema(&self.connection).is_ok_and(|version| version == SCHEMA_VERSION)
            || !metadata(&self.connection).is_ok_and(|current| current == before)
        {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "数据库结构升级后校验失败，请重启核实",
            ));
        }
        self.schema_version = SCHEMA_VERSION;
        Ok(())
    }
    pub(crate) fn identity(&self) -> &DatabaseIdentity {
        &self.identity
    }
    pub(crate) fn revalidate(&self, root: &Root) -> Result<()> {
        revalidate_file(root, &self.name, &self.file_identity)
    }
    pub(crate) fn load_state(&mut self, root: &Root) -> Result<WorkbenchState> {
        Ok(self.load_state_with_records(root, &[])?.0)
    }
    pub(crate) fn load_state_with_records(
        &mut self,
        root: &Root,
        kinds: &[&str],
    ) -> Result<(WorkbenchState, ExtensionRecords)> {
        self.load_validated_state(root, kinds, store::validate_state)
    }
    pub(super) fn load_archived_state(&mut self, root: &Root) -> Result<WorkbenchState> {
        Ok(self
            .load_validated_state(root, &[], store::validate_archived_state)?
            .0)
    }
    fn load_validated_state(
        &mut self,
        root: &Root,
        kinds: &[&str],
        validate: fn(&WorkbenchState) -> Result<()>,
    ) -> Result<(WorkbenchState, ExtensionRecords)> {
        self.revalidate(root)?;
        let transaction = self.connection.transaction().map_err(sql_error)?;
        check_projection_schema(&transaction, self.node_projection)?;
        let integrity: String = transaction
            .query_row("PRAGMA integrity_check(1)", [], |r| r.get(0))
            .map_err(sql_error)?;
        if integrity != "ok" {
            return Err(invalid("工作台数据库完整性校验失败；原文件已保留"));
        }
        let (identity, revision) = metadata(&transaction)?;
        if identity != self.identity {
            return Err(invalid("数据库身份与存储标记不匹配"));
        }
        let mut state = WorkbenchState {
            revision,
            ..Default::default()
        };
        let mut budget = 0;
        let mut stored = Vec::new();
        macro_rules! load {
            ($field:ident,$i:expr) => {
                let (values, raw) = load_table(&transaction, &TABLES[$i], &mut budget)?;
                state.$field = values;
                stored.push(raw);
            };
        }
        load!(projects, 0);
        load!(specs, 1);
        load!(tasks, 2);
        load!(stage_records, 3);
        load!(saved_views, 4);
        load!(question_responses, 5);
        load!(confirmations, 6);
        load!(history, 7);
        validate(&state)?;
        store::validate_state_limits(&state)?;
        for ((expected, actual), table) in records(&state)?.iter().zip(stored).zip(TABLES) {
            // Node writes the same typed rows with a different JSON serialization.
            // Keep checking identities, foreign keys and order after typed decode.
            let same_rows =
                if self.node_projection {
                    expected.len() == actual.len()
                        && expected.iter().zip(&actual).all(|(expected, actual)| {
                            expected.values.iter().zip(actual).enumerate().all(
                                |(index, (left, right))| index == table.payload || left == right,
                            )
                        })
                } else {
                    expected.iter().map(|r| &r.values).eq(actual.iter())
                };
            if !same_rows {
                return Err(invalid("数据库键、顺序与记录内容不一致"));
            }
        }
        let extensions = extension_records(&transaction, kinds)?;
        let data_version = scalar(&transaction, "PRAGMA data_version")?;
        transaction.commit().map_err(sql_error)?;
        self.revalidate(root)?;
        self.data_version = data_version;
        Ok((state, extensions))
    }
    pub(crate) fn read_records_at_revision(
        &mut self,
        root: &Root,
        revision: u64,
        kinds: &[&str],
    ) -> Result<ExtensionRecords> {
        let changed = || {
            YssError::new(
                ErrorCode::ConcurrentChange,
                "数据库已被其他连接修改，请重启核实",
            )
        };
        self.revalidate(root)?;
        let transaction = self.connection.transaction().map_err(sql_error)?;
        let (identity, actual_revision) = metadata(&transaction)?;
        if identity != self.identity
            || actual_revision != revision
            || scalar(&transaction, "PRAGMA data_version")? != self.data_version
        {
            return Err(changed());
        }
        let records = extension_records(&transaction, kinds)?;
        transaction.commit().map_err(sql_error)?;
        if scalar(&self.connection, "PRAGMA data_version")? != self.data_version {
            return Err(changed());
        }
        self.revalidate(root)?;
        Ok(records)
    }
    pub(crate) fn commit_delta(
        &mut self,
        root: &Root,
        expected_revision: u64,
        before: &WorkbenchState,
        next: &WorkbenchState,
        effects: &CommitEffects,
    ) -> Result<()> {
        let result = self.commit_transaction(root, expected_revision, before, next, effects);
        if result.is_err() && !self.connection.is_autocommit() {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "事务回滚结果待核实，请重启工作台",
            ));
        }
        result
    }
    fn commit_transaction(
        &mut self,
        root: &Root,
        expected_revision: u64,
        before: &WorkbenchState,
        next: &WorkbenchState,
        effects: &CommitEffects,
    ) -> Result<()> {
        self.revalidate(root)?;
        store::validate_state(next)?;
        store::validate_state_limits(next)?;
        if before.revision != expected_revision
            || expected_revision.checked_add(1) != Some(next.revision)
        {
            return Err(invalid("提交 revision 无效"));
        }
        let old = records(before)?;
        let new = records(next)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        let (identity, revision) = metadata(&transaction)?;
        if identity != self.identity
            || revision != expected_revision
            || scalar(&transaction, "PRAGMA data_version")? != self.data_version
        {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "数据库已被其他连接修改，请重启核实",
            )
            .context("revision", revision));
        }
        let purging_project = next.projects.len() < before.projects.len();
        let selected_blobs =
            purging_project && maintenance::select_project_blobs(&transaction, effects)?;
        apply_delta(&transaction, &old, &new)?;
        write_effects(&transaction, effects)?;
        if purging_project {
            for write in &effects.records {
                if write.kind == "job" && write.payload.is_none() {
                    delete_job_events(&transaction, &write.id)?;
                }
            }
            if selected_blobs {
                maintenance::remove_project_blobs(&transaction)?;
            }
        }
        let changed = transaction
            .execute(
                "UPDATE workbench_meta SET revision=?1 WHERE id=1 AND revision=?2",
                params![next.revision as i64, expected_revision as i64],
            )
            .map_err(sql_error)?;
        if changed != 1 {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "revision 已改变",
            ));
        }
        if let Err(error) = transaction.commit() {
            let error = sql_error(error);
            if error.code == ErrorCode::Locked && self.connection.is_autocommit() {
                return Err(error);
            }
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "数据库提交结果待核实；请重启工作台，勿重复提交",
            ));
        }
        if self.revalidate(root).is_err()
            || !metadata(&self.connection)
                .is_ok_and(|(id, rev)| id == self.identity && rev == next.revision)
        {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "提交后校验失败，请重启核实，勿重复提交",
            ));
        }
        Ok(())
    }
    pub(crate) fn read_record(&self, kind: &str, id: &str) -> Result<Option<String>> {
        if scalar(&self.connection, "PRAGMA user_version")? < 2 {
            return Ok(None);
        }
        let payload: Option<String> = self
            .connection
            .query_row(
                "SELECT payload FROM workbench_records WHERE kind=?1 AND id=?2",
                params![kind, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql_error)?;
        payload
            .map(|payload| read_compatibility_record(kind, payload))
            .transpose()
    }
    pub(crate) fn has_record(&self, kind: &str, id: &str) -> Result<bool> {
        if scalar(&self.connection, "PRAGMA user_version")? < 2 {
            return Ok(false);
        }
        self.connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM workbench_records WHERE kind=?1 AND id=?2)",
                params![kind, id],
                |row| row.get(0),
            )
            .map_err(sql_error)
    }
    pub(crate) fn count_records(&self, kind: &str) -> Result<i64> {
        if self.schema_version < 2 {
            return Ok(0);
        }
        self.connection
            .query_row(
                "SELECT COUNT(*) FROM workbench_records WHERE kind = ?1",
                [kind],
                |row| row.get(0),
            )
            .map_err(sql_error)
    }

    pub(crate) fn job_by_request(&self, request_id: &str) -> Result<Option<String>> {
        if self.schema_version < 2 {
            return Ok(None);
        }
        let payload: Option<String> = self
            .connection
            .query_row(
                "SELECT payload FROM workbench_records
                 WHERE kind='job' AND json_extract(payload,'$.requestId')=?1
                 ORDER BY id LIMIT 1",
                [request_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql_error)?;
        payload
            .map(|payload| read_compatibility_record("job", payload))
            .transpose()
    }

    pub(crate) fn active_jobs(&self) -> Result<Vec<String>> {
        if self.schema_version < 2 {
            return Ok(Vec::new());
        }
        let mut statement = self
            .connection
            .prepare(
                "SELECT payload FROM workbench_records WHERE kind='job'
             AND COALESCE(json_extract(payload,'$.status'),'') NOT IN
                 ('completed','failed','canceled','interrupted','recoveryRequired')
             ORDER BY id",
            )
            .map_err(sql_error)?;
        let payloads = statement
            .query_map([], |row| row.get(0))
            .map_err(sql_error)?
            .collect::<rusqlite::Result<Vec<String>>>()
            .map_err(sql_error)?;
        payloads
            .into_iter()
            .map(|payload| read_compatibility_record("job", payload))
            .collect()
    }

    pub(crate) fn has_active_job_for_session(&self, run_id: &str) -> Result<bool> {
        if self.schema_version < 2 {
            return Ok(false);
        }
        self.connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM workbench_records WHERE kind='job'
                 AND COALESCE(json_extract(payload,'$.agentRunId'),
                              json_extract(payload,'$.localProjectTask.runId'))=?1
                 AND COALESCE(json_extract(payload,'$.status'),'') NOT IN
                     ('completed','failed','canceled','interrupted','recoveryRequired'))",
                [run_id],
                |row| row.get(0),
            )
            .map_err(sql_error)
    }

    pub(crate) fn read_records(&self, kind: &str) -> Result<Vec<(String, String)>> {
        if scalar(&self.connection, "PRAGMA user_version")? < 2 {
            return Ok(Vec::new());
        }
        let mut statement = self
            .connection
            .prepare("SELECT id,payload FROM workbench_records WHERE kind=?1 ORDER BY id")
            .map_err(sql_error)?;
        let rows: Vec<(String, String)> = statement
            .query_map([kind], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(sql_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(sql_error)?;
        rows.into_iter()
            .map(|(id, payload)| Ok((id, read_compatibility_record(kind, payload)?)))
            .collect()
    }
    pub(crate) fn write_records(
        &mut self,
        root: &Root,
        effects: &CommitEffects,
        change: Option<ExtensionChange<'_>>,
    ) -> Result<()> {
        let result = self.write_records_transaction(root, effects, change);
        if result.is_err() && !self.connection.is_autocommit() {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "扩展数据回滚结果待核实，请重启后查询",
            ));
        }
        result
    }

    fn write_records_transaction(
        &mut self,
        root: &Root,
        effects: &CommitEffects,
        change: Option<ExtensionChange<'_>>,
    ) -> Result<()> {
        self.revalidate(root)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        if scalar(&transaction, "PRAGMA data_version")? != self.data_version {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "数据库已被其他连接修改，请重启核实",
            ));
        }
        write_effects(&transaction, effects)?;
        match change {
            Some(ExtensionChange::Event(event)) => {
                insert_event(
                    &transaction,
                    event.job_id,
                    event.kind,
                    &serde_json::to_string(event.payload)
                        .map_err(|_| invalid("作业事件编码失败"))?,
                    &super::sources::now(),
                )?;
            }
            Some(ExtensionChange::DeleteJobHistory {
                agent_run_id,
                job_ids,
            }) => {
                for id in job_ids {
                    delete_job_events(&transaction, id)?;
                }
                if let Some(run_id) = agent_run_id {
                    let prefix = format!("{run_id}/");
                    for kind in [
                        super::agent::REVIEW_RECEIPT,
                        super::agent::queue::ENQUEUE_RECEIPT,
                    ] {
                        transaction.execute(
                            "DELETE FROM workbench_records WHERE kind=?1 AND substr(id,1,length(?2))=?2",
                            params![kind, prefix],
                        ).map_err(sql_error)?;
                    }
                }
            }
            None => {}
        }
        if let Err(error) = transaction.commit() {
            let error = sql_error(error);
            if error.code == ErrorCode::Locked && self.connection.is_autocommit() {
                return Err(error);
            }
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "扩展数据提交结果待核实，请重启后查询",
            ));
        }
        self.revalidate(root).map_err(|_| {
            YssError::new(
                ErrorCode::RecoveryRequired,
                "扩展数据提交后文件身份改变，请重启核实",
            )
        })
    }
    pub(crate) fn blob(&self, digest: &str) -> Result<Vec<u8>> {
        let bytes: Vec<u8> = self
            .connection
            .query_row(
                "SELECT bytes FROM artifact_blobs WHERE sha256=?1",
                [digest],
                |row| row.get(0),
            )
            .map_err(sql_error)?;
        if crate::model::Sha256::of(&bytes).as_str() != digest {
            return Err(invalid("已保存字节对象摘要不一致，请保留数据库并核实"));
        }
        Ok(bytes)
    }
    pub(crate) fn append_event(
        &mut self,
        root: &Root,
        job_id: &str,
        kind: &str,
        payload: &str,
        at: &str,
    ) -> Result<u64> {
        self.revalidate(root)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        if scalar(&transaction, "PRAGMA data_version")? != self.data_version {
            return Err(YssError::new(
                ErrorCode::ConcurrentChange,
                "数据库已被其他连接修改，请重启核实",
            ));
        }
        let id = insert_event(&transaction, job_id, kind, payload, at)?;
        if let Err(error) = transaction.commit() {
            let error = sql_error(error);
            if error.code == ErrorCode::Locked && self.connection.is_autocommit() {
                return Err(error);
            }
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "作业事件提交结果待核实，请重启后查询",
            ));
        }
        self.revalidate(root).map_err(|_| {
            YssError::new(
                ErrorCode::RecoveryRequired,
                "事件提交后数据库身份改变，请重启核实",
            )
        })?;
        Ok(id)
    }
    pub(crate) fn events_through(
        &self,
        job_id: &str,
        after: u64,
        through: u64,
    ) -> Result<Vec<super::jobs::JobEvent>> {
        self.read_job_events(
            "SELECT id,kind,payload,created_at FROM job_events WHERE job_id=?1 AND id>?2 AND id<=?3 ORDER BY id LIMIT 200",
            job_id,
            after,
            through,
        )
    }

    pub(crate) fn bot_trace_events_through(
        &self,
        job_id: &str,
        after: u64,
        through: u64,
    ) -> Result<Vec<super::jobs::JobEvent>> {
        self.read_job_events(
            "SELECT id,kind,payload,created_at FROM job_events WHERE job_id=?1 AND id>?2 AND id<=?3
              AND kind IN ('botModelCall','botToolStarted','botToolCompleted','botToolFinished','piTool',
                           'piPlan','inputRequested','botQuestionResult','piUsage','piStatus','acpConfiguration',
                           'agentDispatching','status','piPhase','finished')
              ORDER BY id LIMIT 200",
            job_id,
            after,
            through,
        )
    }

    fn read_job_events(
        &self,
        statement: &str,
        job_id: &str,
        after: u64,
        through: u64,
    ) -> Result<Vec<super::jobs::JobEvent>> {
        let mut statement = self.connection.prepare(statement).map_err(sql_error)?;
        let rows = statement
            .query_map(params![job_id, after as i64, through as i64], |row| {
                Ok((
                    row.get::<_, i64>(0)? as u64,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(sql_error)?;
        rows.map(|row| {
            let (id, kind, payload, created_at) = row.map_err(sql_error)?;
            Ok(super::jobs::JobEvent {
                id,
                job_id: job_id.into(),
                kind,
                payload: serde_json::from_str(&payload).map_err(|_| invalid("作业事件无效"))?,
                created_at,
            })
        })
        .collect()
    }
    pub(super) fn confirmed_write_events(&self, job_id: &str) -> Result<serde_json::Value> {
        let mut query = self
            .connection
            .prepare(
                "SELECT id,created_at,
                CASE kind WHEN 'agentFileWritten' THEN json_extract(payload,'$.projectId')
                    ELSE json_extract(payload,'$.item.projectId') END,
                CASE kind WHEN 'agentFileWritten' THEN json_extract(payload,'$.path')
                    ELSE json_extract(payload,'$.item.reviewPath') END,
                CASE kind WHEN 'agentFileWritten' THEN json_extract(payload,'$.afterDigest')
                    ELSE json_extract(payload,'$.item.afterDigest') END
            FROM job_events WHERE job_id=?1 AND (kind='agentFileWritten' OR
                (kind='item/completed' AND json_extract(payload,'$.item.type')='fileChange'))
            ORDER BY id DESC LIMIT 101",
            )
            .map_err(sql_error)?;
        let events = query
            .query_map([job_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(sql_error)?;
        let mut writes = Vec::new();
        for event in events {
            let (id, recorded_at, project, path, digest) = event.map_err(sql_error)?;
            let id = u64::try_from(id).map_err(|_| invalid("作业事件编号无效"))?;
            if let (Some(project), Some(path), Some(digest)) = (project, path, digest) {
                writes.push(serde_json::json!({
                    "eventId": id, "recordedAt": recorded_at,
                    "projectId": project, "path": path, "afterDigest": digest
                }));
            }
        }
        let truncated = writes.len() > 100;
        writes.truncate(100);
        writes.reverse();
        Ok(serde_json::json!({ "items": writes, "truncated": truncated }))
    }

    pub(crate) fn file_activity_events(
        &self,
        job_id: &str,
    ) -> Result<Vec<(String, serde_json::Value)>> {
        let mut query = self
            .connection
            .prepare(
                "SELECT kind,payload FROM job_events WHERE job_id=?1 AND (
                kind IN ('agentFileRead','agentFileWritten','agentFileWriteFailed')
                OR (kind='item/completed' AND json_extract(payload,'$.item.type')='fileChange')
                OR (kind='piTool' AND json_extract(payload,'$.status')='failed'
                    AND json_extract(payload,'$.operation') IN ('write','edit'))) ORDER BY id",
            )
            .map_err(sql_error)?;
        let rows = query
            .query_map([job_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(sql_error)?;
        rows.map(|row| {
            let (kind, payload) = row.map_err(sql_error)?;
            let payload = serde_json::from_str(&payload).map_err(|_| invalid("作业事件无效"))?;
            Ok((kind, payload))
        })
        .collect()
    }

    pub(crate) fn last_event_id(&self, job_id: &str) -> Result<u64> {
        self.connection
            .query_row(
                "SELECT COALESCE(MAX(id),0) FROM job_events WHERE job_id=?1",
                [job_id],
                |row| row.get::<_, i64>(0),
            )
            .map(|id| id as u64)
            .map_err(sql_error)
    }

    pub(crate) fn desktop_notification_cursor(&self) -> Result<u64> {
        self.connection
            .query_row("SELECT COALESCE(MAX(id),0) FROM job_events", [], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(sql_error)
            .and_then(|value| u64::try_from(value).map_err(|_| invalid("作业事件游标无效")))
    }

    pub(crate) fn desktop_notification_event_count(&self, through: u64) -> Result<u64> {
        let through = i64::try_from(through).map_err(|_| invalid("作业事件游标无效"))?;
        self.connection
            .query_row(
                "SELECT COUNT(*) FROM job_events WHERE id<=?1",
                [through],
                |row| row.get::<_, i64>(0),
            )
            .map_err(sql_error)
            .and_then(|value| u64::try_from(value).map_err(|_| invalid("作业事件数量无效")))
    }

    pub(crate) fn desktop_notification_pending_page(
        &self,
        baseline: u64,
        after: u64,
    ) -> Result<(Vec<DesktopPendingEvent>, bool)> {
        let baseline = i64::try_from(baseline).map_err(|_| invalid("作业事件游标无效"))?;
        let after = i64::try_from(after).map_err(|_| invalid("作业事件游标无效"))?;
        // Window functions reconstruct unresolved requests at the baseline.
        // Only IDs and a bounded title leave SQLite; request bodies stay in storage.
        let mut statement = self
            .connection
            .prepare(
                "WITH relevant AS (
                SELECT id, job_id, kind,
                       CASE WHEN json_type(payload,'$.requestId')='text'
                                 AND length(json_extract(payload,'$.requestId')) BETWEEN 1 AND 128
                            THEN json_extract(payload,'$.requestId') ELSE NULL END AS request_id
                FROM job_events
                WHERE id<=?1 AND kind IN ('inputRequested','inputResolved','finished')
             ), snapshot AS (
                SELECT id, job_id, kind, request_id,
                       MAX(id) OVER (PARTITION BY job_id,request_id) AS latest_request,
                       MAX(CASE WHEN kind='finished' THEN id ELSE 0 END)
                           OVER (PARTITION BY job_id) AS finished_at
                FROM relevant
             )
             SELECT s.id,s.job_id,s.request_id,
                    CASE WHEN json_type(j.payload,'$.title')='text'
                         THEN substr(json_extract(j.payload,'$.title'),1,120)
                         ELSE '工作台作业' END
             FROM snapshot s
             LEFT JOIN workbench_records j ON j.kind='job' AND j.id=s.job_id
             WHERE s.kind='inputRequested' AND s.request_id IS NOT NULL
                   AND s.id=s.latest_request AND s.id>s.finished_at AND s.id>?2
             ORDER BY s.id LIMIT 201",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map(params![baseline, after], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(sql_error)?;
        let mut events = Vec::new();
        for row in rows {
            let (id, job_id, request_id, title) = row.map_err(sql_error)?;
            if request_id.len() > 128 {
                return Err(invalid("作业输入标识无效"));
            }
            events.push(DesktopPendingEvent {
                event_id: u64::try_from(id).map_err(|_| invalid("作业事件游标无效"))?,
                job_id,
                request_id,
                title,
            });
        }
        let has_more = events.len() > 200;
        events.truncate(200);
        Ok((events, has_more))
    }

    pub(crate) fn desktop_notification_events(
        &self,
        after: u64,
    ) -> Result<(Vec<DesktopNotificationEvent>, bool)> {
        let after = i64::try_from(after).map_err(|_| invalid("作业事件游标无效"))?;
        // Extract only notification fields in SQLite. The event payload can contain
        // untrusted prompts, model text or tool output and is never returned here.
        let mut statement = self
            .connection
            .prepare(
                "SELECT e.id, e.job_id, e.kind,
                    CASE WHEN json_type(j.payload,'$.title')='text'
                         THEN substr(json_extract(j.payload,'$.title'),1,120)
                         ELSE '工作台作业' END,
                    CASE WHEN json_type(e.payload,'$.requestId')='text'
                              AND length(json_extract(e.payload,'$.requestId'))<=128
                         THEN json_extract(e.payload,'$.requestId') ELSE NULL END,
                    CASE WHEN json_type(e.payload,'$.status')='text'
                              AND length(json_extract(e.payload,'$.status'))<=64
                         THEN json_extract(e.payload,'$.status') ELSE NULL END
             FROM job_events e
             LEFT JOIN workbench_records j ON j.kind='job' AND j.id=e.job_id
             WHERE e.id>?1 AND e.kind IN ('inputRequested','finished')
             ORDER BY e.id LIMIT 201",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([after], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            })
            .map_err(sql_error)?;
        let mut events = Vec::new();
        for row in rows {
            let (id, job_id, kind, title, request_id, status) = row.map_err(sql_error)?;
            events.push(DesktopNotificationEvent {
                id: u64::try_from(id).map_err(|_| invalid("作业事件游标无效"))?,
                job_id,
                kind,
                title,
                request_id,
                status,
            });
        }
        let has_more = events.len() > 200;
        events.truncate(200);
        Ok((events, has_more))
    }

    /// Return only unresolved input identities; never expose their request bodies.
    pub(crate) fn desktop_notification_pending(&self, job_id: &str) -> Result<Vec<(u64, String)>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, kind,
                    CASE WHEN json_type(payload,'$.requestId')='text'
                         THEN json_extract(payload,'$.requestId') ELSE NULL END
             FROM job_events
             WHERE job_id=?1 AND kind IN ('inputRequested','inputResolved')
             ORDER BY id",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([job_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(sql_error)?;
        let mut pending = BTreeMap::new();
        for row in rows {
            let (id, kind, request_id) = row.map_err(sql_error)?;
            let Some(request_id) = request_id else {
                continue;
            };
            if request_id.is_empty() || request_id.len() > 128 {
                continue;
            }
            if kind == "inputRequested" {
                pending.insert(
                    request_id,
                    u64::try_from(id).map_err(|_| invalid("作业事件游标无效"))?,
                );
            } else {
                pending.remove(&request_id);
            }
        }
        let mut values = pending
            .into_iter()
            .map(|(request_id, id)| (id, request_id))
            .collect::<Vec<_>>();
        values.sort_by_key(|(id, _)| *id);
        Ok(values)
    }

    pub(crate) fn run_event(&self, job_id: &str) -> Result<Option<serde_json::Value>> {
        self.first_event_payload(job_id, "run")
    }

    pub(crate) fn ci_evidence(&self, job_id: &str) -> Result<Option<serde_json::Value>> {
        self.first_event_payload(job_id, "ciEvidence")
    }

    pub(super) fn continuation_tasks(
        &self,
        run_id: &str,
        job_id: &str,
        per_project_limit: usize,
    ) -> Result<Vec<serde_json::Value>> {
        let mut statement = self
            .connection
            .prepare(
                "WITH tasks AS (
                SELECT id, payload,
                    ROW_NUMBER() OVER (
                        PARTITION BY json_extract(payload, '$.localProjectTask.projectId')
                        ORDER BY json_extract(payload, '$.createdAt') DESC, id DESC
                    ) AS ordinal
                FROM workbench_records
                WHERE kind='job' AND json_extract(payload, '$.localProjectTask.runId')=?1
                    AND json_extract(payload, '$.localProjectTask.sourceJobId')=?2
                    AND json_extract(payload, '$.status') IN
                        ('completed','failed','canceled','interrupted','recoveryRequired')
             )
             SELECT json_object(
                    'jobId', id,
                    'projectId', json_extract(payload, '$.localProjectTask.projectId'),
                    'directory', json_extract(payload, '$.localProjectTask.directory'),
                    'action', json_extract(payload, '$.localProjectTask.action'),
                    'status', json_extract(payload, '$.status'),
                    'exitCode', json_extract(payload, '$.result.exitCode'),
                    'terminationSignal', json_extract(payload, '$.result.terminationSignal'),
                    'errorCode', json_extract(payload, '$.error.code'))
             FROM tasks WHERE ordinal<=?3
             ORDER BY json_extract(payload, '$.localProjectTask.projectId'), ordinal",
            )
            .map_err(sql_error)?;
        let per_project_limit =
            i64::try_from(per_project_limit).map_err(|_| invalid("本机作业限额无效"))?;
        let rows = statement
            .query_map(params![run_id, job_id, per_project_limit], |row| {
                row.get::<_, String>(0)
            })
            .map_err(sql_error)?;
        rows.map(|row| {
            serde_json::from_str(&row.map_err(sql_error)?)
                .map_err(|_| invalid("本机测试或构建结果无效"))
        })
        .collect()
    }

    pub(super) fn continuation_response_ids(
        &self,
        job_id: &str,
        limit: usize,
    ) -> Result<Vec<String>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT DISTINCT json_extract(payload, '$.responseId') AS response_id
             FROM job_events WHERE job_id=?1 AND kind='piQuestionResult'
                AND json_type(payload, '$.responseId')='text'
                AND length(json_extract(payload, '$.responseId')) BETWEEN 1 AND 128
             ORDER BY response_id LIMIT ?2",
            )
            .map_err(sql_error)?;
        let limit = i64::try_from(limit).map_err(|_| invalid("作业答复限额无效"))?;
        statement
            .query_map(params![job_id, limit], |row| row.get(0))
            .map_err(sql_error)?
            .map(|row| row.map_err(sql_error))
            .collect()
    }

    fn first_event_payload(&self, job_id: &str, kind: &str) -> Result<Option<serde_json::Value>> {
        let payload: Option<String> = self
            .connection
            .query_row(
                "SELECT payload FROM job_events WHERE job_id=?1 AND kind=?2 ORDER BY id LIMIT 1",
                [job_id, kind],
                |row| row.get(0),
            )
            .optional()
            .map_err(sql_error)?;
        payload
            .map(|value| serde_json::from_str(&value).map_err(|_| invalid("执行轮次记录无效")))
            .transpose()
    }
    pub(crate) fn agent_question_events(&self, job_id: &str) -> Result<Vec<super::jobs::JobEvent>> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id,kind,payload,created_at FROM job_events
             WHERE job_id=?1 AND kind IN ('inputRequested','inputResolved','piQuestionResult')
             ORDER BY id",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([job_id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(sql_error)?;
        rows.map(|row| {
            let (id, kind, payload, created_at) = row.map_err(sql_error)?;
            Ok(super::jobs::JobEvent {
                id: id as u64,
                job_id: job_id.into(),
                kind,
                payload: serde_json::from_str(&payload).map_err(|_| invalid("作业事件无效"))?,
                created_at,
            })
        })
        .collect()
    }
    pub(crate) fn has_events_after(&self, job_id: &str, after: u64) -> Result<bool> {
        self.connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM job_events WHERE job_id=?1 AND id>?2)",
                params![job_id, after as i64],
                |row| row.get(0),
            )
            .map_err(sql_error)
    }
    pub(crate) fn storage_usage(&self) -> Result<serde_json::Value> {
        let blobs: i64 = self
            .connection
            .query_row(
                "SELECT COALESCE(SUM(length(bytes)),0) FROM artifact_blobs",
                [],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        let records: i64 = self
            .connection
            .query_row(
                "SELECT COALESCE(SUM(length(payload)),0) FROM workbench_records",
                [],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        let events: i64 = self
            .connection
            .query_row(
                "SELECT COALESCE(SUM(length(payload)),0) FROM job_events",
                [],
                |r| r.get(0),
            )
            .map_err(sql_error)?;
        Ok(
            serde_json::json!({"schemaVersion":self.schema_version,"blobBytes":blobs,"recordBytes":records,"eventBytes":events}),
        )
    }
}
