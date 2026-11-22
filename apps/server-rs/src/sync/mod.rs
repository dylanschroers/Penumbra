pub mod agent_tasks;
pub mod model;
pub mod query;
pub mod store;

use axum::{
    Extension,
    extract::State,
    http::{StatusCode, Uri},
    response::Response,
};
use serde_json::json;

use crate::{
    error::{AppResult, json_response},
    http::body::ParsedBody,
    js,
    state::AppState,
};

pub async fn pull(State(state): State<AppState>, uri: Uri) -> AppResult<Response> {
    let since = query::since(uri.query());
    let rows = store::pull(&state.db, since).await?;
    let cursor = rows
        .last()
        .and_then(|row| row.rev)
        .map_or_else(|| js::number_to_json(since), |rev| rev.to_string());
    let rows = serde_json::to_string(&rows)
        .map_err(|error| crate::error::AppError::Internal(error.to_string()))?;
    let server_id = json!(state.server_id.as_ref());
    Ok(json_response(
        StatusCode::OK,
        format!(r#"{{"rows":{rows},"cursor":{cursor},"serverId":{server_id}}}"#),
    ))
}

pub async fn push(
    State(state): State<AppState>,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    let body = body.map_or(ParsedBody::None, |Extension(body)| body);
    let rows = model::parse_push(&body).map_err(crate::error::AppError::Validation)?;
    let cursor = store::push(&state.db, rows).await?;
    Ok(json_response(
        StatusCode::OK,
        json!({ "cursor": cursor, "serverId": state.server_id.as_ref() }).to_string(),
    ))
}
