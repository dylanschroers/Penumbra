//! The Tier 1 agent: readiness, prompt settings, usage, and chat turns that
//! stream tool runs as they happen.

pub mod dates;
pub mod engine;
pub mod prompt;
pub mod schema;
pub mod settings;
pub mod targets;
pub mod text;
pub mod tools;
pub mod usage;
pub mod weather;

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Extension,
    body::{Body, Bytes},
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::{
    contracts::{CONTRACTS, compose_system, tool_name},
    error::{AppResult, json_response},
    http::{ClientIp, auth, body::ParsedBody},
    js,
    runtime::{self, Endpoint, Kind},
    state::AppState,
};

use self::{
    engine::{AgentEvent, Bindings, Engine, EngineKind, Status, ToolRunner, TurnError},
    targets::Target,
    tools::ServerTools,
};

/// How long a forwarded file call may wait; the user may be approving it.
const CLIENT_TOOL_TIMEOUT: Duration = Duration::from_mins(10);
/// `WebKit` fails a fetch that receives nothing for 60s.
const KEEP_ALIVE: Duration = Duration::from_secs(15);
const TOOL_RESULT_MAX: usize = 1_000_000;

/// File calls forwarded to a client, waiting for its `POST /agent/tool-result`.
pub type PendingCalls = Arc<Mutex<HashMap<String, oneshot::Sender<String>>>>;

/// An OpenAI-compatible gateway (`PENUMBRA_GATEWAY_*`).
#[derive(Clone, Debug)]
pub struct GatewayConfig {
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
    pub label: String,
}

struct Candidate {
    engine: Engine,
    target: Option<Target>,
}

impl Candidate {
    async fn status(&self, client: &reqwest::Client) -> Status {
        let mut status = self.engine.status(client).await;
        status.target.clone_from(&self.target);
        status
    }
}

#[allow(clippy::cast_precision_loss)]
fn candidate(
    state: &AppState,
    endpoint: &Endpoint,
    model: Option<String>,
    cap: Option<f64>,
    named: bool,
) -> Candidate {
    let limits = &CONTRACTS.limits;
    let server_tokens = cap.unwrap_or(limits.max_tokens_server as f64);
    let base = Engine {
        base_url: engine::normalize_base_url(&endpoint.base_url),
        model: model.unwrap_or_default(),
        kind: EngineKind::Remote,
        api_key: endpoint.api_key.clone(),
        label: endpoint.label.clone(),
        max_tool_steps: limits.max_tool_steps_server,
        max_tokens: server_tokens,
        status_timeout: Duration::from_secs(5),
        request_timeout: Duration::from_mins(2),
    };
    let engine = match endpoint.kind {
        Kind::Gateway => Engine {
            model: endpoint.route.clone().unwrap_or_default(),
            kind: EngineKind::Gateway,
            max_tool_steps: 16,
            max_tokens: cap.unwrap_or(limits.max_tokens_max as f64),
            status_timeout: Duration::from_millis(1500),
            request_timeout: Duration::from_mins(10),
            ..base
        },
        // A cold model loads inside the first request.
        Kind::Managed => Engine {
            kind: EngineKind::Router,
            request_timeout: Duration::from_mins(10),
            ..base
        },
        Kind::Remote => base,
        Kind::Studio => Engine {
            model: state
                .config
                .studio_model
                .clone()
                .unwrap_or_else(|| "unsloth".to_owned()),
            kind: EngineKind::Studio,
            label: "unsloth studio".to_owned(),
            ..base
        },
    };
    Candidate {
        engine,
        target: named.then(|| Target {
            id: endpoint.id.clone(),
            label: endpoint.label.clone(),
        }),
    }
}

/// The engines chat may use, built per call so an edited key, prompt, or
/// assignment reaches the next turn.
struct Chat {
    candidates: Vec<Candidate>,
    system: String,
}

