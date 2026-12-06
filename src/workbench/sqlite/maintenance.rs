use super::*;
use crate::{
    cancel::Cancellation,
    workbench::{
        jobs::JobEvent,
        storage_maintenance::{Preview, Removal, Scope, expired_preview},
    },
};
use sha2::{Digest, Sha256};

const OLD_LOGS: &str = "
    FROM main.job_events AS event
    JOIN main.workbench_records AS job ON job.kind='job' AND job.id=event.job_id
    WHERE json_extract(job.payload,'$.status') IN ('completed','failed','canceled','interrupted')
      AND julianday(json_extract(job.payload,'$.updatedAt')) < julianday(?1)
      AND event.kind IN ('item/commandExecution/outputDelta','item/piReasoning/delta')";

const REFERENCE_TABLES: &[&str] = &[
    "workbench_records",
    "projects",
    "specs",
    "tasks",
    "stage_records",
    "saved_views",
    "question_responses",
    "confirmations",
    "history",
];

fn bytes(connection: &Connection) -> Result<(u64, u64)> {
    let size = scalar(connection, "PRAGMA page_size")? as u64;
    Ok((
        size * scalar(connection, "PRAGMA page_count")? as u64,
        size * scalar(connection, "PRAGMA freelist_count")? as u64,
    ))
}

fn protect_references(connection: &Connection, table: &str, predicate: &str) -> Result<()> {
    connection
        .execute_batch(&format!(
            "DELETE FROM temp.maintenance_keys WHERE (kind, key) IN (
                SELECT candidate.kind, candidate.key
                FROM main.{table} AS source CROSS JOIN json_tree(source.payload) AS field
                JOIN temp.maintenance_keys AS candidate
                  ON (field.type='text' AND field.atom=candidate.key) OR field.key=candidate.key
                WHERE {predicate}
            )"
        ))
        .map_err(sql_error)
}

pub(super) fn select_project_blobs(
    connection: &Connection,
    effects: &CommitEffects,
) -> Result<bool> {
    if scalar(
        connection,
        "SELECT EXISTS(SELECT 1 FROM main.artifact_blobs)",
    )? == 0
    {
        return Ok(false);
    }
    create_key_table(connection)?;
    // Select candidates only from records affected by this deletion. Other orphaned
    // blobs are handled by the storage maintenance screen.
    let statement = |table: &str, predicate: &str| {
        format!(
            "INSERT OR IGNORE INTO temp.maintenance_keys(kind, key, bytes)
             SELECT 'blob', blob.sha256, 0
             FROM main.{table} AS source CROSS JOIN json_tree(source.payload) AS field
             JOIN main.artifact_blobs AS blob
               ON blob.sha256=field.atom OR blob.sha256=field.key
             WHERE {predicate}"
        )
    };
    let mut records = connection
        .prepare(&statement(
            "workbench_records",
            "source.kind=?1 AND source.id=?2",
        ))
        .map_err(sql_error)?;
    let mut events = connection
        .prepare(&statement("job_events", "source.job_id=?1"))
        .map_err(sql_error)?;
    for write in &effects.records {
        // Updated shared records can also lose a reference when the project is detached.
        records
            .execute(params![write.kind, write.id])
            .map_err(sql_error)?;
        if write.kind == "job" && write.payload.is_none() {
            events.execute([&write.id]).map_err(sql_error)?;
        }
    }
    Ok(true)
}

pub(super) fn remove_project_blobs(connection: &Connection) -> Result<()> {
    if scalar(
        connection,
        "SELECT EXISTS(SELECT 1 FROM temp.maintenance_keys)",
    )? != 0
    {
        connection
            .execute("DELETE FROM temp.maintenance_keys WHERE key IN (SELECT id FROM main.workbench_records)", [])
            .map_err(sql_error)?;
        for table in REFERENCE_TABLES.iter().copied().chain(["job_events"]) {
            if scalar(
                connection,
                "SELECT EXISTS(SELECT 1 FROM temp.maintenance_keys)",
            )? == 0
            {
                break;
            }
            protect_references(connection, table, "1")?;
        }
        connection
            .execute("DELETE FROM main.artifact_blobs WHERE sha256 IN (SELECT key FROM temp.maintenance_keys)", [])
            .map_err(sql_error)?;
    }
    connection
        .execute_batch("DROP TABLE temp.maintenance_keys")
        .map_err(sql_error)
}

