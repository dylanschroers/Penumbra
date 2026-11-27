//! Calls to an endpoint: reachability, its model list, and router loads.

use std::time::Duration;

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use serde::Serialize;
use serde_json::{Value, json};

use crate::agent::engine::{RouterStatus, normalize_base_url, router_status};

use super::{Endpoint, Kind};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const LIST_TIMEOUT: Duration = Duration::from_secs(10);
const ACTION_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reach {
    Ready,
    Unauthorized,
    Unreachable,
    /// Answers 200 with something other than a model list (a sign-in page).
    NotOpenai,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Model {
    pub id: String,
    pub status: ModelStatus,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelStatus {
    Unloaded,
    Loading,
    Loaded,
    Failed,
}

impl From<RouterStatus> for ModelStatus {
    fn from(status: RouterStatus) -> Self {
        match status {
            RouterStatus::Unloaded => Self::Unloaded,
            RouterStatus::Loading => Self::Loading,
            RouterStatus::Loaded => Self::Loaded,
            RouterStatus::Failed => Self::Failed,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum ActionError {
    UnknownModel,
    Unauthorized,
    Unreachable(String),
}

fn authorize(endpoint: &Endpoint, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    match &endpoint.api_key {
        Some(key) => request.header(AUTHORIZATION, format!("Bearer {key}")),
        None => request,
    }
}

fn url(endpoint: &Endpoint, path: &str) -> String {
    format!("{}{path}", normalize_base_url(&endpoint.base_url))
}

async fn listing(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    path: &str,
    timeout: Duration,
) -> Result<Vec<Value>, (Reach, String)> {
    let response = authorize(endpoint, client.get(url(endpoint, path)))
        .timeout(timeout)
        .send()
        .await
        .map_err(|error| (Reach::Unreachable, error.without_url().to_string()))?;
    let status = response.status().as_u16();
    if matches!(status, 401 | 403) {
        return Err((
            Reach::Unauthorized,
            format!("{} rejected the key", endpoint.label),
        ));
    }
    if !response.status().is_success() {
        return Err((
            Reach::Unreachable,
            format!("{} responded {status}", endpoint.label),
        ));
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| (Reach::Unreachable, error.without_url().to_string()))?;
    match serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|body| body.get("data").and_then(Value::as_array).cloned())
    {
        Some(entries) => Ok(entries),
        None => Err((
            Reach::NotOpenai,
            format!("{} did not answer with a model list", endpoint.label),
        )),
    }
}

pub async fn probe(client: &reqwest::Client, endpoint: &Endpoint) -> Reach {
    match listing(client, endpoint, "/v1/models", PROBE_TIMEOUT).await {
        Ok(_) => Reach::Ready,
        Err((reach, _)) => reach,
    }
}

/// A router reports each model's status; anything else lists what it serves.
pub async fn models(client: &reqwest::Client, endpoint: &Endpoint) -> Result<Vec<Model>, String> {
    if let Some(route) = &endpoint.route {
        return Ok(vec![Model {
            id: route.clone(),
            status: ModelStatus::Loaded,
        }]);
    }
    let path = if endpoint.kind == Kind::Managed {
        "/models"
    } else {
        "/v1/models"
    };
    let entries = listing(client, endpoint, path, LIST_TIMEOUT)
        .await
        .map_err(|(_, message)| message)?;
    Ok(entries
        .iter()
        .filter_map(|entry| {
            Some(Model {
                id: entry.get("id")?.as_str()?.to_owned(),
                status: router_status(entry).into(),
            })
        })
        .collect())
}

/// `load` or `unload` on a router. Returns once the router accepts it; the
/// model list shows the outcome.
pub async fn act(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    action: &str,
    model: &str,
) -> Result<(), ActionError> {
    let response = authorize(
        endpoint,
        client.post(url(endpoint, &format!("/models/{action}"))),
    )
    .header(CONTENT_TYPE, "application/json")
    .timeout(ACTION_TIMEOUT)
    .body(json!({ "model": model }).to_string())
    .send()
    .await
    .map_err(|error| ActionError::Unreachable(error.without_url().to_string()))?;
    let status = response.status().as_u16();
    if response.status().is_success() {
        return Ok(());
    }
    match status {
        401 | 403 => Err(ActionError::Unauthorized),
        404 => Err(ActionError::UnknownModel),
        400 => {
            let text = response.text().await.unwrap_or_default();
            // Loading a running model or unloading a stopped one already holds.
            if text.contains("already running") || text.contains("not running") {
                Ok(())
            } else {
                Err(ActionError::Unreachable(format!(
                    "llama.cpp refused: {text}"
                )))
            }
        }
        _ => Err(ActionError::Unreachable(format!(
            "llama.cpp responded {status}"
        ))),
    }
}
