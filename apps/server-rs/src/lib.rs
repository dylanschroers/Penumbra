//! Penumbra's server: task sync and device auth over `SQLite`.

pub mod agent;
pub mod clock;
pub mod config;
pub mod contracts;
pub mod db;
pub mod devices;
pub mod error;
pub mod finances;
pub mod http;
pub mod js;
pub mod routes;
pub mod runtime;
pub mod state;
pub mod sync;
pub mod tls;
pub mod umbra;

use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};

use crate::{
    clock::SystemClock,
    config::{Config, LlamaConfig},
    db::Db,
    runtime::supervisor::Supervisor,
    state::AppState,
};

#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error(transparent)]
    Db(#[from] db::DbError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Coinbase(#[from] finances::coinbase::CoinbaseError),
    #[error(transparent)]
    Odds(#[from] finances::odds::OddsError),
    #[error("TLS: {0}")]
    Tls(#[from] tls::TlsError),
}

/// Serves until SIGINT or SIGTERM, then drains requests and closes the database.
pub async fn run(config: Config) -> Result<(), RunError> {
    let (db, db_thread) = Db::open(&config.db_path)?;
    let server_id = sync::store::instance_id(&db).await?;
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, config.port)).await?;
    tracing::info!(address = %listener.local_addr()?, "listening");

    let https = match config.tls_port {
        Some(port) => {
            let tls = tls::load_or_create(&config.tls_dir_path())?;
            let listener = tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, port)).await?;
            tracing::info!(address = %listener.local_addr()?, pin = %tls.pin, "listening for HTTPS");
            Some((listener, tls))
        }
        None => None,
    };

    let clock: Arc<dyn clock::Clock> = Arc::new(SystemClock);
    let (umbra, umbra_thread) = umbra::store::Umbra::open(&config.umbra_db_path(), clock.clone())?;
    let mut state = AppState::new(config, db, server_id, clock);
    state.umbra = Some(umbra);
    state.tls_pin = https.as_ref().map(|(_, tls)| tls.pin.clone());
    if let Some(path) = &state.config.coinbase_key_file {
        let client = finances::coinbase::Coinbase::from_file(path, state.http.clone())?;
        state.coinbase = Some(Arc::new(client));
        tracing::info!("Coinbase is connected (view-only key)");
    }
    if let Some(path) = &state.config.odds_key_file {
        let feed = finances::odds::OddsFeed::from_file(
            path,
            state.config.odds.clone(),
            state.http.clone(),
        )?;
        tracing::info!(
            credits_per_refresh = feed.settings().credits_per_refresh(),
            "the odds feed is connected"
        );
        state.odds = Some(Arc::new(feed));
    }
    if let Some(LlamaConfig::Supervised(llama)) = &state.config.llama {
        state.supervisor = Some(Supervisor::spawn(llama.clone(), state.http.clone()));
    }
    let supervisor = state.supervisor.clone();
    let stopping = supervisor.clone();
    let app = routes::router(state);
    let stop = tokio_util::sync::CancellationToken::new();
    let https = https.map(|(listener, tls)| {
        tokio::spawn(tls::serve(listener, tls.config, app.clone(), stop.clone()))
    });
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown_signal().await;
        stop.cancel();
        // Stop llama-server while requests drain, so both fit a stop timeout.
        if let Some(supervisor) = stopping {
            tokio::spawn(async move { supervisor.shutdown().await });
        }
    })
    .await?;
    if let Some(https) = https {
        https.await.map_err(std::io::Error::other)?;
    }
    if let Some(supervisor) = supervisor {
        supervisor.shutdown().await;
    }

    tokio::task::spawn_blocking(move || {
        db_thread.join();
        umbra_thread.join();
    })
    .await
    .map_err(std::io::Error::other)?;
    Ok(())
}

/// Issues a device token straight into the database, for enrolling the first
/// device where no client can reach the server's loopback (a container).
pub async fn enroll(
    config: &Config,
    label: &str,
) -> Result<devices::store::IssuedDevice, RunError> {
    if !devices::store::is_valid_label(label) {
        return Err(RunError::Io(std::io::Error::other(
            "the label must be 1 to 80 characters",
        )));
    }
    let (db, db_thread) = Db::open(&config.db_path)?;
    let issued = devices::store::Devices::new(db, Arc::new(SystemClock))
        .issue(label)
        .await?;
    tokio::task::spawn_blocking(move || db_thread.join())
        .await
        .map_err(std::io::Error::other)?;
    Ok(issued)
}

async fn shutdown_signal() {
    let interrupt = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {},
        () = terminate => {},
    }
    tracing::info!("shutting down");
}