impl Chat {
    async fn build(state: &AppState) -> AppResult<Self> {
        let prompt = prompt::current(&state.db).await?;
        let cap = prompt.max_tokens();
        let list = runtime::endpoints(state).await?;
        let chosen = runtime::store::chat(&state.db).await?;
        let assigned = chosen
            .endpoint
            .as_ref()
            .and_then(|id| list.iter().find(|endpoint| &endpoint.id == id));
        let mut candidates = Vec::new();
        if let Some(endpoint) = assigned {
            candidates.push(candidate(state, endpoint, chosen.model.clone(), cap, true));
        } else {
            for endpoint in list
                .iter()
                .filter(|endpoint| matches!(endpoint.kind, Kind::Gateway | Kind::Managed))
            {
                candidates.push(candidate(state, endpoint, None, cap, true));
            }
            if state.config.llama.is_none() || candidates.is_empty() {
                let target = targets::effective_chat(&state.db).await?;
                let credentials =
                    targets::credentials(&state.db, &state.config.studio, target).await?;
                candidates.push(candidate(
                    state,
                    &Endpoint {
                        id: target.id().to_owned(),
                        label: target.label().to_owned(),
                        kind: Kind::Studio,
                        base_url: credentials.base_url,
                        api_key: credentials.api_key,
                        route: None,
                    },
                    None,
                    cap,
                    false,
                ));
            }
        }
        Ok(Self {
            candidates,
            system: compose_system(&prompt.persona),
        })
    }

    /// The first ready candidate, or the most informative status.
    async fn resolve(&self, client: &reqwest::Client) -> (Status, Option<&Candidate>) {
        if let [only] = self.candidates.as_slice() {
            return (only.status(client).await, None);
        }
        let mut fallback = Status {
            state: "stopped",
            model: None,
            backend: None,
            target: None,
        };
        for candidate in &self.candidates {
            let status = candidate.status(client).await;
            if status.is_ready() {
                return (status, Some(candidate));
            }
            if status.state == "no_model" && fallback.state == "stopped" {
                fallback = status;
            }
        }
        (fallback, None)
    }

    async fn engine(&self, client: &reqwest::Client) -> &Engine {
        if let [only] = self.candidates.as_slice() {
            return &only.engine;
        }
        let (_, chosen) = self.resolve(client).await;
        &chosen.unwrap_or(&self.candidates[0]).engine
    }
}

pub async fn status(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let (mut status, _) = Chat::build(&state).await?.resolve(&state.http).await;
    if status.target.is_none() {
        status.target = Some(targets::effective_chat(&state.db).await?.into());
    }
    Ok(json(StatusCode::OK, &status))
}

fn json(status: StatusCode, value: &impl serde::Serialize) -> Response {
    json_response(status, serde_json::to_string(value).unwrap_or_default())
}

fn error_body(status: StatusCode, error: &str) -> Response {
    json(status, &json!({ "error": error }))
}

fn body_json(body: Option<Extension<ParsedBody>>) -> Option<Value> {
    match body {
        Some(Extension(ParsedBody::Json(value))) => Some(value),
        _ => None,
    }
}

pub async fn get_prompt(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    Ok(json(StatusCode::OK, &prompt::current(&state.db).await?))
}

pub async fn put_prompt(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    Ok(
        match prompt::update(&state.db, body_json(body).as_ref()).await? {
            Ok(updated) => json(StatusCode::OK, &updated),
            Err(prompt::Refusal::BadRequest) => error_body(StatusCode::BAD_REQUEST, "bad_request"),
            Err(prompt::Refusal::TooLong) => error_body(StatusCode::BAD_REQUEST, "too_long"),
            Err(prompt::Refusal::OutOfRange) => error_body(StatusCode::BAD_REQUEST, "out_of_range"),
        },
    )
}

pub async fn delete_prompt(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    Ok(json(StatusCode::OK, &prompt::clear(&state.db).await?))
}

pub async fn usage(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some(gateway) = &state.config.gateway else {
        return Ok(error_body(StatusCode::NOT_FOUND, "no_gateway"));
    };
    Ok(
        match usage::fetch(&state.http, gateway, &state.time_zone_name).await {
            Ok(report) => json(StatusCode::OK, &report),
            Err(error) => {
                tracing::warn!(%error, "gateway usage failed");
                error_body(StatusCode::BAD_GATEWAY, "gateway_unavailable")
            }
        },
    )
}

