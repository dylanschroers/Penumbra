//! Server-side task writes for the agent's tools. Every write goes through
//! the sync push, the only path that assigns revs (docs/SYNC.md).

use std::sync::Arc;

use rusqlite::OptionalExtension;

use crate::{
    clock::{Clock, iso_from_ms, next_updated_at},
    db::{Db, DbError},
};

use super::{model::SyncTask, store};

const COLUMNS: &str =
    "id, user_id, title, notes, priority, status, due_at, created_at, updated_at, deleted_at, rev";
/// Shared with the clients, which stamp the same owner until auth scopes rows.
const LOCAL_USER_ID: &str = "local";

fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SyncTask> {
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
}

#[derive(Clone)]
pub struct AgentTasks {
    db: Db,
    clock: Arc<dyn Clock>,
}

impl std::fmt::Debug for AgentTasks {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("AgentTasks").finish_non_exhaustive()
    }
}

pub struct NewTask {
    pub title: String,
    pub priority: String,
    pub due_at: Option<String>,
    pub notes: Option<String>,
}

impl AgentTasks {
    #[must_use]
    pub fn new(db: Db, clock: Arc<dyn Clock>) -> Self {
        Self { db, clock }
    }

    /// Live tasks, newest first.
    pub async fn list(&self) -> Result<Vec<SyncTask>, DbError> {
        self.db
            .call(|connection| {
                let mut statement = connection.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM tasks WHERE deleted_at IS NULL ORDER BY created_at DESC"
                ))?;
                let rows = statement.query_map([], from_row)?;
                rows.collect()
            })
            .await
    }

    async fn live(&self, id: String) -> Result<Option<SyncTask>, DbError> {
        self.db
            .call(move |connection| {
                connection
                    .query_row(
                        &format!(
                            "SELECT {COLUMNS} FROM tasks WHERE id = ?1 AND deleted_at IS NULL"
                        ),
                        [id],
                        from_row,
                    )
                    .optional()
            })
            .await
    }

    async fn commit(&self, row: SyncTask) -> Result<Option<SyncTask>, DbError> {
        let id = row.id.clone();
        store::push(&self.db, vec![row]).await?;
        self.live(id).await
    }

    pub async fn create(&self, task: NewTask) -> Result<Option<SyncTask>, DbError> {
        let now = iso_from_ms(self.clock.now_ms());
        self.commit(SyncTask {
            id: uuid::Uuid::new_v4().to_string(),
            user_id: LOCAL_USER_ID.to_owned(),
            title: task.title,
            notes: task.notes,
            priority: task.priority,
            status: "todo".to_owned(),
            due_at: task.due_at,
            created_at: now.clone(),
            updated_at: now,
            deleted_at: None,
            rev: None,
        })
        .await
    }

    pub async fn set_status(&self, id: &str, status: &str) -> Result<(), DbError> {
        if let Some(mut current) = self.live(id.to_owned()).await? {
            current.updated_at = next_updated_at(&current.updated_at, self.clock.now_ms());
            current.status = status.to_owned();
            self.commit(current).await?;
        }
        Ok(())
    }

    pub async fn delete(&self, id: &str) -> Result<(), DbError> {
        if let Some(mut current) = self.live(id.to_owned()).await? {
            let stamp = next_updated_at(&current.updated_at, self.clock.now_ms());
            current.deleted_at = Some(stamp.clone());
            current.updated_at = stamp;
            self.commit(current).await?;
        }
        Ok(())
    }
}
