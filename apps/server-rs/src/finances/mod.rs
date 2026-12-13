pub mod bets;
pub mod coinbase;
pub mod fields;
pub mod holdings;
pub mod transactions;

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
