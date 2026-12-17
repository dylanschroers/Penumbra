use std::sync::Arc;

use axum::{
    Router,
    http::{Method, StatusCode, Uri},
    middleware::{from_fn, from_fn_with_state},
    response::Response,
    routing::{delete, get, post},
};

use crate::{
    agent, devices,
    error::{AppError, json_response},
    finances::{
        self,
        bets::SyncBet,
        checklist::SyncCheck,
        holdings::{SyncPrice, SyncTrade},
        promos::SyncPromo,
        transactions::SyncTransaction,
    },
    http::{body, cors},
    runtime,
    state::AppState,
    sync::{self, model::SyncTask},
    umbra,
};

pub fn router(state: AppState) -> Router {
    let origins = Arc::new(state.config.origins.clone());
    Router::new()
        .route("/health", get(health))
        .route(
            "/sync/tasks",
            get(sync::pull::<SyncTask>).post(sync::push::<SyncTask>),
        )
        .route(
            "/sync/transactions",
            get(sync::pull::<SyncTransaction>).post(sync::push::<SyncTransaction>),
        )
        .route(
            "/sync/trades",
            get(sync::pull::<SyncTrade>).post(sync::push::<SyncTrade>),
        )
        .route(
            "/sync/prices",
            get(sync::pull::<SyncPrice>).post(sync::push::<SyncPrice>),
        )
        .route(
            "/sync/bets",
            get(sync::pull::<SyncBet>).post(sync::push::<SyncBet>),
        )
        .route(
            "/sync/checks",
            get(sync::pull::<SyncCheck>).post(sync::push::<SyncCheck>),
        )
        .route(
            "/sync/promos",
            get(sync::pull::<SyncPromo>).post(sync::push::<SyncPromo>),
        )
        .route("/auth/context", get(devices::context))
        .route("/auth/devices", get(devices::list).post(devices::issue))
        .route("/auth/devices/", delete(devices::revoke_empty))
        .route("/auth/devices/{id}", delete(devices::revoke))
        .route("/auth/devices/{id}/record", delete(devices::forget))
        .route("/finances/coinbase", get(finances::coinbase))
        .route("/finances/odds", get(finances::odds))
        .route("/umbra/codes", post(umbra::mint_code))
        .route("/umbra/enroll", post(umbra::enroll))
        .route("/umbra/ingest", post(umbra::ingest))
        .route("/umbra/fleet", get(umbra::fleet))
        .route("/umbra/agents/{id}", delete(umbra::revoke))
        .route("/agent/status", get(agent::status))
        .route("/agent/usage", get(agent::usage))
        .route(
            "/agent/prompt",
            get(agent::get_prompt)
                .put(agent::put_prompt)
                .delete(agent::delete_prompt),
        )
        .route("/agent/chat", post(agent::chat))
        .route("/agent/tool-result", post(agent::tool_result))
        .route("/compute/runtime", get(runtime::routes::runtime))
        .route("/compute/endpoints", post(runtime::routes::add_endpoint))
        .route(
            "/compute/endpoints/{id}",
            post(runtime::routes::update_endpoint).delete(runtime::routes::remove_endpoint),
        )
        .route(
            "/compute/endpoints/{id}/models",
            get(runtime::routes::models),
        )
        .route(
            "/compute/endpoints/{id}/models/load",
            post(runtime::routes::load),
        )
        .route(
            "/compute/endpoints/{id}/models/unload",
            post(runtime::routes::unload),
        )
        .route("/compute/managed/start", post(runtime::routes::start))
        .route("/compute/managed/stop", post(runtime::routes::stop))
        .route("/compute/chat", post(runtime::routes::assign_chat))
        .fallback(fallback)
        .method_not_allowed_fallback(fallback)
        .layer(from_fn(body::parse_body))
        .layer(from_fn_with_state(origins, cors::cors))
        .with_state(state)
}

/// Whether a body-carrying request reaches a route, which decides between 415
/// and 404 when no parser matches its content type.
#[must_use]
pub fn is_known(method: &Method, path: &str) -> bool {
    match *method {
        Method::POST => {
            matches!(
                path,
                "/sync/tasks"
                    | "/sync/transactions"
                    | "/sync/trades"
                    | "/sync/prices"
                    | "/sync/bets"
                    | "/sync/checks"
                    | "/sync/promos"
                    | "/auth/devices"
                    | "/agent/chat"
                    | "/agent/tool-result"
                    | "/compute/endpoints"
                    | "/compute/managed/start"
                    | "/compute/managed/stop"
                    | "/compute/chat"
                    | "/umbra/codes"
                    | "/umbra/enroll"
                    | "/umbra/ingest"
            ) || compute_endpoint_post(path)
        }
        Method::PUT => path == "/agent/prompt",
        Method::DELETE => {
            path == "/agent/prompt"
                || path
                    .strip_prefix("/umbra/agents/")
                    .is_some_and(|id| !id.is_empty() && !id.contains('/'))
                || path
                    .strip_prefix("/compute/endpoints/")
                    .is_some_and(|id| !id.is_empty() && !id.contains('/'))
                || path.strip_prefix("/auth/devices/").is_some_and(|rest| {
                    !rest.contains('/')
                        || rest
                            .strip_suffix("/record")
                            .is_some_and(|id| !id.is_empty() && !id.contains('/'))
                })
        }
        _ => false,
    }
}

fn compute_endpoint_post(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/compute/endpoints/") else {
        return false;
    };
    match rest.split_once('/') {
        None => !rest.is_empty(),
        Some((id, action)) => !id.is_empty() && matches!(action, "models/load" | "models/unload"),
    }
}

#[must_use]
pub fn not_found(method: &Method, uri: &Uri) -> AppError {
    AppError::RouteNotFound {
        method: method.to_string(),
        url: uri
            .path_and_query()
            .map_or_else(|| uri.path().to_owned(), ToString::to_string),
    }
}

async fn fallback(method: Method, uri: Uri) -> AppError {
    not_found(&method, &uri)
}

async fn health() -> Response {
    json_response(StatusCode::OK, r#"{"status":"ok"}"#.to_owned())
}
