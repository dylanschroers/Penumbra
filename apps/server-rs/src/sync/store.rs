//! The merge authority: last-write-wins and `rev` assignment (docs/SYNC.md).

use rusqlite::{OptionalExtension, TransactionBehavior, params};

use crate::db::{Db, DbError};

use super::model::SyncTask;

const SELECT_SINCE: &str = "
SELECT id, user_id, title, notes, priority, status, due_at, created_at,
       updated_at, deleted_at, rev
FROM tasks WHERE rev > ?1 ORDER BY rev ASC";

const UPSERT: &str = "
INSERT INTO tasks
  (id, user_id, title, notes, priority, status, due_at,
   created_at, updated_at, deleted_at, rev)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
ON CONFLICT(id) DO UPDATE SET
  user_id = excluded.user_id, title = excluded.title, notes = excluded.notes,
  priority = excluded.priority, status = excluded.status,
  due_at = excluded.due_at, created_at = excluded.created_at,
  updated_at = excluded.updated_at, deleted_at = excluded.deleted_at,
  rev = excluded.rev";

/// The database's identity. A restored backup keeps it; a new file gets one.
pub async fn instance_id(db: &Db) -> Result<String, DbError> {
    db.call(|connection| {
        let existing: Option<String> = connection
            .query_row(
                "SELECT value FROM meta WHERE key = 'instance_id'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            return Ok(id);
        }
        let id = uuid::Uuid::new_v4().to_string();
        connection.execute(
            "INSERT INTO meta (key, value) VALUES ('instance_id', ?1)",
            [&id],
        )?;
        Ok(id)
    })
    .await
}

pub async fn pull(db: &Db, since: f64) -> Result<Vec<SyncTask>, DbError> {
    db.call(move |connection| {
        let mut statement = connection.prepare_cached(SELECT_SINCE)?;
        let rows = statement.query_map([since], |row| {
            Ok(SyncTask {
                id: row.get(0)?,
                user_id: row.get(1)?,
                title: row.get(2)?,
                notes: row.get(3)?,
                priority: row.get(4)?,
                status: row.get(5)?,
                due_at: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
                deleted_at: row.get(9)?,
                rev: row.get(10)?,
            })
        })?;
        rows.collect()
    })
    .await
}

/// Applies rows in order, keeping a stored row only when strictly newer, and
/// returns the highest rev.
pub async fn push(db: &Db, rows: Vec<SyncTask>) -> Result<i64, DbError> {
    db.call(move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut rev: i64 =
            transaction.query_row("SELECT COALESCE(MAX(rev), 0) FROM tasks", [], |row| {
                row.get(0)
            })?;
        {
            let mut stored =
                transaction.prepare_cached("SELECT updated_at FROM tasks WHERE id = ?1")?;
            let mut upsert = transaction.prepare_cached(UPSERT)?;
            for row in rows {
                let existing: Option<String> = stored
                    .query_row([&row.id], |found| found.get(0))
                    .optional()?;
                if existing.is_some_and(|updated_at| row.updated_at < updated_at) {
                    continue;
                }
                rev += 1;
                upsert.execute(params![
                    row.id,
                    row.user_id,
                    row.title,
                    row.notes,
                    row.priority,
                    row.status,
                    row.due_at,
                    row.created_at,
                    row.updated_at,
                    row.deleted_at,
                    rev,
                ])?;
            }
        }
        transaction.commit()?;
        Ok(rev)
    })
    .await
}