fn create_key_table(connection: &Connection) -> Result<()> {
    connection
        .execute_batch(
            "CREATE TEMP TABLE maintenance_keys (
                kind TEXT NOT NULL, key TEXT NOT NULL, bytes INTEGER NOT NULL,
                PRIMARY KEY(kind, key)
             ) WITHOUT ROWID;",
        )
        .map_err(sql_error)
}

fn collect_garbage(connection: &Connection, cancel: &Cancellation) -> Result<()> {
    connection
        .execute_batch(
            "INSERT INTO temp.maintenance_keys(kind, key, bytes)
                SELECT DISTINCT 'job', event.job_id, 0 FROM main.job_events AS event
                WHERE NOT EXISTS(
                    SELECT 1 FROM main.workbench_records WHERE kind='job' AND id=event.job_id);
             INSERT INTO temp.maintenance_keys(kind, key, bytes)
                SELECT 'blob', sha256, length(bytes) FROM main.artifact_blobs;
             DELETE FROM temp.maintenance_keys
                WHERE key IN (SELECT id FROM main.workbench_records);",
        )
        .map_err(sql_error)?;

    if scalar(connection, "SELECT COUNT(*) FROM temp.maintenance_keys")? == 0 {
        return Ok(());
    }

    // All durable byte descriptors and retained dependency metadata are
    // structured JSON. Protect unknown keys and strings in older records too.
    for table in REFERENCE_TABLES {
        cancel.check()?;
        protect_references(connection, table, "1")?;
    }
    if scalar(
        connection,
        "SELECT COUNT(*) FROM temp.maintenance_keys WHERE kind='job'",
    )? != 0
    {
        cancel.check()?;
        // An event can refer to its own job. That is not an external owner.
        protect_references(
            connection,
            "job_events",
            "candidate.kind='job' AND candidate.key<>source.job_id",
        )?;
        connection
            .execute_batch(
                "INSERT INTO temp.maintenance_events(id, job_id, bytes)
                    SELECT event.id, event.job_id, length(CAST(event.payload AS BLOB))
                    FROM temp.maintenance_keys AS candidate
                    JOIN main.job_events AS event ON event.job_id=candidate.key
                    WHERE candidate.kind='job';
                 DELETE FROM temp.maintenance_keys WHERE kind='job';",
            )
            .map_err(sql_error)?;
    }
    if scalar(connection, "SELECT COUNT(*) FROM temp.maintenance_keys")? != 0 {
        cancel.check()?;
        protect_references(
            connection,
            "job_events",
            "NOT EXISTS(SELECT 1 FROM temp.maintenance_events WHERE id=source.id)",
        )?;
    }
    Ok(())
}

fn select(
    connection: &Connection,
    identity: &DatabaseIdentity,
    scope: &Scope,
    cancel: &Cancellation,
) -> Result<Preview> {
    cancel.check()?;
    create_key_table(connection)?;
    connection
        .execute_batch(
            "CREATE TEMP TABLE maintenance_events (
                id INTEGER PRIMARY KEY, job_id TEXT NOT NULL, bytes INTEGER NOT NULL
             );",
        )
        .map_err(sql_error)?;
    if let Some(before) = scope.cutoff() {
        connection
            .execute(
                &format!(
                    "INSERT INTO temp.maintenance_events(id, job_id, bytes)
                     SELECT event.id, event.job_id, length(CAST(event.payload AS BLOB)) {OLD_LOGS}"
                ),
                [before],
            )
            .map_err(sql_error)?;
    } else {
        collect_garbage(connection, cancel)?;
    }

    let mut digest = Sha256::new();
    digest.update(b"yss-storage-maintenance-v1\0");
    digest.update(identity.id.as_bytes());
    digest.update(scope.cutoff().unwrap_or("reclaim"));
    let mut count_events = 0_u64;
    let mut event_bytes = 0_u64;
    let mut events = connection
        .prepare("SELECT id, job_id, bytes FROM temp.maintenance_events ORDER BY id")
        .map_err(sql_error)?;
    let mut rows = events.query([]).map_err(sql_error)?;
    while let Some(row) = rows.next().map_err(sql_error)? {
        cancel.check()?;
        let id: i64 = row.get(0).map_err(sql_error)?;
        let job: String = row.get(1).map_err(sql_error)?;
        let size = row.get::<_, i64>(2).map_err(sql_error)? as u64;
        digest.update(b"event\0");
        digest.update(id.to_le_bytes());
        digest.update((job.len() as u64).to_le_bytes());
        digest.update(job.as_bytes());
        digest.update(size.to_le_bytes());
        count_events += 1;
        event_bytes += size;
    }

    let mut count_blobs = 0_u64;
    let mut blob_bytes = 0_u64;
    let mut blobs = connection
        .prepare("SELECT key, bytes FROM temp.maintenance_keys WHERE kind='blob' ORDER BY key")
        .map_err(sql_error)?;
    let mut rows = blobs.query([]).map_err(sql_error)?;
    while let Some(row) = rows.next().map_err(sql_error)? {
        cancel.check()?;
        let key: String = row.get(0).map_err(sql_error)?;
        let size = row.get::<_, i64>(1).map_err(sql_error)? as u64;
        digest.update(b"blob\0");
        digest.update((key.len() as u64).to_le_bytes());
        digest.update(key.as_bytes());
        digest.update(size.to_le_bytes());
        count_blobs += 1;
        blob_bytes += size;
    }

    let (database_bytes, free_page_bytes) = bytes(connection)?;
    Ok(Preview {
        preview_digest: format!("{:x}", digest.finalize()),
        database_bytes,
        free_page_bytes,
        jobs: scalar(
            connection,
            "SELECT COUNT(DISTINCT job_id) FROM temp.maintenance_events",
        )? as u64,
        events: count_events,
        event_bytes,
        blobs: count_blobs,
        blob_bytes,
    })
}

