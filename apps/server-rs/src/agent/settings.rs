//! The `lab_settings` key/value table shared by prompts and compute targets.

use rusqlite::OptionalExtension;

use crate::db::{Db, DbError};

pub async fn read(db: &Db, key: &'static str) -> Result<Option<String>, DbError> {
    db.call(move |connection| {
        connection
            .query_row(
                "SELECT value FROM lab_settings WHERE key = ?1",
                [key],
                |row| row.get(0),
            )
            .optional()
    })
    .await
}

pub async fn write(db: &Db, key: &'static str, value: String) -> Result<(), DbError> {
    db.call(move |connection| {
        connection
            .execute(
                "INSERT INTO lab_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
                [key, value.as_str()],
            )
            .map(|_| ())
    })
    .await
}

pub async fn drop(db: &Db, key: &'static str) -> Result<(), DbError> {
    db.call(move |connection| {
        connection
            .execute("DELETE FROM lab_settings WHERE key = ?1", [key])
            .map(|_| ())
    })
    .await
}
