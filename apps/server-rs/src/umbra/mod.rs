//! Umbra on the server (docs/UMBRA.md): enrolment, ingest and the fleet read.
//! `/umbra/enroll` and `/umbra/ingest` skip the main gate and take only a
//! one-time code or an `umb_` token, so an agent never inherits loopback or
//! device trust.

pub mod fleet;
pub mod store;
pub mod validate;

use axum::{
    Extension,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use umbra_proto::wire::{AgentConfig, EnrollReply, EnrollRequest, IngestReply, IngestRequest};

use crate::{
    error::{AppError, AppResult, json_response},
    http::{ClientIp, auth, body::ParsedBody},
    state::AppState,
};

fn umbra(state: &AppState) -> AppResult<&store::Umbra> {
    state.umbra.as_ref().ok_or(AppError::NotConfigured("Umbra"))
}

fn to_json(value: &impl serde::Serialize) -> AppResult<String> {
    serde_json::to_string(value).map_err(|error| AppError::Internal(error.to_string()))
}

fn bad(message: &str) -> AppError {
    AppError::Validation(json!({ "message": message }))
}

fn body_of<T: serde::de::DeserializeOwned>(body: Option<Extension<ParsedBody>>) -> AppResult<T> {
    match body {
        Some(Extension(ParsedBody::Json(value))) => {
            serde_json::from_value(value).map_err(|error| bad(&error.to_string()))
        }
        _ => Err(bad("expected a JSON body")),
    }
}

/// `POST /umbra/codes` `{ kind? }`: a one-time code for `umbra enroll`.
pub async fn mint_code(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let umbra = umbra(&state)?;
    let kind = match body {
        Some(Extension(ParsedBody::Json(Value::Object(fields)))) => match fields.get("kind") {
            None | Some(Value::Null) => "server".to_owned(),
            Some(Value::String(kind)) if store::HOST_KINDS.contains(&kind.as_str()) => kind.clone(),
            Some(_) => return Err(bad("kind must be one of the fleet host kinds")),
        },
        None | Some(Extension(ParsedBody::None)) => "server".to_owned(),
        Some(_) => return Err(bad("expected a JSON object")),
    };
    let code = umbra.mint_code(kind).await?;
    Ok(json_response(
        StatusCode::CREATED,
        json!({
            "code": code.code,
            "expiresAt": code.expires_at,
            "pin": state.tls_pin,
            "tlsPort": state.tls_pin.as_ref().and(state.config.tls_port),
        })
        .to_string(),
    ))
}

/// `POST /umbra/enroll`: the code is the only credential.
pub async fn enroll(
    State(state): State<AppState>,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    let umbra = umbra(&state)?;
    let request: EnrollRequest = body_of(body)?;
    let hostname = validate::hostname(&request.hostname).map_err(bad)?;
    let Some(enrolled) = umbra.enroll(&request.code, hostname).await? else {
        return Err(AppError::InvalidCode);
    };
    let reply = EnrollReply {
        agent_id: enrolled.agent_id,
        token: enrolled.token,
        config: AgentConfig::default(),
    };
    Ok(json_response(StatusCode::CREATED, to_json(&reply)?))
}

fn agent_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
}

/// `POST /umbra/ingest` with an `umb_` token.
pub async fn ingest(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    let umbra = umbra(&state)?;
    let token = agent_token(&headers).ok_or(AppError::InvalidToken)?;
    let Some((agent_id, _)) = umbra.verify(token).await? else {
        return Err(AppError::InvalidToken);
    };
    let request: IngestRequest = body_of(body)?;
    validate::snapshot(&request.snapshot).map_err(bad)?;
    if request.seq == 0 {
        return Err(bad("seq counts from 1"));
    }
    let acked = umbra
        .ingest(agent_id, request.seq, &request.snapshot)
        .await?;
    let reply = IngestReply {
        acked,
        config: AgentConfig::default(),
    };
    Ok(json_response(StatusCode::OK, to_json(&reply)?))
}

/// `GET /umbra/fleet`: the fleet contract (`packages/shared/src/fleet`).
pub async fn fleet(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let umbra = umbra(&state)?;
    let agents = umbra.agents().await?;
    let now = umbra.now_iso();
    Ok(json_response(
        StatusCode::OK,
        to_json(&fleet::fleet(&now, &agents))?,
    ))
}

/// `DELETE /umbra/agents/{id}`: the agent's token stops working at once.
pub async fn revoke(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    if umbra(&state)?.revoke(id).await? {
        Ok(StatusCode::NO_CONTENT.into_response())
    } else {
        Err(AppError::AgentNotFound)
    }
}
