//! The synced `bets` table and `syncBet` in
//! `packages/shared/src/validation/finances.ts`.

use rusqlite::types::Value as SqlValue;
use serde::Serialize;

use super::{
    fields::{date, integer, label, notes, text},
    transactions::AMOUNT_CENTS_MAX,
};
use crate::{
    clock::is_zod_datetime,
    js,
    sync::model::{Fields, SyncRow, datetime, nullish, one_of, string, sync_columns},
};

/// `ODDS_MAX` in `packages/shared`.
const ODDS_MAX: i64 = 1_000_000;
const STATUSES: [&str; 5] = ["pending", "won", "lost", "push", "void"];
const KINDS: [&str; 2] = ["cash", "bonus"];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBet {
    pub id: String,
    pub user_id: String,
    pub date: String,
    pub sport: String,
    pub event: String,
    pub pick: String,
    pub market: String,
    pub book: String,
    pub odds: i64,
    pub stake_cents: i64,
    pub status: String,
    pub kind: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
    pub pair: Option<String>,
    pub starts_at: Option<String>,
}

impl SyncRow for SyncBet {
    const TABLE: &'static str = "bets";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "date",
        "sport",
        "event",
        "pick",
        "market",
        "book",
        "odds",
        "stake_cents",
        "status",
        "kind",
        "notes",
        "created_at",
        "updated_at",
        "deleted_at",
        "pair",
        "starts_at",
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
            sport: row.get(3)?,
            event: row.get(4)?,
            pick: row.get(5)?,
            market: row.get(6)?,
            book: row.get(7)?,
            odds: row.get(8)?,
            stake_cents: row.get(9)?,
            status: row.get(10)?,
            kind: row.get(11)?,
            notes: row.get(12)?,
            created_at: row.get(13)?,
            updated_at: row.get(14)?,
            deleted_at: row.get(15)?,
            pair: row.get(16)?,
            starts_at: row.get(17)?,
            rev: row.get(18)?,
        })
    }

    fn into_sql(self, rev: i64) -> Vec<SqlValue> {
        vec![
            self.id.into(),
            self.user_id.into(),
            self.date.into(),
            self.sport.into(),
            self.event.into(),
            self.pick.into(),
            self.market.into(),
            self.book.into(),
            self.odds.into(),
            self.stake_cents.into(),
            self.status.into(),
            self.kind.into(),
            self.notes.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            self.pair.into(),
            self.starts_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        let date = date(fields, "date")?;
        let sport = label(fields, "sport", 100)?;
        let event = label(fields, "event", 200)?;
        let pick = text(fields, "pick", 1, 200)?;
        let market = label(fields, "market", 100)?;
        let book = label(fields, "book", 100)?;
        let odds = integer(fields, "odds", -ODDS_MAX, ODDS_MAX)?;
        if odds.abs() < 100 {
            return Err("Invalid odds");
        }
        let stake_cents = integer(fields, "stakeCents", 1, AMOUNT_CENTS_MAX)?;
        let status = one_of(fields, "status", &STATUSES)?;
        let kind = if fields.contains_key("kind") {
            one_of(fields, "kind", &KINDS)?
        } else {
            "cash".to_owned()
        };
        let pair = nullish(fields, "pair")?;
        if pair
            .as_deref()
            .is_some_and(|p| p.is_empty() || js::utf16_len(p) > 64)
        {
            return Err("Invalid pair");
        }
        let starts_at = nullish(fields, "startsAt")?;
        if starts_at.as_deref().is_some_and(|s| !is_zod_datetime(s)) {
            return Err("Invalid startsAt");
        }
        let notes = notes(fields)?;
        let deleted_at = sync_columns(fields)?;
        Ok(Self {
            id: string(fields, "id")?,
            user_id: string(fields, "userId")?,
            date,
            sport,
            event,
            pick,
            market,
            book,
            odds,
            stake_cents,
            status,
            kind,
            notes,
            created_at: datetime(fields, "createdAt")?,
            updated_at: datetime(fields, "updatedAt")?,
            deleted_at,
            rev: None,
            pair,
            starts_at,
        })
    }
}
