//! The synced `trades` and `prices` tables and their schemas in
//! `packages/shared/src/validation/finances.ts`.

use rusqlite::types::Value as SqlValue;
use serde::Serialize;

use super::{
    fields::{date, integer, label, notes, ticker},
    transactions::AMOUNT_CENTS_MAX,
};
use crate::sync::model::{Fields, SyncRow, datetime, one_of, string, sync_columns};

/// `PRICE_CENTS_MAX`: a billion dollars per unit.
const PRICE_CENTS_MAX: i64 = 100_000_000_000;
/// `QTY_E8_MAX`: JavaScript's `Number.MAX_SAFE_INTEGER`.
const QTY_E8_MAX: i64 = 9_007_199_254_740_991;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTrade {
    pub id: String,
    pub user_id: String,
    pub kind: String,
    pub date: String,
    pub symbol: String,
    pub side: String,
    pub qty_e8: i64,
    pub price_cents: i64,
    pub fee_cents: i64,
    pub account: String,
    pub notes: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
}

impl SyncRow for SyncTrade {
    const TABLE: &'static str = "trades";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "kind",
        "date",
        "symbol",
        "side",
        "qty_e8",
        "price_cents",
        "fee_cents",
        "account",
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
            kind: row.get(2)?,
            date: row.get(3)?,
            symbol: row.get(4)?,
            side: row.get(5)?,
            qty_e8: row.get(6)?,
            price_cents: row.get(7)?,
            fee_cents: row.get(8)?,
            account: row.get(9)?,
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
            self.kind.into(),
            self.date.into(),
            self.symbol.into(),
            self.side.into(),
            self.qty_e8.into(),
            self.price_cents.into(),
            self.fee_cents.into(),
            self.account.into(),
            self.notes.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        let kind = one_of(fields, "kind", &["stock", "crypto"])?;
        let date = date(fields, "date")?;
        let symbol = ticker(fields, "symbol")?;
        let side = one_of(fields, "side", &["buy", "sell", "in", "out"])?;
        let qty_e8 = integer(fields, "qtyE8", 1, QTY_E8_MAX)?;
        let price_cents = integer(fields, "priceCents", 0, PRICE_CENTS_MAX)?;
        let fee_cents = if fields.contains_key("feeCents") {
            integer(fields, "feeCents", 0, AMOUNT_CENTS_MAX)?
        } else {
            0
        };
        let account = label(fields, "account", 100)?;
        let notes = notes(fields)?;
        let deleted_at = sync_columns(fields)?;
        Ok(Self {
            id: string(fields, "id")?,
            user_id: string(fields, "userId")?,
            kind,
            date,
            symbol,
            side,
            qty_e8,
            price_cents,
            fee_cents,
            account,
            notes,
            created_at: datetime(fields, "createdAt")?,
            updated_at: datetime(fields, "updatedAt")?,
            deleted_at,
            rev: None,
        })
    }
}

/// One row per symbol; `id` is the symbol.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncPrice {
    pub id: String,
    pub user_id: String,
    pub price_cents: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub rev: Option<i64>,
}

impl SyncRow for SyncPrice {
    const TABLE: &'static str = "prices";
    const COLUMNS: &'static [&'static str] = &[
        "id",
        "user_id",
        "price_cents",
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
            price_cents: row.get(2)?,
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
            self.price_cents.into(),
            self.created_at.into(),
            self.updated_at.into(),
            self.deleted_at.into(),
            rev.into(),
        ]
    }

    fn parse(fields: &Fields) -> Result<Self, &'static str> {
        let price_cents = integer(fields, "priceCents", 1, PRICE_CENTS_MAX)?;
        let deleted_at = sync_columns(fields)?;
        Ok(Self {
            id: ticker(fields, "id")?,
            user_id: string(fields, "userId")?,
            price_cents,
            created_at: datetime(fields, "createdAt")?,
            updated_at: datetime(fields, "updatedAt")?,
            deleted_at,
            rev: None,
        })
    }
}
