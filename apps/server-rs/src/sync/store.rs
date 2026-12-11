//! The merge authority: last-write-wins and `rev` assignment (docs/SYNC.md).

use rusqlite::{OptionalExtension, TransactionBehavior, params_from_iter};

use crate::db::{Db, DbError};

use super::model::SyncRow;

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

fn select_since<T: SyncRow>() -> String {
    format!(
        "SELECT {} FROM {} WHERE rev > ?1 ORDER BY rev ASC",
        T::COLUMNS.join(", "),
        T::TABLE
    )
}

fn upsert<T: SyncRow>() -> String {
    let placeholders = (1..=T::COLUMNS.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    let updates = T::COLUMNS
        .iter()
        .skip(1)
        .map(|column| format!("{column} = excluded.{column}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "INSERT INTO {table} ({columns}) VALUES ({placeholders})
         ON CONFLICT(id) DO UPDATE SET {updates}",
        table = T::TABLE,
        columns = T::COLUMNS.join(", "),
    )
}

pub async fn pull<T: SyncRow>(db: &Db, since: f64) -> Result<Vec<T>, DbError> {
    db.call(move |connection| {
        let mut statement = connection.prepare_cached(&select_since::<T>())?;
        let rows = statement.query_map([since], T::from_sql)?;
        rows.collect()
    })
    .await
}

/// Applies rows in order, keeping a stored row only when strictly newer, and
/// returns the table's highest rev.
pub async fn push<T: SyncRow>(db: &Db, rows: Vec<T>) -> Result<i64, DbError> {
    db.call(move |connection| {
        let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut rev: i64 = transaction.query_row(
            &format!("SELECT COALESCE(MAX(rev), 0) FROM {}", T::TABLE),
            [],
            |row| row.get(0),
        )?;
        {
            let mut stored = transaction.prepare_cached(&format!(
                "SELECT updated_at FROM {} WHERE id = ?1",
                T::TABLE
            ))?;
            let mut write = transaction.prepare_cached(&upsert::<T>())?;
            for row in rows {
                let existing: Option<String> = stored
                    .query_row([row.id()], |found| found.get(0))
                    .optional()?;
                if existing.is_some_and(|updated_at| row.updated_at() < updated_at.as_str()) {
                    continue;
                }
                rev += 1;
                write.execute(params_from_iter(row.into_sql(rev)))?;
            }
        }
        transaction.commit()?;
        Ok(rev)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::model::SyncTask;

    #[test]
    fn builds_the_task_statements() {
        assert_eq!(
            select_since::<SyncTask>(),
            "SELECT id, user_id, title, notes, priority, status, due_at, created_at, \
             updated_at, deleted_at, rev FROM tasks WHERE rev > ?1 ORDER BY rev ASC"
        );
        let upsert = upsert::<SyncTask>();
        assert!(upsert.contains("VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)"));
        assert!(upsert.contains("SET user_id = excluded.user_id,"));
        assert!(upsert.ends_with("rev = excluded.rev"));
        assert!(!upsert.contains("id = excluded.id,"));
    }
}
