//! The gate for routes that act rather than move data.

use axum::http::{HeaderMap, header};
use subtle::ConstantTimeEq;

use crate::{devices::store::Sighting, error::AppError, state::AppState};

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

fn header(headers: &HeaderMap, name: header::HeaderName) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

/// Who passed the gate.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Caller {
    Device(String),
    Secret,
    Loopback,
}

impl Caller {
    #[must_use]
    pub fn device_id(&self) -> Option<&str> {
        match self {
            Self::Device(id) => Some(id),
            _ => None,
        }
    }
}

/// Every route but `/health` passes through here.
pub async fn require(
    state: &AppState,
    headers: &HeaderMap,
    client_ip: &str,
) -> Result<Caller, AppError> {
    let secret = state.config.secret.as_deref();
    if let Some(token) = bearer(headers) {
        let sighting = Sighting {
            ip: client_ip.to_owned(),
            agent: header(headers, header::USER_AGENT),
            origin: header(headers, header::ORIGIN),
        };
        if let Some(device) = state.devices.verify(token.clone(), sighting).await? {
            return Ok(Caller::Device(device.id));
        }
        if secret.is_some_and(|secret| same_secret(&token, secret)) {
            return Ok(Caller::Secret);
        }
        return Err(AppError::InvalidToken);
    }
    if secret.is_some() {
        return Err(AppError::TokenRequired);
    }
    if is_loopback(client_ip) {
        return Ok(Caller::Loopback);
    }
    Err(AppError::LocalOnly)
}
