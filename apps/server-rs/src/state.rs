use std::sync::Arc;

use crate::{
    agent::PendingCalls,
    clock::Clock,
    config::Config,
    db::Db,
    devices::store::Devices,
    finances::{coinbase::Coinbase, odds::OddsFeed},
    runtime::supervisor::Supervisor,
    sync::agent_tasks::AgentTasks,
    umbra::store::Umbra,
};

#[derive(Clone, Debug)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Db,
    pub devices: Devices,
    pub agent_tasks: AgentTasks,
    pub server_id: Arc<str>,
    pub http: reqwest::Client,
    pub pending_calls: PendingCalls,
    /// Where due dates without an offset are read, as Node reads local time.
    pub time_zone: jiff::tz::TimeZone,
    /// `Intl.DateTimeFormat().resolvedOptions().timeZone`.
    pub time_zone_name: String,
    /// Set when the server runs llama.cpp itself.
    pub supervisor: Option<Supervisor>,
    /// Serializes read-modify-write of the runtime settings.
    pub runtime_lock: Arc<tokio::sync::Mutex<()>>,
    /// Set when `PENUMBRA_COINBASE_KEY_FILE` names a usable key.
    pub coinbase: Option<Arc<Coinbase>>,
    /// Set when `PENUMBRA_ODDS_KEY_FILE` names a usable key.
    pub odds: Option<Arc<OddsFeed>>,
    /// Set when `umbra.db` is open.
    pub umbra: Option<Umbra>,
    /// The HTTPS listener's key pin, when `PENUMBRA_TLS_PORT` is set.
    pub tls_pin: Option<String>,
}

impl AppState {
    #[must_use]
    pub fn new(config: Config, db: Db, server_id: String, clock: Arc<dyn Clock>) -> Self {
        let time_zone = jiff::tz::TimeZone::system();
        let time_zone_name = time_zone.iana_name().unwrap_or("UTC").to_owned();
        Self {
            config: Arc::new(config),
            devices: Devices::new(db.clone(), clock.clone()),
            agent_tasks: AgentTasks::new(db.clone(), clock),
            db,
            server_id: server_id.into(),
            http: http_client(),
            pending_calls: PendingCalls::default(),
            time_zone,
            time_zone_name,
            supervisor: None,
            runtime_lock: Arc::default(),
            coinbase: None,
            odds: None,
            umbra: None,
            tls_pin: None,
        }
    }
}

/// One pooled client for every outbound call, with TLS on `ring`.
///
/// # Panics
///
/// When the platform offers no TLS root store.
#[must_use]
pub fn http_client() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .build()
        .unwrap_or_else(|error| panic!("HTTP client could not start: {error}"))
}
