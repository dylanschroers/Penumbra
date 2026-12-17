//! The synced `checks` table and `syncCheck` in
//! `packages/shared/src/validation/finances.ts`.

use rusqlite::types::Value as SqlValue;
use serde::Serialize;

use crate::sync::model::{Fields, SyncRow, datetime, one_of, string, sync_columns};

const STATUSES: [&str; 2] = ["done", "skipped"];

/// `stepKey`: a lowercase letter or digit, then up to 63 of those or `-`.
pub(super) fn step_key(fields: &Fields) -> Result<String, &'static str> {
    let id = string(fields, "id")?;
    let mut chars = id.chars();
    let valid = id.len() <= 64
        && chars
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if valid { Ok(id) } else { Err("Invalid step") }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCheck {
    pub id: String,
    pub user_id: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
}

impl SyncRow for SyncCheck {
    const TABLE: &'static str = "checks";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "status",
        "created_at",
        "updated_at",
        "deleted_at",
        "rev",
    ];

    fn id(&self) -> &str {
        &self.id
    }

    fn updated_at(&self) -> &str {
        &self.updated_at
    }

    fn rev(&self) -> Option<i64> {
        self.rev
    }

    fn from_sql(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            user_id: row.get(1)?,
            status: row.get(2)?,
            created_at: row.get(3)?,
            updated_at: row.get(4)?,
            deleted_at: row.get(5)?,
            rev: row.get(6)?,
        })
    }

    fn into_sql(self, rev: i64) -> Vec<SqlValue> {
        vec![
            self.id.into(),
            self.user_id.into(),
            self.status.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        let status = one_of(fields, "status", &STATUSES)?;
        let deleted_at = sync_columns(fields)?;
        Ok(Self {
            id: step_key(fields)?,
            user_id: string(fields, "userId")?,
            status,
            created_at: datetime(fields, "createdAt")?,
            updated_at: datetime(fields, "updatedAt")?,
            deleted_at,
            rev: None,
        })
    }
}