/// zod 3's `z.string().uuid()`.
fn is_uuid(text: &str) -> bool {
    let groups: Vec<&str> = text.split('-').collect();
    groups.len() == 5
        && groups.iter().zip([8, 4, 4, 4, 12]).all(|(group, length)| {
            group.len() == length && group.bytes().all(|b| b.is_ascii_hexdigit())
        })
}

pub async fn tool_result(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let body = body_json(body);
    let (Some(id), Some(result)) = (
        body.as_ref()
            .and_then(|b| b.get("id"))
            .and_then(Value::as_str)
            .filter(|id| is_uuid(id)),
        body.as_ref()
            .and_then(|b| b.get("result"))
            .and_then(Value::as_str)
            .filter(|result| js::utf16_len(result) <= TOOL_RESULT_MAX),
    ) else {
        return Ok(error_body(StatusCode::BAD_REQUEST, "bad_request"));
    };
    let waiting = state
        .pending_calls
        .lock()
        .ok()
        .and_then(|mut calls| calls.remove(id));
    Ok(match waiting {
        Some(reply) => {
            let _ = reply.send(result.to_owned());
            json(StatusCode::OK, &json!({ "ok": true }))
        }
        None => error_body(StatusCode::NOT_FOUND, "unknown_call"),
    })
}

struct ClientTools {
    tools: Vec<String>,
    roots: Vec<String>,
}

/// `chatBody`: user and assistant text messages, and the client's file tools.
fn parse_chat(body: Option<&Value>) -> Option<(Vec<Value>, Option<ClientTools>)> {
    let fields = body?.as_object()?;
    let messages = fields
        .get("messages")?
        .as_array()?
        .iter()
        .map(|message| {
            let role = message
                .get("role")?
                .as_str()
                .filter(|role| matches!(*role, "user" | "assistant"))?;
            let content = message.get("content")?.as_str()?;
            Some(json!({ "role": role, "content": content }))
        })
        .collect::<Option<Vec<_>>>()?;
    let strings = |value: &Value, max: usize| -> Option<Vec<String>> {
        let items = value.as_array()?;
        (items.len() <= max).then_some(())?;
        items
            .iter()
            .map(|item| {
                item.as_str()
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned)
            })
            .collect()
    };
    let client = match fields.get("client") {
        None => None,
        Some(client) => Some(ClientTools {
            tools: strings(client.get("tools")?, CONTRACTS.limits.client_tools_max)?,
            roots: strings(client.get("roots")?, CONTRACTS.limits.client_roots_max)?,
        }),
    };
    Some((messages, client))
}

/// The bindings plus the caller's file tools, which only it can run.
fn with_client_tools(
    mut bindings: Bindings,
    client: Option<&ClientTools>,
) -> (Bindings, HashSet<String>) {
    let Some(client) = client else {
        return (bindings, HashSet::new());
    };
    let offered: Vec<&Value> = CONTRACTS
        .tools
        .client
        .iter()
        .filter(|spec| client.tools.iter().any(|name| name == tool_name(spec)))
        .collect();
    if offered.is_empty() || client.roots.is_empty() {
        return (bindings, HashSet::new());
    }
    let names = offered
        .iter()
        .map(|spec| tool_name(spec).to_owned())
        .collect();
    bindings.tools.extend(offered.into_iter().cloned());
    let roots = client
        .roots
        .iter()
        .map(|root| format!("\"{root}\""))
        .collect::<Vec<_>>()
        .join(", ");
    bindings.system = format!(
        "{} {}",
        bindings.system,
        CONTRACTS
            .prompts
            .files_policy_template
            .replace("{roots}", &roots)
    );
    (bindings, names)
}

type Frames = mpsc::UnboundedSender<Bytes>;

fn frame(event: &str, data: &Value) -> Bytes {
    Bytes::from(format!("event: {event}\ndata: {data}\n\n"))
}

