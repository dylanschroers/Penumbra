//! `/compute/*`: endpoints, their models, the managed router, and chat's
//! assignment. Every route is behind the agent gate.

use axum::{
    Extension,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde::Serialize;
use serde_json::{Value, json};

use crate::{
    error::{AppResult, json_response},
    http::{ClientIp, auth, body::ParsedBody},
    js,
    state::AppState,
};

use super::{
    ChatChoice, Endpoint, Kind,
    backend::{self, ActionError, Reach},
    endpoints, slug,
    store::{self, Remote},
    supervisor::Snapshot,
};

const LABEL_MAX: usize = 40;
const MODEL_MAX: usize = 256;

fn json(status: StatusCode, value: &impl Serialize) -> Response {
    json_response(status, serde_json::to_string(value).unwrap_or_default())
}

fn refuse(status: StatusCode, error: &str, message: &str) -> Response {
    json(status, &json!({ "error": error, "message": message }))
}

fn body_object(body: Option<Extension<ParsedBody>>) -> Option<serde_json::Map<String, Value>> {
    match body {
        Some(Extension(ParsedBody::Json(Value::Object(map)))) => Some(map),
        _ => None,
    }
}

#[derive(Serialize)]
struct EndpointView {
    id: String,
    label: String,
    kind: Kind,
    #[serde(rename = "baseURL")]
    base_url: String,
    #[serde(rename = "hasKey")]
    has_key: bool,
    editable: bool,
    state: Reach,
}

#[derive(Serialize)]
struct RuntimeView {
    endpoints: Vec<EndpointView>,
    supervisor: Option<Snapshot>,
    chat: ChatChoice,
    #[serde(rename = "effectiveChat")]
    effective_chat: ChatChoice,
}

pub async fn runtime(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let list = endpoints(&state).await?;
    let reaches = futures_util::future::join_all(
        list.iter()
            .map(|endpoint| backend::probe(&state.http, endpoint)),
    )
    .await;
    let effective_chat = super::effective_chat(&state, &list).await?;
    let view = RuntimeView {
        endpoints: list
            .into_iter()
            .zip(reaches)
            .map(|(endpoint, state)| EndpointView {
                editable: endpoint.editable(),
                has_key: endpoint.api_key.is_some() && endpoint.kind != Kind::Managed,
                id: endpoint.id,
                label: endpoint.label,
                kind: endpoint.kind,
                base_url: endpoint.base_url,
                state,
            })
            .collect(),
        supervisor: state
            .supervisor
            .as_ref()
            .map(super::supervisor::Supervisor::snapshot),
        chat: store::chat(&state.db).await?,
        effective_chat,
    };
    Ok(json(StatusCode::OK, &view))
}

async fn find(state: &AppState, id: &str) -> AppResult<Option<Endpoint>> {
    Ok(endpoints(state)
        .await?
        .into_iter()
        .find(|endpoint| endpoint.id == id))
}

fn unknown_endpoint(id: &str) -> Response {
    refuse(
        StatusCode::NOT_FOUND,
        "unknown_endpoint",
        &format!("No endpoint named {id:?}."),
    )
}

pub async fn models(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(endpoint) = find(&state, &id).await? else {
        return Ok(unknown_endpoint(&id));
    };
    let body = match backend::models(&state.http, &endpoint).await {
        Ok(models) => json!({ "models": models, "inventoryError": null }),
        Err(message) => json!({ "models": [], "inventoryError": message }),
    };
    Ok(json(StatusCode::OK, &body))
}

fn model_field(body: Option<&serde_json::Map<String, Value>>) -> Option<String> {
    body?
        .get("model")?
        .as_str()
        .map(js::trim)
        .filter(|model| !model.is_empty() && model.chars().count() <= MODEL_MAX)
        .map(str::to_owned)
}

async fn router_action(
    state: AppState,
    ip: String,
    headers: HeaderMap,
    id: String,
    body: Option<Extension<ParsedBody>>,
    action: &str,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(model) = model_field(body_object(body).as_ref()) else {
        return Ok(refuse(
            StatusCode::BAD_REQUEST,
            "bad_request",
            "Name a model.",
        ));
    };
    let Some(endpoint) = find(&state, &id).await? else {
        return Ok(unknown_endpoint(&id));
    };
    if endpoint.kind != Kind::Managed {
        return Ok(refuse(
            StatusCode::CONFLICT,
            "not_router",
            "Only the managed llama.cpp endpoint loads and unloads models.",
        ));
    }
    Ok(
        match backend::act(&state.http, &endpoint, action, &model).await {
            Ok(()) => json(StatusCode::ACCEPTED, &json!({ "ok": true })),
            Err(ActionError::UnknownModel) => refuse(
                StatusCode::NOT_FOUND,
                "unknown_model",
                &format!("llama.cpp has no model named {model:?}."),
            ),
            Err(ActionError::Unauthorized) => refuse(
                StatusCode::BAD_GATEWAY,
                "runtime_unauthorized",
                "llama.cpp rejected the server's key.",
            ),
            Err(ActionError::Unreachable(message)) => {
                refuse(StatusCode::BAD_GATEWAY, "runtime_unreachable", &message)
            }
        },
    )
}

pub async fn load(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    router_action(state, ip, headers, id, body, "load").await
}

pub async fn unload(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    router_action(state, ip, headers, id, body, "unload").await
}

async fn supervise(
    state: AppState,
    ip: String,
    headers: HeaderMap,
    start: bool,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(supervisor) = &state.supervisor else {
        return Ok(refuse(
            StatusCode::CONFLICT,
            "not_supervised",
            "This server does not run llama.cpp itself (set PENUMBRA_LLAMA_BIN).",
        ));
    };
    if start {
        supervisor.start();
    } else {
        supervisor.stop();
    }
    Ok(json(
        StatusCode::ACCEPTED,
        &json!({ "supervisor": supervisor.snapshot() }),
    ))
}

pub async fn start(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    supervise(state, ip, headers, true).await
}

pub async fn stop(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    supervise(state, ip, headers, false).await
}

enum Field<T> {
    Absent,
    Invalid,
    Set(T),
}

fn label_field(body: &serde_json::Map<String, Value>) -> Field<String> {
    match body.get("label") {
        None => Field::Absent,
        Some(Value::String(label)) => {
            let label = js::trim(label);
            if label.is_empty() || label.chars().count() > LABEL_MAX {
                Field::Invalid
            } else {
                Field::Set(label.to_owned())
            }
        }
        Some(_) => Field::Invalid,
    }
}

fn url_field(body: &serde_json::Map<String, Value>) -> Field<String> {
    match body.get("baseURL") {
        None => Field::Absent,
        Some(Value::String(raw)) => match reqwest::Url::parse(js::trim(raw)) {
            Ok(url) if matches!(url.scheme(), "http" | "https") && url.host().is_some() => {
                Field::Set(js::trim(raw).trim_end_matches('/').to_owned())
            }
            _ => Field::Invalid,
        },
        Some(_) => Field::Invalid,
    }
}

/// An empty key clears it.
fn key_field(body: &serde_json::Map<String, Value>) -> Field<Option<String>> {
    match body.get("apiKey") {
        None => Field::Absent,
        Some(Value::String(key)) => Field::Set(Some(key.clone()).filter(|key| !key.is_empty())),
        Some(_) => Field::Invalid,
    }
}

fn bad_request(message: &str) -> Response {
    refuse(StatusCode::BAD_REQUEST, "bad_request", message)
}

pub async fn add_endpoint(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(body) = body_object(body) else {
        return Ok(bad_request("Send a label and a baseURL."));
    };
    let (Field::Set(label), Field::Set(base_url)) = (label_field(&body), url_field(&body)) else {
        return Ok(bad_request(
            "Give a label of 1 to 40 characters and an http(s) baseURL.",
        ));
    };
    let api_key = match key_field(&body) {
        Field::Invalid => return Ok(bad_request("apiKey must be a string.")),
        Field::Absent => None,
        Field::Set(key) => key,
    };
    let _guard = state.runtime_lock.lock().await;
    let mut remotes = store::remotes(&state.db).await?;
    let taken: Vec<String> = remotes.iter().map(|remote| remote.id.clone()).collect();
    let id = slug(&label, &taken);
    remotes.push(Remote {
        id: id.clone(),
        label,
        base_url,
        api_key,
    });
    store::save_remotes(&state.db, &remotes).await?;
    Ok(json(StatusCode::CREATED, &json!({ "id": id })))
}

pub async fn update_endpoint(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(body) = body_object(body) else {
        return Ok(bad_request("Send the fields to change."));
    };
    let (label, base_url, api_key) = (label_field(&body), url_field(&body), key_field(&body));
    if matches!(label, Field::Invalid)
        || matches!(base_url, Field::Invalid)
        || matches!(api_key, Field::Invalid)
    {
        return Ok(bad_request(
            "Give a label of 1 to 40 characters and an http(s) baseURL.",
        ));
    }
    if matches!(
        (&label, &base_url, &api_key),
        (Field::Absent, Field::Absent, Field::Absent)
    ) {
        return Ok(bad_request("Nothing to change."));
    }
    let _guard = state.runtime_lock.lock().await;
    let mut remotes = store::remotes(&state.db).await?;
    let Some(remote) = remotes.iter_mut().find(|remote| remote.id == id) else {
        return not_editable(&state, &id).await;
    };
    if let Field::Set(label) = label {
        remote.label = label;
    }
    if let Field::Set(base_url) = base_url {
        remote.base_url = base_url;
    }
    if let Field::Set(api_key) = api_key {
        remote.api_key = api_key;
    }
    store::save_remotes(&state.db, &remotes).await?;
    Ok(json(StatusCode::OK, &json!({ "ok": true })))
}

async fn not_editable(state: &AppState, id: &str) -> AppResult<Response> {
    Ok(if find(state, id).await?.is_some() {
        refuse(
            StatusCode::CONFLICT,
            "not_editable",
            "This endpoint comes from the server's environment.",
        )
    } else {
        unknown_endpoint(id)
    })
}

pub async fn remove_endpoint(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let _guard = state.runtime_lock.lock().await;
    let mut remotes = store::remotes(&state.db).await?;
    let before = remotes.len();
    remotes.retain(|remote| remote.id != id);
    if remotes.len() == before {
        return not_editable(&state, &id).await;
    }
    store::save_remotes(&state.db, &remotes).await?;
    if store::chat(&state.db).await?.endpoint.as_deref() == Some(id.as_str()) {
        store::clear_chat(&state.db).await?;
    }
    Ok(json(StatusCode::OK, &json!({ "ok": true })))
}

pub async fn assign_chat(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(body) = body_object(body) else {
        return Ok(bad_request("Name an endpoint."));
    };
    let Some(id) = body
        .get("endpoint")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return Ok(bad_request("Name an endpoint."));
    };
    let model = match body.get("model") {
        None | Some(Value::Null) => None,
        Some(_) => match model_field(Some(&body)) {
            Some(model) => Some(model),
            None => return Ok(bad_request("model must be a non-empty string or null.")),
        },
    };
    let _guard = state.runtime_lock.lock().await;
    let list = endpoints(&state).await?;
    if !list.iter().any(|endpoint| endpoint.id == id) {
        return Ok(unknown_endpoint(&id));
    }
    store::assign_chat(&state.db, id, model).await?;
    let effective_chat = super::effective_chat(&state, &list).await?;
    Ok(json(
        StatusCode::OK,
        &json!({
            "ok": true,
            "chat": store::chat(&state.db).await?,
            "effectiveChat": effective_chat,
        }),
    ))
}
