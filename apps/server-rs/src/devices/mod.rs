pub mod store;

use axum::{
    Extension,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

use crate::{
    error::{AppError, AppResult, json_response},
    http::{ClientIp, auth, body::ParsedBody},
    state::AppState,
};

fn to_json(value: &impl serde::Serialize) -> AppResult<String> {
    serde_json::to_string(value).map_err(|error| AppError::Internal(error.to_string()))
}

/// Gated like everything else: a refusal already tells a client it needs a
/// token.
pub async fn context(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    let caller = auth::require(&state, &headers, &ip).await?;
    Ok(json_response(
        StatusCode::OK,
        json!({
            "loopback": auth::is_loopback(&ip),
            "requiresToken": state.config.secret.is_some(),
            "deviceId": caller.device_id(),
        })
        .to_string(),
    ))
}

#[derive(serde::Serialize)]
struct Listed {
    #[serde(flatten)]
    device: store::Device,
    /// The device whose token made this request.
    current: bool,
}

pub async fn list(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    let caller = auth::require(&state, &headers, &ip).await?;
    let devices: Vec<Listed> = state
        .devices
        .list()
        .await?
        .into_iter()
        .map(|device| Listed {
            current: caller.device_id() == Some(device.id.as_str()),
            device,
        })
        .collect();
    Ok(json_response(StatusCode::OK, to_json(&devices)?))
}

pub async fn issue(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let label = match body {
        Some(Extension(ParsedBody::Json(Value::Object(fields)))) => match fields.get("label") {
            Some(Value::String(label)) if store::is_valid_label(label) => label.clone(),
            _ => return Err(AppError::BadDeviceLabel),
        },
        _ => return Err(AppError::BadDeviceLabel),
    };
    let issued = state.devices.issue(&label).await?;
    Ok(json_response(StatusCode::CREATED, to_json(&issued)?))
}

pub async fn revoke(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Response> {
    revoke_id(&state, &headers, &ip, id).await
}

/// `DELETE /auth/devices/`, which Fastify routes to revoke with an empty id.
pub async fn revoke_empty(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    revoke_id(&state, &headers, &ip, String::new()).await
}

async fn revoke_id(
    state: &AppState,
    headers: &HeaderMap,
    ip: &str,
    id: String,
) -> AppResult<Response> {
    auth::require(state, headers, ip).await?;
    if state.devices.revoke(id).await? {
        Ok(StatusCode::NO_CONTENT.into_response())
    } else {
        Err(AppError::DeviceNotFound)
    }
}

pub async fn forget(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    match state.devices.forget(id).await? {
        store::Forget::Removed => Ok(StatusCode::NO_CONTENT.into_response()),
        store::Forget::Active => Err(AppError::DeviceActive),
        store::Forget::Missing => Err(AppError::DeviceNotFound),
    }
}
