//! One `SQLite` connection, owned by a dedicated thread.
//!
//! Jobs run one at a time in arrival order, as on the Node server's single
//! connection, and a slow disk never blocks the async workers.

use std::{path::Path, thread::JoinHandle, time::Duration};

use rusqlite::Connection;
use tokio::sync::{mpsc, oneshot};

const QUEUE_DEPTH: usize = 64;

/// Same DDL as the Node server, so either can open the other's file.
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS tasks (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  title text NOT NULL,
  notes text,
  priority text DEFAULT 'medium' NOT NULL,
  status text DEFAULT 'todo' NOT NULL,
  due_at text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer
);
CREATE INDEX IF NOT EXISTS tasks_rev_idx ON tasks (rev);
CREATE TABLE IF NOT EXISTS transactions (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  date text NOT NULL,
  amount_cents integer NOT NULL,
  payee text NOT NULL,
  category text DEFAULT '' NOT NULL,
  notes text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer
);
CREATE INDEX IF NOT EXISTS transactions_rev_idx ON transactions (rev);
CREATE TABLE IF NOT EXISTS trades (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  kind text NOT NULL,
  date text NOT NULL,
  symbol text NOT NULL,
  side text NOT NULL,
  qty_e8 integer NOT NULL,
  price_cents integer NOT NULL,
  fee_cents integer DEFAULT 0 NOT NULL,
  account text DEFAULT '' NOT NULL,
  notes text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer
);
CREATE INDEX IF NOT EXISTS trades_rev_idx ON trades (rev);
CREATE TABLE IF NOT EXISTS prices (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  price_cents integer NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer
);
CREATE INDEX IF NOT EXISTS prices_rev_idx ON prices (rev);
CREATE TABLE IF NOT EXISTS bets (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  date text NOT NULL,
  sport text DEFAULT '' NOT NULL,
  event text DEFAULT '' NOT NULL,
  pick text NOT NULL,
  market text DEFAULT '' NOT NULL,
  book text DEFAULT '' NOT NULL,
  odds integer NOT NULL,
  stake_cents integer NOT NULL,
  status text NOT NULL,
  notes text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer,
  kind text DEFAULT 'cash' NOT NULL,
  pair text,
  starts_at text
);
CREATE INDEX IF NOT EXISTS bets_rev_idx ON bets (rev);
CREATE TABLE IF NOT EXISTS checks (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  status text NOT NULL,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer
);
CREATE INDEX IF NOT EXISTS checks_rev_idx ON checks (rev);
CREATE TABLE IF NOT EXISTS promos (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL,
  offer text DEFAULT '' NOT NULL,
  offer_kind text DEFAULT 'bet_and_get' NOT NULL,
  stage text NOT NULL,
  deposited_cents integer DEFAULT 0 NOT NULL,
  withdrawn_cents integer DEFAULT 0 NOT NULL,
  bonus_count integer DEFAULT 0 NOT NULL,
  bonus_cents integer DEFAULT 0 NOT NULL,
  next_expiry text,
  notes text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  deleted_at text,
  rev integer
);
CREATE INDEX IF NOT EXISTS promos_rev_idx ON promos (rev);
CREATE TABLE IF NOT EXISTS meta (
  key text PRIMARY KEY NOT NULL,
  value text NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id text PRIMARY KEY NOT NULL,
  label text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at text NOT NULL,
  last_seen_at text,
  revoked_at text
);
CREATE INDEX IF NOT EXISTS devices_token_hash ON devices (token_hash);
CREATE TABLE IF NOT EXISTS lab_settings (
  key text PRIMARY KEY NOT NULL,
  value text NOT NULL
);
";

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error("database thread has stopped")]
    Closed,
    #[error("random source failed: {0}")]
    Random(String),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

type Job = Box<dyn FnOnce(&mut Connection) + Send>;

#[derive(Clone, Debug)]
pub struct Db {
    jobs: mpsc::Sender<Job>,
}

pub struct DbThread(JoinHandle<()>);

impl DbThread {
    /// Waits for queued jobs to finish and the connection to close. Call after
    /// every `Db` handle has been dropped.
    pub fn join(self) {
        let _ = self.0.join();
    }
}

impl Db {
    /// The main database: tasks, finance tables, devices and settings.
    pub fn open(path: &Path) -> Result<(Self, DbThread), DbError> {
        Self::open_with(path, |connection| {
            connection.execute_batch(SCHEMA)?;
            add_device_details(connection)?;
            add_bet_kind(connection)
        })
    }

    /// A database whose tables `init` creates, on its own thread.
    pub fn open_with(
        path: &Path,
        init: impl FnOnce(&Connection) -> rusqlite::Result<()>,
    ) -> Result<(Self, DbThread), DbError> {
        let mut connection = Connection::open(path)?;
        configure(&connection)?;
        init(&connection)?;
        let (jobs, mut queue) = mpsc::channel::<Job>(QUEUE_DEPTH);
        let thread = std::thread::Builder::new()
            .name("penumbra-db".to_owned())
            .spawn(move || {
                while let Some(job) = queue.blocking_recv() {
                    job(&mut connection);
                }
            })
            .map_err(|_| DbError::Closed)?;
        Ok((Self { jobs }, DbThread(thread)))
    }

