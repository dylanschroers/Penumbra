//! The sync wire format and the push schemas from `packages/shared`.

use rusqlite::types::Value as SqlValue;
use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::{clock::is_zod_datetime, http::body::ParsedBody, js};

/// A table synced with `/sync/<TABLE>`. Adding one is an impl of this and a
/// route (docs/SYNC.md → Adding a table).
pub trait SyncRow: Serialize + Send + Sized + 'static {
    const TABLE: &'static str;
    /// In bind order, ending with `rev`; the first is `id`.
    const COLUMNS: &'static [&'static str];

    fn id(&self) -> &str;
    fn updated_at(&self) -> &str;
    fn rev(&self) -> Option<i64>;
    /// Reads `COLUMNS` in order.
    fn from_sql(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self>;
    /// Values for `COLUMNS` in order, with `rev` last.
    fn into_sql(self, rev: i64) -> Vec<SqlValue>;
    /// One row of a push body, as the shared zod schema checks it.
    fn parse(fields: &Fields) -> Result<Self, &'static str>;
}

const TITLE_MAX: usize = 200;
const NOTES_MAX: usize = 10_000;
const PRIORITIES: [&str; 3] = ["low", "medium", "high"];
const STATUSES: [&str; 3] = ["todo", "doing", "done"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTask {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub notes: Option<String>,
    pub priority: String,
    pub status: String,
    pub due_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
}

impl SyncRow for SyncTask {
    const TABLE: &'static str = "tasks";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "title",
        "notes",
        "priority",
        "status",
        "due_at",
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

    fn into_sql(self, rev: i64) -> Vec<SqlValue> {
        vec![
            self.id.into(),
            self.user_id.into(),
            self.title.into(),
            self.notes.into(),
            self.priority.into(),
            self.status.into(),
            self.due_at.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        parse_task(fields)
    }
}

/// Validates a whole push. One bad row rejects the batch, as zod does.
pub fn parse_push<T: SyncRow>(body: &ParsedBody) -> Result<Vec<T>, Value> {
    let ParsedBody::Json(Value::Object(root)) = body else {
        return Err(issue("Expected object"));
    };
    let Some(Value::Array(rows)) = root.get("rows") else {
        return Err(field_issue("rows", "Expected array"));
    };
    rows.iter()
        .map(|row| match row {
            Value::Object(fields) => {
                T::parse(fields).map_err(|message| field_issue("rows", message))
            }
            _ => Err(field_issue("rows", "Expected object")),
        })
        .collect()
}

fn issue(message: &str) -> Value {
    json!({ "formErrors": [message], "fieldErrors": {} })
}

fn field_issue(field: &str, message: &str) -> Value {
    json!({ "formErrors": [], "fieldErrors": { field: [message] } })
}

pub type Fields = Map<String, Value>;

fn parse_task(fields: &Fields) -> Result<SyncTask, &'static str> {
    let title = string(fields, "title")?;
    if !(1..=TITLE_MAX).contains(&js::utf16_len(&title)) {
        return Err("Invalid title");
    }
    let notes = nullish(fields, "notes")?;
    if notes
        .as_deref()
        .is_some_and(|notes| js::utf16_len(notes) > NOTES_MAX)
    {
        return Err("Invalid notes");
    }
    let priority = match fields.get("priority") {
        None => "medium".to_owned(),
        Some(_) => one_of(fields, "priority", &PRIORITIES)?,
    };
    let due_at = nullish(fields, "dueAt")?;
    if due_at.as_deref().is_some_and(|due| !is_zod_datetime(due)) {
        return Err("Invalid dueAt");
    }
    let deleted_at = sync_columns(fields)?;
    Ok(SyncTask {
        id: string(fields, "id")?,
        user_id: string(fields, "userId")?,
        title,
        notes,
        priority,
        status: one_of(fields, "status", &STATUSES)?,
        due_at,
        created_at: datetime(fields, "createdAt")?,
        updated_at: datetime(fields, "updatedAt")?,
        deleted_at,
        rev: None,
    })
}

/// `deletedAt` and `rev`, which every synced row carries. Returns `deletedAt`;
/// the client's `rev` is checked and dropped, since the server assigns it.
pub fn sync_columns(fields: &Fields) -> Result<Option<String>, &'static str> {
    let deleted_at = match fields.get("deletedAt") {
        Some(Value::Null) => None,
        Some(Value::String(text)) if is_zod_datetime(text) => Some(text.clone()),
        _ => return Err("Invalid deletedAt"),
    };
    match fields.get("rev") {
        Some(Value::Null) => {}
        Some(Value::Number(number)) if is_integer(number) => {}
        _ => return Err("Invalid rev"),
    }
    Ok(deleted_at)
}

pub fn string(fields: &Fields, key: &'static str) -> Result<String, &'static str> {
    match fields.get(key) {
        Some(Value::String(text)) => Ok(text.clone()),
        _ => Err("Expected string"),
    }
}

pub fn nullish(fields: &Fields, key: &'static str) -> Result<Option<String>, &'static str> {
    match fields.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err("Expected string"),
    }
}

pub fn one_of(
    fields: &Fields,
    key: &'static str,
    allowed: &[&str],
) -> Result<String, &'static str> {
    let value = string(fields, key)?;
    if allowed.contains(&value.as_str()) {
        Ok(value)
    } else {
        Err("Invalid enum value")
    }
}

pub fn datetime(fields: &Fields, key: &'static str) -> Result<String, &'static str> {
    let value = string(fields, key)?;
    if is_zod_datetime(&value) {
        Ok(value)
    } else {
        Err("Invalid datetime")
    }
}

/// `z.number().int()`: any finite JSON number with no fractional part.
#[must_use]
pub fn is_integer(number: &serde_json::Number) -> bool {
    number.is_i64()
        || number.is_u64()
        || number
            .as_f64()
            .is_some_and(|value| value.is_finite() && value.fract() == 0.0)
}
