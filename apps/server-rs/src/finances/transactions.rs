//! The synced `transactions` table and the `syncTransaction` schema from
//! `packages/shared` (docs/FINANCES.md, slice 2).

use rusqlite::types::Value as SqlValue;
use serde::Serialize;

use super::fields::{date, integer, label, notes, text};
use crate::sync::model::{Fields, SyncRow, datetime, string, sync_columns};

/// `AMOUNT_CENTS_MAX` in `packages/shared`.
pub const AMOUNT_CENTS_MAX: i64 = 1_000_000_000;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTransaction {
    pub id: String,
    pub user_id: String,
    pub date: String,
    pub amount_cents: i64,
    pub payee: String,
    pub category: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
}

impl SyncRow for SyncTransaction {
    const TABLE: &'static str = "transactions";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "date",
        "amount_cents",
        "payee",
        "category",
        "notes",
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
            date: row.get(2)?,
            amount_cents: row.get(3)?,
            payee: row.get(4)?,
            category: row.get(5)?,
            notes: row.get(6)?,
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
            self.date.into(),
            self.amount_cents.into(),
            self.payee.into(),
            self.category.into(),
            self.notes.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        let date = date(fields, "date")?;
        let amount_cents = integer(fields, "amountCents", -AMOUNT_CENTS_MAX, AMOUNT_CENTS_MAX)?;
        if amount_cents == 0 {
            return Err("Invalid amount");
        }
        let payee = text(fields, "payee", 1, 200)?;
        let category = label(fields, "category", 100)?;
        let notes = notes(fields)?;
        let deleted_at = sync_columns(fields)?;
        Ok(Self {
            id: string(fields, "id")?,
            user_id: string(fields, "userId")?,
            date,
            amount_cents,
            payee,
            category,
            notes,
            created_at: datetime(fields, "createdAt")?,
            updated_at: datetime(fields, "updatedAt")?,
            deleted_at,
            rev: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn fields(value: &Value) -> Fields {
        value.as_object().unwrap().clone()
    }

    fn row() -> Value {
        json!({
            "id": "t1",
            "userId": "local",
            "date": "2026-02-28",
            "amountCents": -1250,
            "payee": "Grocery store",
            "category": "Groceries",
            "notes": null,
            "createdAt": "2026-02-28T12:00:00.000Z",
            "updatedAt": "2026-02-28T12:00:00.000Z",
            "deletedAt": null,
            "rev": null,
        })
    }

    #[test]
    fn parses_a_valid_row() {
        let parsed = SyncTransaction::parse(&fields(&row())).unwrap();
        assert_eq!(parsed.amount_cents, -1250);
        assert_eq!(parsed.category, "Groceries");
        assert_eq!(parsed.rev, None);
    }

    #[test]
    fn defaults_a_missing_category() {
        let mut value = row();
        value.as_object_mut().unwrap().remove("category");
        assert_eq!(
            SyncTransaction::parse(&fields(&value)).unwrap().category,
            ""
        );
    }

    #[test]
    fn accepts_a_whole_float_amount() {
        let mut value = row();
        value["amountCents"] = json!(500.0);
        assert_eq!(
            SyncTransaction::parse(&fields(&value))
                .unwrap()
                .amount_cents,
            500
        );
    }

    #[test]
    fn rejects_bad_amounts() {
        for amount in [
            json!(0),
            json!(1.5),
            json!("12"),
            json!(1_000_000_001),
            json!(-1e300),
        ] {
            let mut value = row();
            value["amountCents"] = amount.clone();
            assert!(SyncTransaction::parse(&fields(&value)).is_err(), "{amount}");
        }
    }

    #[test]
    fn rejects_an_empty_payee() {
        let mut value = row();
        value["payee"] = json!("");
        assert!(SyncTransaction::parse(&fields(&value)).is_err());
    }
}