    pub async fn call<T, F>(&self, work: F) -> Result<T, DbError>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T, rusqlite::Error> + Send + 'static,
    {
        let (reply, result) = oneshot::channel();
        let job: Job = Box::new(move |connection| {
            let _ = reply.send(work(connection));
        });
        self.jobs.send(job).await.map_err(|_| DbError::Closed)?;
        Ok(result.await.map_err(|_| DbError::Closed)??)
    }
}

/// Where and how each device last connected. Added to an existing file; the
/// Node server ignores them.
fn add_device_details(connection: &Connection) -> rusqlite::Result<()> {
    let mut statement = connection.prepare("SELECT name FROM pragma_table_info('devices')")?;
    let present: Vec<String> = statement
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for column in ["last_ip", "last_agent", "last_origin"] {
        if !present.iter().any(|name| name == column) {
            connection.execute_batch(&format!("ALTER TABLE devices ADD COLUMN {column} text"))?;
        }
    }
    Ok(())
}

/// Columns added to `bets` after the table shipped.
fn add_bet_kind(connection: &Connection) -> rusqlite::Result<()> {
    for (column, definition) in [
        ("kind", "text DEFAULT 'cash' NOT NULL"),
        ("pair", "text"),
        ("starts_at", "text"),
    ] {
        let present: bool = connection.query_row(
            "SELECT count(*) FROM pragma_table_info('bets') WHERE name = ?1",
            [column],
            |row| row.get::<_, i64>(0).map(|count| count > 0),
        )?;
        if !present {
            connection.execute_batch(&format!(
                "ALTER TABLE bets ADD COLUMN {column} {definition}"
            ))?;
        }
    }
    Ok(())
}

/// Matches better-sqlite3's effective settings on the Node server.
fn configure(connection: &Connection) -> rusqlite::Result<()> {
    connection.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    connection.pragma_update(None, "synchronous", "FULL")?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    connection.pragma_update(None, "cache_size", -16_000)?;
    connection.busy_timeout(Duration::from_secs(5))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn matches_node_pragmas() {
        let dir = tempfile::tempdir().unwrap();
        let (db, thread) = Db::open(&dir.path().join("server.db")).unwrap();
        let pragmas = db
            .call(|connection| {
                let read = |name: &str| -> rusqlite::Result<String> {
                    connection.query_row(&format!("PRAGMA {name}"), [], |row| {
                        row.get::<_, rusqlite::types::Value>(0)
                            .map(|value| format!("{value:?}"))
                    })
                };
                Ok([
                    read("journal_mode")?,
                    read("synchronous")?,
                    read("foreign_keys")?,
                    read("busy_timeout")?,
                    read("cache_size")?,
                ])
            })
            .await
            .unwrap();
        assert_eq!(
            pragmas,
            [
                "Text(\"wal\")",
                "Integer(2)",
                "Integer(1)",
                "Integer(5000)",
                "Integer(-16000)",
            ]
        );
        drop(db);
        thread.join();
    }

    #[tokio::test]
    async fn adds_kind_to_bets_in_an_older_database() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.db");
        {
            let old = Connection::open(&path).unwrap();
            old.execute_batch(
                "CREATE TABLE bets (id text PRIMARY KEY NOT NULL, user_id text NOT NULL,
                  date text NOT NULL, sport text DEFAULT '' NOT NULL,
                  event text DEFAULT '' NOT NULL, pick text NOT NULL,
                  market text DEFAULT '' NOT NULL, book text DEFAULT '' NOT NULL,
                  odds integer NOT NULL, stake_cents integer NOT NULL, status text NOT NULL,
                  notes text, created_at text NOT NULL, updated_at text NOT NULL,
                  deleted_at text, rev integer);
                 INSERT INTO bets VALUES ('b1', 'local', '2026-12-01', '', '', 'Pick', '', '',
                  -110, 2200, 'won', NULL, '2026-12-01T00:00:00.000Z',
                  '2026-12-01T00:00:00.000Z', NULL, 1);",
            )
            .unwrap();
        }
        let (db, thread) = Db::open(&path).unwrap();
        let kind: String = db
            .call(|connection| {
                connection.query_row("SELECT kind FROM bets WHERE id = 'b1'", [], |row| {
                    row.get(0)
                })
            })
            .await
            .unwrap();
        assert_eq!(kind, "cash");
        let pair: Option<String> = db
            .call(|connection| {
                connection.query_row("SELECT pair FROM bets WHERE id = 'b1'", [], |row| {
                    row.get(0)
                })
            })
            .await
            .unwrap();
        assert_eq!(pair, None);
        drop(db);
        thread.join();
        let (db, thread) = Db::open(&path).unwrap();
        drop(db);
        thread.join();
    }
}
