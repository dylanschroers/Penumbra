//! The synced `promos` table and `syncPromo` in
//! `packages/shared/src/validation/finances.ts`.

use rusqlite::types::Value as SqlValue;
use serde::Serialize;

use super::{
    checklist::step_key,
    fields::{integer, label, notes},
    transactions::AMOUNT_CENTS_MAX,
};
use crate::{
    clock::is_zod_datetime,
    sync::model::{Fields, SyncRow, datetime, nullish, one_of, string, sync_columns},
};

const KINDS: [&str; 2] = ["bet_and_get", "second_chance"];
const STAGES: [&str; 6] = ["fund", "qualify", "bonus", "withdraw", "done", "skipped"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPromo {
    pub id: String,
    pub user_id: String,
    pub offer: String,
    pub offer_kind: String,
    pub stage: String,
    pub deposited_cents: i64,
    pub withdrawn_cents: i64,
    pub bonus_count: i64,
    pub bonus_cents: i64,
    pub next_expiry: Option<String>,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
}

/// An optional count, zero when absent, as zod's `.default(0)`.
fn count(fields: &Fields, key: &'static str, max: i64) -> Result<i64, &'static str> {
    if fields.contains_key(key) {
        integer(fields, key, 0, max)
    } else {
        Ok(0)
    }
}

impl SyncRow for SyncPromo {
    const TABLE: &'static str = "promos";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "offer",
        "offer_kind",
        "stage",
        "deposited_cents",
        "withdrawn_cents",
        "bonus_count",
        "bonus_cents",
        "next_expiry",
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
            offer: row.get(2)?,
            offer_kind: row.get(3)?,
            stage: row.get(4)?,
            deposited_cents: row.get(5)?,
            withdrawn_cents: row.get(6)?,
            bonus_count: row.get(7)?,
            bonus_cents: row.get(8)?,
            next_expiry: row.get(9)?,
            notes: row.get(10)?,
            created_at: row.get(11)?,
            updated_at: row.get(12)?,
            deleted_at: row.get(13)?,
            rev: row.get(14)?,
        })
    }

    fn into_sql(self, rev: i64) -> Vec<SqlValue> {
        vec![
            self.id.into(),
            self.user_id.into(),
            self.offer.into(),
            self.offer_kind.into(),
            self.stage.into(),
            self.deposited_cents.into(),
            self.withdrawn_cents.into(),
            self.bonus_count.into(),
            self.bonus_cents.into(),
            self.next_expiry.into(),
            self.notes.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        let offer = label(fields, "offer", 200)?;
        let offer_kind = if fields.contains_key("offerKind") {
            one_of(fields, "offerKind", &KINDS)?
        } else {
            "bet_and_get".to_owned()
        };
        let stage = one_of(fields, "stage", &STAGES)?;
        let deposited_cents = count(fields, "depositedCents", AMOUNT_CENTS_MAX)?;
        let withdrawn_cents = count(fields, "withdrawnCents", AMOUNT_CENTS_MAX)?;
        let bonus_count = count(fields, "bonusCount", 1_000)?;
        let bonus_cents = count(fields, "bonusCents", AMOUNT_CENTS_MAX)?;
        let next_expiry = nullish(fields, "nextExpiry")?;
        if next_expiry
            .as_deref()
            .is_some_and(|at| !is_zod_datetime(at))
        {
            return Err("Invalid nextExpiry");
        }
        let notes = notes(fields)?;
        let deleted_at = sync_columns(fields)?;
        Ok(Self {
            id: step_key(fields)?,
            user_id: string(fields, "userId")?,
            offer,
            offer_kind,
            stage,
            deposited_cents,
            withdrawn_cents,
            bonus_count,
            bonus_cents,
            next_expiry,
            notes,
            created_at: datetime(fields, "createdAt")?,
            updated_at: datetime(fields, "updatedAt")?,
            deleted_at,
            rev: None,
        })
    }
}
