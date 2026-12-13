//! Umbra's own database (`umbra.db`): enrolment codes, agents and each
//! agent's latest state. Codes and tokens are stored only as SHA-256.

use std::{fmt::Write as _, path::Path, sync::Arc};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use sha2::{Digest as _, Sha256};
use umbra_proto::{Snapshot, wire::AGENT_TOKEN_PREFIX};

use crate::{
    clock::{Clock, iso_from_ms},
    db::{Db, DbError, DbThread},
};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS umbra_codes (
  code_hash text PRIMARY KEY NOT NULL,
  expires_at_ms integer NOT NULL,
  kind text NOT NULL
);
CREATE TABLE IF NOT EXISTS umbra_agents (
  id text PRIMARY KEY NOT NULL,
  hostname text NOT NULL,
  kind text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  enrolled_at text NOT NULL,
  revoked_at text,
  last_seq integer DEFAULT 0 NOT NULL,
  last_seen_at text,
  agent_version text,
  snapshot text
);
";

/// How long a code can be traded for a token.
pub const CODE_TTL_MS: i64 = 10 * 60 * 1000;
/// Crockford base32: no I, L, O or U to misread.
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LEN: usize = 10;
const TOKEN_BYTES: usize = 32;

/// The host kinds of the fleet contract.
pub const HOST_KINDS: [&str; 6] = [
    "workstation",
    "laptop",
    "server",
    "hypervisor",
    "vm",
    "container",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Code {
    /// Grouped for reading aloud: `ABCDE-FGHJK`.
    pub code: String,
    pub expires_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Enrolled {
    pub agent_id: String,
    pub token: String,
}

/// An agent and what it last sent.
#[derive(Clone, Debug, PartialEq)]
pub struct Agent {
    pub id: String,
    pub hostname: String,
    pub kind: String,
    pub enrolled_at: String,
    pub last_seen_at: Option<String>,
    pub agent_version: Option<String>,
    pub snapshot: Option<Snapshot>,
}

#[derive(Clone)]
pub struct Umbra {
    db: Db,
    clock: Arc<dyn Clock>,
}

impl std::fmt::Debug for Umbra {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("Umbra").finish_non_exhaustive()
    }
}

fn hash(secret: &str) -> String {
    Sha256::digest(secret.as_bytes())
        .iter()
        .fold(String::with_capacity(64), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

fn random<const N: usize>() -> Result<[u8; N], DbError> {
    let mut bytes = [0_u8; N];
    getrandom::fill(&mut bytes).map_err(|error| DbError::Random(error.to_string()))?;
    Ok(bytes)
}

/// Uppercase, with spaces and dashes dropped, so a code reads back however
/// it was typed.
#[must_use]
pub fn normalize_code(code: &str) -> String {
    code.chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

impl Umbra {
    pub fn open(path: &Path, clock: Arc<dyn Clock>) -> Result<(Self, DbThread), DbError> {
        let (db, thread) = Db::open_with(path, |connection: &Connection| {
            connection.execute_batch(SCHEMA)
        })?;
        Ok((Self { db, clock }, thread))
    }

    #[must_use]
    pub fn now_iso(&self) -> String {
        iso_from_ms(self.clock.now_ms())
    }

    /// A one-time enrolment code, valid for `CODE_TTL_MS`.
    pub async fn mint_code(&self, kind: String) -> Result<Code, DbError> {
        let bytes = random::<CODE_LEN>()?;
        let code: String = bytes
            .iter()
            .map(|byte| char::from(CODE_ALPHABET[usize::from(byte % 32)]))
            .collect();
        let now = self.clock.now_ms();
        let expires = now + CODE_TTL_MS;
        let code_hash = hash(&code);
        self.db
            .call(move |connection| {
                connection.execute("DELETE FROM umbra_codes WHERE expires_at_ms <= ?1", [now])?;
                connection.execute(
                    "INSERT INTO umbra_codes (code_hash, expires_at_ms, kind) VALUES (?1, ?2, ?3)",
                    params![code_hash, expires, kind],
                )?;
                Ok(())
            })
            .await?;
        Ok(Code {
            code: format!("{}-{}", &code[..5], &code[5..]),
            expires_at: iso_from_ms(expires),
        })
    }

    /// Spends a code on a new agent. `None` for a code that is unknown,
    /// already spent or expired.
    pub async fn enroll(&self, code: &str, hostname: String) -> Result<Option<Enrolled>, DbError> {
        let code_hash = hash(&normalize_code(code));
        let token = format!(
            "{AGENT_TOKEN_PREFIX}{}",
            URL_SAFE_NO_PAD.encode(random::<TOKEN_BYTES>()?)
        );
        let token_hash = hash(&token);
        let agent_id = uuid::Uuid::new_v4().to_string();
        let now = self.clock.now_ms();
        let id = agent_id.clone();
        let spent = self
            .db
            .call(move |connection| {
                let transaction =
                    connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let kind: Option<String> = transaction
                    .query_row(
                        "DELETE FROM umbra_codes WHERE code_hash = ?1 AND expires_at_ms > ?2
                         RETURNING kind",
                        params![code_hash, now],
                        |row| row.get(0),
                    )
                    .optional()?;
                let Some(kind) = kind else {
                    return Ok(false);
                };
                transaction.execute(
                    "INSERT INTO umbra_agents (id, hostname, kind, token_hash, enrolled_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, hostname, kind, token_hash, iso_from_ms(now)],
                )?;
                transaction.commit()?;
                Ok(true)
            })
            .await?;
        Ok(spent.then_some(Enrolled { agent_id, token }))
    }

    /// The live agent a token belongs to.
    pub async fn verify(&self, token: &str) -> Result<Option<(String, u64)>, DbError> {
        if !token.starts_with(AGENT_TOKEN_PREFIX) {
            return Ok(None);
        }
        let token_hash = hash(token);
        self.db
            .call(move |connection| {
                connection
                    .query_row(
                        "SELECT id, last_seq FROM umbra_agents
                         WHERE token_hash = ?1 AND revoked_at IS NULL",
                        [token_hash],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                    )
                    .optional()
            })
            .await
            .map(|found| found.map(|(id, seq)| (id, u64::try_from(seq).unwrap_or(0))))
    }

    /// Stores a snapshot if `seq` is new for the agent, and returns the
    /// highest `seq` held, so a retried batch is acknowledged once.
    pub async fn ingest(
        &self,
        agent_id: String,
        seq: u64,
        snapshot: &Snapshot,
    ) -> Result<u64, DbError> {
        let json = serde_json::to_string(snapshot).map_err(DbError::Json)?;
        let version = snapshot.agent_version.clone();
        let seen = iso_from_ms(self.clock.now_ms());
        let seq = i64::try_from(seq).unwrap_or(i64::MAX);
        let held: i64 = self
            .db
            .call(move |connection| {
                connection.execute(
                    "UPDATE umbra_agents
                     SET last_seq = ?2, last_seen_at = ?3, agent_version = ?4, snapshot = ?5
                     WHERE id = ?1 AND revoked_at IS NULL AND last_seq < ?2",
                    params![agent_id, seq, seen, version, json],
                )?;
                connection.query_row(
                    "SELECT last_seq FROM umbra_agents WHERE id = ?1",
                    [agent_id],
                    |row| row.get(0),
                )
            })
            .await?;
        Ok(u64::try_from(held).unwrap_or(0))
    }

    /// Agents that still have access, oldest enrolment first.
    pub async fn agents(&self) -> Result<Vec<Agent>, DbError> {
        self.db
            .call(|connection| {
                let mut statement = connection.prepare_cached(
                    "SELECT id, hostname, kind, enrolled_at, last_seen_at, agent_version, snapshot
                     FROM umbra_agents WHERE revoked_at IS NULL ORDER BY enrolled_at, id",
                )?;
                let rows = statement.query_map([], |row| {
                    let snapshot: Option<String> = row.get(6)?;
                    Ok(Agent {
                        id: row.get(0)?,
                        hostname: row.get(1)?,
                        kind: row.get(2)?,
                        enrolled_at: row.get(3)?,
                        last_seen_at: row.get(4)?,
                        agent_version: row.get(5)?,
                        snapshot: snapshot.and_then(|json| serde_json::from_str(&json).ok()),
                    })
                })?;
                rows.collect()
            })
            .await
    }

    /// Takes an agent's access away. `false` if it had none.
    pub async fn revoke(&self, id: String) -> Result<bool, DbError> {
        let now = iso_from_ms(self.clock.now_ms());
        self.db
            .call(move |connection| {
                connection
                    .execute(
                        "UPDATE umbra_agents SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL",
                        params![id, now],
                    )
                    .map(|changed| changed > 0)
            })
            .await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicI64, Ordering};

    use umbra_proto::snapshot::{Cpu, Inventory, Os, OsFamily, Reading, Usage};

    use super::*;

    struct TestClock(AtomicI64);

    impl Clock for TestClock {
        fn now_ms(&self) -> i64 {
            self.0.load(Ordering::SeqCst)
        }
    }

    fn snapshot() -> Snapshot {
        Snapshot {
            schema: 1,
            agent_version: "0.1.0".to_owned(),
            collected_at: "2026-03-01T00:00:00.000Z".to_owned(),
            inventory: Inventory {
                hostname: "msi".to_owned(),
                os: Os {
                    family: OsFamily::Linux,
                    name: "Ubuntu".to_owned(),
                    version: "24.04".to_owned(),
                    kernel: None,
                },
                arch: "x86_64".to_owned(),
                cpu: Cpu {
                    model: "cpu".to_owned(),
                    physical_cores: Some(4),
                    logical_cores: 8,
                },
                booted_at: None,
                addresses: vec![],
            },
            reading: Reading {
                cpu_pct: 5.0,
                load1: None,
                mem: Usage::new(1, 2),
                swap: Usage::new(0, 0),
                disks: vec![],
            },
        }
    }

    fn open() -> (Umbra, Arc<TestClock>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let clock = Arc::new(TestClock(AtomicI64::new(1_772_323_200_000)));
        let (umbra, _thread) = Umbra::open(&dir.path().join("umbra.db"), clock.clone()).unwrap();
        (umbra, clock, dir)
    }

    #[tokio::test]
    async fn a_code_enrolls_once() {
        let (umbra, _clock, _dir) = open();
        let code = umbra.mint_code("server".to_owned()).await.unwrap();
        assert_eq!(code.code.len(), 11);
        let typed = code.code.to_lowercase().replace('-', " ");
        let enrolled = umbra
            .enroll(&typed, "msi".to_owned())
            .await
            .unwrap()
            .unwrap();
        assert!(enrolled.token.starts_with("umb_"));
        assert!(
            umbra
                .enroll(&code.code, "again".to_owned())
                .await
                .unwrap()
                .is_none()
        );
        let agents = umbra.agents().await.unwrap();
        assert_eq!(agents.len(), 1);
        assert_eq!(agents[0].kind, "server");
    }

    #[tokio::test]
    async fn an_expired_code_enrolls_nothing() {
        let (umbra, clock, _dir) = open();
        let code = umbra.mint_code("laptop".to_owned()).await.unwrap();
        clock.0.fetch_add(CODE_TTL_MS, Ordering::SeqCst);
        assert!(
            umbra
                .enroll(&code.code, "late".to_owned())
                .await
                .unwrap()
                .is_none()
        );
    }

    #[tokio::test]
    async fn ingest_is_idempotent_and_ordered() {
        let (umbra, _clock, _dir) = open();
        let code = umbra.mint_code("laptop".to_owned()).await.unwrap();
        let enrolled = umbra
            .enroll(&code.code, "msi".to_owned())
            .await
            .unwrap()
            .unwrap();
        let (id, seq) = umbra.verify(&enrolled.token).await.unwrap().unwrap();
        assert_eq!(seq, 0);
        assert_eq!(umbra.ingest(id.clone(), 2, &snapshot()).await.unwrap(), 2);
        assert_eq!(umbra.ingest(id.clone(), 2, &snapshot()).await.unwrap(), 2);
        let mut older = snapshot();
        older.reading.cpu_pct = 99.0;
        assert_eq!(umbra.ingest(id, 1, &older).await.unwrap(), 2);
        let agents = umbra.agents().await.unwrap();
        let stored = agents[0].snapshot.as_ref().unwrap();
        assert!((stored.reading.cpu_pct - 5.0).abs() < f64::EPSILON);
        assert!(agents[0].last_seen_at.is_some());
    }

    #[tokio::test]
    async fn tokens_are_checked_and_revocable() {
        let (umbra, _clock, _dir) = open();
        assert!(umbra.verify("pen_device-token").await.unwrap().is_none());
        assert!(umbra.verify("umb_unknown").await.unwrap().is_none());
        let code = umbra.mint_code("laptop".to_owned()).await.unwrap();
        let enrolled = umbra
            .enroll(&code.code, "msi".to_owned())
            .await
            .unwrap()
            .unwrap();
        assert!(umbra.revoke(enrolled.agent_id.clone()).await.unwrap());
        assert!(!umbra.revoke(enrolled.agent_id).await.unwrap());
        assert!(umbra.verify(&enrolled.token).await.unwrap().is_none());
        assert!(umbra.agents().await.unwrap().is_empty());
    }
}