struct TurnTools {
    state: AppState,
    client_names: HashSet<String>,
    frames: Frames,
    cancel: CancellationToken,
}

impl TurnTools {
    async fn forward(&self, name: &str, args: &Value) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let (reply, result) = oneshot::channel();
        if let Ok(mut calls) = self.state.pending_calls.lock() {
            calls.insert(id.clone(), reply);
        }
        let _ = self.frames.send(frame(
            "client_tool",
            &json!({ "id": id, "name": name, "args": args }),
        ));
        let outcome = tokio::select! {
            result = result => result.unwrap_or_else(|_| "Stopped.".to_owned()),
            () = tokio::time::sleep(CLIENT_TOOL_TIMEOUT) => {
                "The desktop app did not answer this file request.".to_owned()
            }
            () = self.cancel.cancelled() => "Stopped.".to_owned(),
        };
        if let Ok(mut calls) = self.state.pending_calls.lock() {
            calls.remove(&id);
        }
        outcome
    }
}

impl ToolRunner for TurnTools {
    async fn run(&self, name: &str, args: &Value) -> String {
        if self.client_names.contains(name) {
            return self.forward(name, args).await;
        }
        ServerTools {
            tasks: &self.state.agent_tasks,
            weather: &self.state.http,
            time_zone: &self.state.time_zone,
        }
        .run(name, args)
        .await
    }
}

pub async fn chat(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: Option<Extension<ParsedBody>>,
) -> AppResult<Response> {
    auth::require(&state, &headers, &ip).await?;
    let Some((messages, client)) = parse_chat(body_json(body).as_ref()) else {
        return Ok(error_body(StatusCode::BAD_REQUEST, "bad_request"));
    };
    let turn = Chat::build(&state).await?;

    let (frames, queue) = mpsc::unbounded_channel::<Bytes>();
    let cancel = CancellationToken::new();
    let finished = CancellationToken::new();

    let keep_alive = frames.clone();
    let stop_keep_alive = finished.clone();
    tokio::spawn(async move {
        let mut interval =
            tokio::time::interval_at(tokio::time::Instant::now() + KEEP_ALIVE, KEEP_ALIVE);
        loop {
            tokio::select! {
                () = stop_keep_alive.cancelled() => break,
                _ = interval.tick() => {
                    if keep_alive.send(Bytes::from_static(b": keep-alive\n\n")).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let turn_cancel = cancel.clone();
    tokio::spawn(async move {
        let (bindings, client_names) = with_client_tools(
            Bindings {
                tools: CONTRACTS.tools.server.clone(),
                system: turn.system.clone(),
            },
            client.as_ref(),
        );
        let tools = TurnTools {
            state: state.clone(),
            client_names,
            frames: frames.clone(),
            cancel: turn_cancel.clone(),
        };
        let events = frames.clone();
        let emit = move |event: AgentEvent| {
            let data = serde_json::to_value(&event).unwrap_or(Value::Null);
            let _ = events.send(frame("agent", &data));
        };
        let engine = turn.engine(&state.http).await;
        match engine
            .run(
                &state.http,
                &messages,
                &bindings,
                &tools,
                &emit,
                &turn_cancel,
            )
            .await
        {
            Ok(()) => {
                let _ = frames.send(frame("done", &json!({})));
            }
            Err(TurnError::Failed(message)) if !turn_cancel.is_cancelled() => {
                tracing::error!(%message, "agent turn failed");
                let _ = frames.send(frame("error", &json!({ "message": message })));
            }
            Err(_) => {}
        }
        finished.cancel();
    });

    let guard = cancel.drop_guard();
    // Dropping the body (the client left) drops the guard, which cancels the turn.
    let stream = futures_util::stream::unfold((queue, guard), |(mut queue, guard)| async move {
        queue
            .recv()
            .await
            .map(|chunk| (Ok::<_, std::convert::Infallible>(chunk), (queue, guard)))
    });
    let mut response = Response::new(Body::from_stream(stream));
    let response_headers = response.headers_mut();
    response_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream"),
    );
    response_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response_headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
    Ok(response.into_response())
}