fn forget_selection(connection: &Connection) -> Result<()> {
    connection
        .execute_batch("DROP TABLE temp.maintenance_events; DROP TABLE temp.maintenance_keys")
        .map_err(sql_error)
}

fn storage_changed() -> YssError {
    YssError::new(
        ErrorCode::ConcurrentChange,
        "数据库已改变，请重启工作台后核对存储",
    )
}

fn verify_connection(
    connection: &Connection,
    identity: &DatabaseIdentity,
    revision: u64,
    data_version: i64,
) -> Result<()> {
    let (actual, actual_revision) = metadata(connection)?;
    if actual != *identity
        || actual_revision != revision
        || scalar(connection, "PRAGMA data_version")? != data_version
    {
        return Err(storage_changed());
    }
    Ok(())
}

impl Database {
    pub(in crate::workbench) fn maintenance_preview(
        &mut self,
        root: &Root,
        marker: &FileSnapshot,
        revision: u64,
        scope: &Scope,
        cancel: &Cancellation,
    ) -> Result<Preview> {
        self.revalidate(root)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        let transaction = self.connection.transaction().map_err(sql_error)?;
        verify_connection(&transaction, &self.identity, revision, self.data_version)?;
        let plan = select(&transaction, &self.identity, scope, cancel)?;
        forget_selection(&transaction)?;
        transaction.commit().map_err(sql_error)?;
        self.revalidate(root)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        verify_connection(
            &self.connection,
            &self.identity,
            revision,
            self.data_version,
        )?;
        Ok(plan)
    }

    pub(in crate::workbench) fn maintenance_archive_batch(
        &self,
        cutoff: &str,
        after: u64,
    ) -> Result<Vec<JobEvent>> {
        let mut query = self
            .connection
            .prepare(&format!(
            "SELECT event.id, event.job_id, event.kind, event.payload, event.created_at {OLD_LOGS}
             AND event.id>?2 ORDER BY event.id LIMIT 128"
        ))
            .map_err(sql_error)?;
        let after = i64::try_from(after).map_err(|_| invalid("日志归档游标无效"))?;
        let mut rows = query.query(params![cutoff, after]).map_err(sql_error)?;
        let mut events = Vec::new();
        let mut bytes = 0_usize;
        while let Some(row) = rows.next().map_err(sql_error)? {
            let payload: String = row.get(3).map_err(sql_error)?;
            bytes = bytes.saturating_add(payload.len());
            events.push(JobEvent {
                id: u64::try_from(row.get::<_, i64>(0).map_err(sql_error)?)
                    .map_err(|_| invalid("日志归档事件编号无效"))?,
                job_id: row.get(1).map_err(sql_error)?,
                kind: row.get(2).map_err(sql_error)?,
                payload: serde_json::from_str(&payload).map_err(|_| invalid("归档日志格式无效"))?,
                created_at: row.get(4).map_err(sql_error)?,
            });
            if bytes >= 1024 * 1024 {
                break;
            }
        }
        Ok(events)
    }

