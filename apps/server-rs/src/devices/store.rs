//! Per-device bearer tokens. Only a token's SHA-256 is stored.

use std::{fmt::Write as _, sync::Arc};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{OptionalExtension, Row};
use serde::Serialize;
use sha2::{Digest as _, Sha256};

use crate::{
    clock::{Clock, iso_from_ms, ms_from_iso},
    db::{Db, DbError},
    js,
};

/// Lets foreign bearers be rejected without a database lookup.
const TOKEN_PREFIX: &str = "pen_";
/// 256 bits of CSPRNG output, which is why plain SHA-256 suffices.
const TOKEN_BYTES: usize = 32;
/// Throttles last-seen writes.
const TOUCH_INTERVAL_MS: i64 = 20_000;

const COLUMNS: &str =
    "id, label, created_at, last_seen_at, revoked_at, last_ip, last_agent, last_origin";
const DETAIL_MAX: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub label: String,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub revoked_at: Option<String>,
    /// The client address after proxy trust, at the last recorded use.
    pub last_ip: Option<String>,
    /// `User-Agent` at the last recorded use.
    pub last_agent: Option<String>,
    /// `Origin` at the last recorded use: tells the desktop app from a browser.
    pub last_origin: Option<String>,
}

/// Where a request came from, recorded against its device.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sighting {
    pub ip: String,
    pub agent: Option<String>,
    pub origin: Option<String>,
}

fn clip(value: Option<String>) -> Option<String> {
    value.map(|value| value.chars().take(DETAIL_MAX).collect())
}

#[derive(Clone, Debug, Serialize)]
pub struct IssuedDevice {
    pub device: Device,
    pub token: String,
}

impl Device {
    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            label: row.get(1)?,
            created_at: row.get(2)?,
            last_seen_at: row.get(3)?,
            revoked_at: row.get(4)?,
            last_ip: row.get(5)?,
            last_agent: row.get(6)?,
            last_origin: row.get(7)?,
        })
    }
}

#[derive(Clone)]
pub struct Devices {
    db: Db,
    clock: Arc<dyn Clock>,
}

impl std::fmt::Debug for Devices {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Devices").finish_non_exhaustive()
    }
}

fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .fold(String::with_capacity(64), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

/// `issueDeviceInput.label`: 1 to 80 UTF-16 units before trimming.
#[must_use]
pub fn is_valid_label(label: &str) -> bool {
    (1..=80).contains(&js::utf16_len(label))
}

impl Devices {
    #[must_use]
    pub fn new(db: Db, clock: Arc<dyn Clock>) -> Self {
        Self { db, clock }
    }

    pub async fn issue(&self, label: &str) -> Result<IssuedDevice, DbError> {
        let mut secret = [0_u8; TOKEN_BYTES];
        getrandom::fill(&mut secret).map_err(|error| DbError::Random(error.to_string()))?;
        let token = format!("{TOKEN_PREFIX}{}", URL_SAFE_NO_PAD.encode(secret));
        let trimmed = js::trim(label);
        let device = Device {
            id: uuid::Uuid::new_v4().to_string(),
            label: if trimmed.is_empty() {
                "Unnamed device"
            } else {
                trimmed
            }
            .to_owned(),
            created_at: iso_from_ms(self.clock.now_ms()),
            last_seen_at: None,
            revoked_at: None,
            last_ip: None,
            last_agent: None,
            last_origin: None,
        };
        let token_hash = hash(&token);
        let stored = device.clone();
        self.db
            .call(move |connection| {
                connection.execute(
                    "INSERT INTO devices (id, label, token_hash, created_at) VALUES (?1, ?2, ?3, ?4)",
                    [&stored.id, &stored.label, &token_hash, &stored.created_at],
                )
            })
            .await?;
        Ok(IssuedDevice { device, token })
    }

    /// The device a token belongs to, unless unknown or revoked. Records the
    /// sighting at most once a minute, or at once when it comes from somewhere
    /// new.
    pub async fn verify(
        &self,
        token: String,
        sighting: Sighting,
    ) -> Result<Option<Device>, DbError> {
        if !token.starts_with(TOKEN_PREFIX) {
            return Ok(None);
        }
        let now = self.clock.now_ms();
        self.db
            .call(move |connection| {
                let Some(mut device) = connection
                    .query_row(
                        &format!(
                            "SELECT {COLUMNS} FROM devices WHERE token_hash = ?1 AND revoked_at IS NULL"
                        ),
                        [hash(&token)],
                        Device::from_row,
                    )
                    .optional()?
                else {
                    return Ok(None);
                };
                let seen = match device.last_seen_at.as_deref() {
                    None => Some(0),
                    Some(text) => ms_from_iso(text),
                };
                let Sighting { ip, agent, origin } = sighting;
                let (agent, origin) = (clip(agent), clip(origin));
                let moved = device.last_ip.as_deref() != Some(ip.as_str())
                    || device.last_agent != agent
                    || device.last_origin != origin;
                if moved || seen.is_some_and(|seen| now - seen >= TOUCH_INTERVAL_MS) {
                    let at = iso_from_ms(now);
                    connection.execute(
                        "UPDATE devices SET last_seen_at = ?1, last_ip = ?2, last_agent = ?3, last_origin = ?4 WHERE id = ?5",
                        rusqlite::params![&at, &ip, &agent, &origin, &device.id],
                    )?;
                    device.last_seen_at = Some(at);
                    device.last_ip = Some(ip);
                    device.last_agent = agent;
                    device.last_origin = origin;
                }
                Ok(Some(device))
            })
            .await
    }

    pub async fn list(&self) -> Result<Vec<Device>, DbError> {
        self.db
            .call(|connection| {
                let mut statement = connection.prepare_cached(&format!(
                    "SELECT {COLUMNS} FROM devices ORDER BY created_at DESC"
                ))?;
                let devices = statement.query_map([], Device::from_row)?;
                devices.collect()
            })
            .await
    }

    pub async fn revoke(&self, id: String) -> Result<bool, DbError> {
        let at = iso_from_ms(self.clock.now_ms());
        self.db
            .call(move |connection| {
                connection
                    .execute(
                        "UPDATE devices SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL",
                        [&at, &id],
                    )
                    .map(|changed| changed > 0)
            })
            .await
    }

    /// Deletes a revoked device's record. An active device has to be revoked
    /// first, so a stray request can't sign one out and erase it at once.
    pub async fn forget(&self, id: String) -> Result<Forget, DbError> {
        self.db
            .call(move |connection| {
                let removed = connection.execute(
                    "DELETE FROM devices WHERE id = ?1 AND revoked_at IS NOT NULL",
                    [&id],
                )?;
                if removed > 0 {
                    return Ok(Forget::Removed);
                }
                let active: bool = connection
                    .prepare_cached("SELECT EXISTS(SELECT 1 FROM devices WHERE id = ?1)")?
                    .query_row([&id], |row| row.get(0))?;
                Ok(if active {
                    Forget::Active
                } else {
                    Forget::Missing
                })
            })
            .await
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Forget {
    Removed,
    Active,
    Missing,
}
