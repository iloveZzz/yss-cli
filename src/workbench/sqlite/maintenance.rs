use super::*;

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
            .execute(
                "DELETE FROM temp.maintenance_keys WHERE key IN (SELECT id FROM main.workbench_records)",
                [],
            )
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
            .execute(
                "DELETE FROM main.artifact_blobs WHERE sha256 IN (SELECT key FROM temp.maintenance_keys)",
                [],
            )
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
            )",
        )
        .map_err(sql_error)
}