    pub(in crate::workbench) fn maintenance_remove(
        &mut self,
        root: &Root,
        marker: &FileSnapshot,
        revision: u64,
        removal: Removal<'_>,
        cancel: &Cancellation,
    ) -> Result<Preview> {
        let result = self.remove_selected(root, marker, revision, removal, cancel);
        if result.is_err() && !self.connection.is_autocommit() {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "清理事务的回滚结果待核对，请重启工作台",
            ));
        }
        result
    }

    fn remove_selected(
        &mut self,
        root: &Root,
        marker: &FileSnapshot,
        revision: u64,
        removal: Removal<'_>,
        cancel: &Cancellation,
    ) -> Result<Preview> {
        let Removal {
            scope,
            expected,
            archive,
        } = removal;
        self.revalidate(root)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql_error)?;
        verify_connection(&transaction, &self.identity, revision, self.data_version)?;
        let plan = select(&transaction, &self.identity, scope, cancel)?;
        if plan.preview_digest != expected.as_str() {
            return Err(expired_preview());
        }
        cancel.check()?;
        if let Some(archive) = &archive {
            let (path, sha256) = archive.file();
            let path = path.to_str().ok_or_else(|| invalid("归档路径不是 UTF-8"))?;
            transaction
                .execute(
                    "INSERT INTO job_events(job_id,kind,payload,created_at)
                     SELECT job_id, 'storageLogsArchived',
                            json_object('path',?1,'sha256',?2,'events',COUNT(*),
                                        'message','已归档 ' || COUNT(*) || ' 条日志明细 · ' || ?1), ?3
                     FROM temp.maintenance_events GROUP BY job_id ORDER BY job_id",
                    params![path, sha256, super::super::sources::now()],
                )
                .map_err(sql_error)?;
        } else if scope.cutoff().is_some() {
            return Err(invalid("归档尚未保存，无法移除日志"));
        }
        transaction
            .execute_batch(
                "DELETE FROM main.job_events WHERE id IN (SELECT id FROM temp.maintenance_events);
             DELETE FROM main.artifact_blobs
                WHERE sha256 IN (SELECT key FROM temp.maintenance_keys WHERE kind='blob');",
            )
            .map_err(sql_error)?;
        forget_selection(&transaction)?;
        cancel.check()?;
        revalidate_file(root, &self.name, &self.file_identity)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        if let Some(archive) = &archive {
            archive.revalidate()?;
        }
        if let Err(error) = transaction.commit() {
            let error = sql_error(error);
            if error.code == ErrorCode::Locked && self.connection.is_autocommit() {
                return Err(error);
            }
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "清理事务提交结果待核对，请重启工作台",
            ));
        }
        self.verify_after_maintenance(root, marker, revision)?;
        Ok(plan)
    }

    pub(in crate::workbench) fn maintenance_database_bytes(&self) -> Result<u64> {
        Ok(bytes(&self.connection)?.0)
    }

    pub(in crate::workbench) fn maintenance_compact(
        &self,
        root: &Root,
        marker: &FileSnapshot,
        revision: u64,
    ) -> Result<u64> {
        self.revalidate(root)?;
        storage_migration::revalidate_active_snapshot(root, marker)?;
        verify_connection(
            &self.connection,
            &self.identity,
            revision,
            self.data_version,
        )?;
        let compacted = self.connection.execute_batch("VACUUM").map_err(sql_error);
        self.verify_after_maintenance(root, marker, revision)?;
        compacted?;
        if !check_schema(&self.connection).is_ok_and(|version| version == self.schema_version) {
            return Err(YssError::new(
                ErrorCode::RecoveryRequired,
                "压缩后的数据库结构待核对，请重启工作台",
            ));
        }
        Ok(bytes(&self.connection)?.0)
    }

    fn verify_after_maintenance(
        &self,
        root: &Root,
        marker: &FileSnapshot,
        revision: u64,
    ) -> Result<()> {
        let verified = self
            .revalidate(root)
            .and_then(|()| storage_migration::revalidate_active_snapshot(root, marker))
            .and_then(|()| {
                verify_connection(
                    &self.connection,
                    &self.identity,
                    revision,
                    self.data_version,
                )
            });
        verified.map_err(|_| {
            YssError::new(
                ErrorCode::RecoveryRequired,
                "维护后的数据库身份待核对，请重启工作台",
            )
        })
    }
}
