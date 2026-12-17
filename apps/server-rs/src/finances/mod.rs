pub mod bets;
pub mod checklist;
pub mod coinbase;
pub mod fields;
pub mod holdings;
pub mod odds;
pub mod promos;
pub mod transactions;

use std::path::Path;

use axum::{
    extract::State,
    http::{HeaderMap, StatusCode, Uri},
    response::Response,
};

use crate::{
    error::{AppError, AppResult, json_response},
    http::{ClientIp, auth},
    state::AppState,
};

/// Balances, trades and prices from Coinbase, five minutes old at most unless
/// `?refresh=1`.
pub async fn coinbase(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    uri: Uri,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(client) = &state.coinbase else {
        return Err(AppError::NotConfigured("coinbase"));
    };
    let refresh = uri
        .query()
        .is_some_and(|query| query.split('&').any(|pair| pair == "refresh=1"));
    let body = client.snapshot(refresh).await.map_err(|error| {
        tracing::warn!(%error, "Coinbase snapshot failed");
        AppError::Upstream(error.to_string())
    })?;
    Ok(json_response(StatusCode::OK, body))
}

/// Like ssh with a private key: a key file other users can read is refused.
#[cfg(unix)]
pub(crate) fn private_file(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt as _;
    let mode = std::fs::metadata(path)
        .map_err(|error| format!("{}: {error}", path.display()))?
        .permissions()
        .mode();
    if mode & 0o077 != 0 {
        return Err(format!(
            "{} can be read by other users (mode {:o}); chmod 600 it",
            path.display(),
            mode & 0o777
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn private_file(_: &Path) -> Result<(), String> {
    Ok(())
}

/// Two-way and three-way arbitrage across the books the odds feed carries,
/// ten minutes old at most. `?refresh=1` asks again, at most once a minute.
pub async fn odds(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    uri: Uri,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(feed) = &state.odds else {
        return Err(AppError::NotConfigured("odds"));
    };
    let refresh = uri
        .query()
        .is_some_and(|query| query.split('&').any(|pair| pair == "refresh=1"));
    let body = feed.snapshot(refresh).await.map_err(|error| {
        tracing::warn!(%error, "odds snapshot failed");
        AppError::Upstream(error.to_string())
    })?;
    Ok(json_response(StatusCode::OK, body))
}
