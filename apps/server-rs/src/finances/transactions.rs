//! The synced `transactions` table and the `syncTransaction` schema from
//! `packages/shared` (docs/FINANCES.md, slice 2).

use rusqlite::types::Value as SqlValue;
use serde::Serialize;
use serde_json::Value;

use crate::{
    js,
    sync::model::{Fields, SyncRow, datetime, is_integer, nullish, string, sync_columns},
};

const PAYEE_MAX: usize = 200;
const CATEGORY_MAX: usize = 100;
const NOTES_MAX: usize = 10_000;
/// `AMOUNT_CENTS_MAX` in `packages/shared`.
const AMOUNT_CENTS_MAX: i64 = 1_000_000_000;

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
        let date = string(fields, "date")?;
        if !is_calendar_date(&date) {
            return Err("Invalid date");
        }
        let amount_cents = amount_cents(fields)?;
        let payee = string(fields, "payee")?;
        if !(1..=PAYEE_MAX).contains(&js::utf16_len(&payee)) {
            return Err("Invalid payee");
        }
        let category = match fields.get("category") {
            None => String::new(),
            Some(_) => string(fields, "category")?,
        };
        if js::utf16_len(&category) > CATEGORY_MAX {
            return Err("Invalid category");
        }
        let notes = nullish(fields, "notes")?;
        if notes
            .as_deref()
            .is_some_and(|notes| js::utf16_len(notes) > NOTES_MAX)
        {
            return Err("Invalid notes");
        }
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

/// `z.number().int()` that is nonzero and within `AMOUNT_CENTS_MAX`.
fn amount_cents(fields: &Fields) -> Result<i64, &'static str> {
    let Some(Value::Number(number)) = fields.get("amountCents") else {
        return Err("Expected number");
    };
    if !is_integer(number) {
        return Err("Expected integer");
    }
    #[allow(clippy::cast_possible_truncation)]
    let cents = number
        .as_i64()
        .or_else(|| number.as_f64().map(|value| value as i64))
        .unwrap_or(i64::MAX);
    if cents == 0 || cents.unsigned_abs() > AMOUNT_CENTS_MAX.unsigned_abs() {
        return Err("Invalid amount");
    }
    Ok(cents)
}

/// `YYYY-MM-DD` naming a day that exists, as `isoDate` checks.
fn is_calendar_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        let part = text.get(range)?;
        if part.bytes().all(|byte| byte.is_ascii_digit()) {
            part.parse().ok()
        } else {
            None
        }
    };
    let (Some(year), Some(month), Some(day)) = (digits(0..4), digits(5..7), digits(8..10)) else {
        return false;
    };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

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
    fn checks_calendar_dates() {
        for good in ["2024-02-29", "2026-12-31", "2000-02-29"] {
            assert!(is_calendar_date(good), "{good}");
        }
        for bad in [
            "2026-02-29",
            "1900-02-29",
            "2026-13-01",
            "2026-00-10",
            "2026-1-01",
            "２０２６-01-01",
            "",
        ] {
            assert!(!is_calendar_date(bad), "{bad}");
        }
    }

    #[test]
    fn rejects_an_empty_payee() {
        let mut value = row();
        value["payee"] = json!("");
        assert_eq!(
            SyncTransaction::parse(&fields(&value)),
            Err("Invalid payee")
        );
    }
}
