//! The gate for routes that act rather than move data.

use axum::http::{HeaderMap, header};
use subtle::ConstantTimeEq;

use crate::{error::AppError, state::AppState};

/// Loopback is the trust boundary and the enrolment path. Compared as text,
/// as the Node server does.
#[must_use]
pub fn is_loopback(ip: &str) -> bool {
    matches!(ip, "127.0.0.1" | "::1" | "::ffff:127.0.0.1")
}

/// Header bytes read as Latin-1, as Node does.
fn bearer(headers: &HeaderMap) -> Option<String> {
    let value: String = headers
        .get(header::AUTHORIZATION)?
        .as_bytes()
        .iter()
        .map(|&byte| char::from(byte))
        .collect();
    value
        .strip_prefix("Bearer ")
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
}

fn same_secret(presented: &str, secret: &str) -> bool {
    presented.len() == secret.len() && bool::from(presented.as_bytes().ct_eq(secret.as_bytes()))
}

pub async fn require(
    state: &AppState,
    headers: &HeaderMap,
    client_ip: &str,
) -> Result<(), AppError> {
    let secret = state.config.secret.as_deref();
    if let Some(token) = bearer(headers) {
        if state.devices.verify(token.clone()).await?.is_some() {
            return Ok(());
        }
        if secret.is_some_and(|secret| same_secret(&token, secret)) {
            return Ok(());
        }
        return Err(AppError::InvalidToken);
    }
    if secret.is_some() {
        return Err(AppError::TokenRequired);
    }
    if is_loopback(client_ip) {
        return Ok(());
    }
    Err(AppError::LocalOnly)
}
