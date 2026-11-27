//! The OpenAI-compatible tool loop shared with the web client
//! (`packages/shared/src/engine/OpenAiEngine.ts`), on the server.

use std::time::Duration;

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE};
use serde::Serialize;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::{contracts::CONTRACTS, js};

use super::{targets::Target, text::clean_answer};

const STEP_LIMIT_ANSWER: &str = "I hit the tool-step limit before finishing.";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Status {
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<Target>,
}

impl Status {
    fn state(state: &'static str) -> Self {
        Self {
            state,
            model: None,
            backend: None,
            target: None,
        }
    }

    #[must_use]
    pub fn is_ready(&self) -> bool {
        self.state == "ready"
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AgentEvent {
    Tool {
        name: String,
        args: Value,
        result: String,
    },
    Answer {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        truncated: Option<bool>,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum TurnError {
    /// The client left; nobody is waiting for an answer.
    Aborted,
    Failed(String),
}

/// Runs a tool call by name; every outcome is text for the model.
pub trait ToolRunner {
    fn run(&self, name: &str, args: &Value) -> impl Future<Output = String> + Send;
}

/// What a turn advertises: tool specs and the system prompt.
pub struct Bindings {
    pub tools: Vec<Value>,
    pub system: String,
}

/// How a backend reports and picks its model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineKind {
    /// Studio: reports what is resident and ignores the request's model id.
    Studio,
    /// A gateway route, not a resident model.
    Gateway,
    /// A llama.cpp router: per-model status, and an unloaded model loads on
    /// request.
    Router,
    /// Any OpenAI-compatible server: the listed model is the served one.
    Remote,
}

#[derive(Clone, Debug)]
pub struct Engine {
    pub base_url: String,
    /// Empty on a router or remote: the backend's loaded model is used.
    pub model: String,
    pub kind: EngineKind,
    pub api_key: Option<String>,
    pub label: String,
    pub max_tool_steps: usize,
    pub max_tokens: f64,
    pub status_timeout: Duration,
    pub request_timeout: Duration,
}

/// `normalizeBaseUrl`: a bare `host:port` gets `http://`.
#[must_use]
pub fn normalize_base_url(url: &str) -> String {
    let trimmed = js::trim(url).trim_end_matches('/');
    let has_scheme = trimmed.split_once("://").is_some_and(|(scheme, _)| {
        let mut chars = scheme.chars();
        chars
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    });
    if has_scheme {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    }
}

/// `clampMaxTokens`.
#[must_use]
pub fn clamp_max_tokens(value: f64) -> i64 {
    let limits = &CONTRACTS.limits;
    if !value.is_finite() {
        return limits.max_tokens_local;
    }
    #[allow(clippy::cast_possible_truncation)]
    let rounded = (value + 0.5).floor().clamp(-1e15, 1e15) as i64;
    rounded.clamp(limits.max_tokens_min, limits.max_tokens_max)
}

/// A `/v1/models` listing JavaScript could not read: the status is `stopped`.
#[derive(Debug, PartialEq, Eq)]
pub struct ListingError;

/// `pickLoadedModel`, or `Err` where reading the listing throws.
///
/// # Errors
///
/// Where reading the listing would throw in JavaScript.
pub fn pick_loaded(entries: &[Value]) -> Result<Option<String>, ListingError> {
    if entries.iter().any(Value::is_null) {
        return Err(ListingError);
    }
    let id = |entry: &Value| entry.get("id").and_then(Value::as_str).map(str::to_owned);
    let loaded = entries
        .iter()
        .find(|entry| entry.get("loaded") == Some(&Value::Bool(true)));
    let marks_loaded = entries
        .iter()
        .any(|entry| entry.get("loaded").is_some_and(Value::is_boolean));
    Ok(loaded.and_then(id).or_else(|| {
        if marks_loaded {
            None
        } else {
            entries.first().and_then(id)
        }
    }))
}

/// `servingBackend`, or `Err` where reading the listing throws.
///
/// # Errors
///
/// Where reading the listing would throw in JavaScript.
pub fn serving_backend(entries: &[Value], model: &str) -> Result<Option<String>, ListingError> {
    let entry = entries
        .iter()
        .find(|entry| entry.get("id").and_then(Value::as_str) == Some(model));
    match entry.and_then(|entry| entry.get("owned_by")) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(owner)) => {
            let owner = js::trim(owner);
            Ok(match owner {
                "" => None,
                "llamacpp" => Some("llama.cpp".to_owned()),
                other => Some(other.to_owned()),
            })
        }
        Some(_) => Err(ListingError),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RouterStatus {
    Unloaded,
    Loading,
    Loaded,
    Failed,
}

/// A llama.cpp router entry's `status`. Plain listings carry none: served.
#[must_use]
pub fn router_status(entry: &Value) -> RouterStatus {
    let Some(status) = entry.get("status") else {
        return RouterStatus::Loaded;
    };
    if status.get("failed") == Some(&Value::Bool(true)) {
        return RouterStatus::Failed;
    }
    match status.get("value").and_then(Value::as_str) {
        Some("loaded") => RouterStatus::Loaded,
        Some("loading" | "downloading") => RouterStatus::Loading,
        _ => RouterStatus::Unloaded,
    }
}

struct Reply {
    content: Value,
    tool_calls: Vec<Value>,
    finish: Option<String>,
}

impl Engine {
    fn authorize(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.api_key {
            Some(key) => request.header(AUTHORIZATION, format!("Bearer {key}")),
            None => request,
        }
    }

    /// Backend readiness. Never fails; reports a state.
    pub async fn status(&self, client: &reqwest::Client) -> Status {
        let request = self
            .authorize(client.get(format!("{}/v1/models", self.base_url)))
            .timeout(self.status_timeout);
        let Ok(response) = request.send().await else {
            return Status::state("stopped");
        };
        if matches!(response.status().as_u16(), 401 | 403) {
            return Status::state("unauthorized");
        }
        if !response.status().is_success() {
            return Status::state("stopped");
        }
        let Ok(body) = response.bytes().await else {
            return Status::state("stopped");
        };
        let Ok(body) = serde_json::from_slice::<Value>(&body) else {
            return Status::state("stopped");
        };
        let entries = match body.get("data") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(entries)) => entries.clone(),
            Some(_) => return Status::state("stopped"),
        };
        if matches!(
            self.kind,
            EngineKind::Gateway | EngineKind::Router | EngineKind::Remote
        ) && entries.iter().any(Value::is_null)
        {
            return Status::state("stopped");
        }
        let listed = |id: &str| {
            entries
                .iter()
                .find(|entry| entry.get("id").and_then(Value::as_str) == Some(id))
        };
        let model = match self.kind {
            EngineKind::Gateway => listed(&self.model).map(|_| self.model.clone()),
            EngineKind::Studio => match pick_loaded(&entries) {
                Ok(model) => model,
                Err(ListingError) => return Status::state("stopped"),
            },
            EngineKind::Router => {
                if self.model.is_empty() {
                    entries
                        .iter()
                        .find(|entry| router_status(entry) == RouterStatus::Loaded)
                        .and_then(|entry| entry.get("id").and_then(Value::as_str))
                        .map(str::to_owned)
                } else {
                    match listed(&self.model).map(router_status) {
                        None | Some(RouterStatus::Failed) => None,
                        Some(RouterStatus::Loading) => {
                            return Status {
                                state: "loading",
                                model: Some(self.model.clone()),
                                backend: Some("llama.cpp".to_owned()),
                                target: None,
                            };
                        }
                        Some(_) => Some(self.model.clone()),
                    }
                }
            }
            EngineKind::Remote => {
                if self.model.is_empty() {
                    entries
                        .first()
                        .and_then(|entry| entry.get("id").and_then(Value::as_str))
                        .map(str::to_owned)
                } else {
                    listed(&self.model).map(|_| self.model.clone())
                }
            }
        };
        let Some(model) = model else {
            return Status::state("no_model");
        };
        let backend = if self.kind == EngineKind::Gateway {
            None
        } else {
            match serving_backend(&entries, &model) {
                Ok(backend) => backend,
                Err(ListingError) => return Status::state("stopped"),
            }
        };
        Status {
            state: "ready",
            model: Some(model),
            backend,
            target: None,
        }
    }

    /// The prompt plus what this turn actually runs on, read from the backend,
    /// and the model id to request.
    async fn system_with_identity(
        &self,
        client: &reqwest::Client,
        system: &str,
    ) -> (String, String) {
        let status = self.status(client).await;
        let request_model = match self.kind {
            EngineKind::Router | EngineKind::Remote if self.model.is_empty() => {
                status.model.clone().unwrap_or_default()
            }
            _ => self.model.clone(),
        };
        let Some(model) = status.model.filter(|_| status.state == "ready") else {
            return (system.to_owned(), request_model);
        };
        (self.identity(system, &model, status.backend), request_model)
    }

    fn identity(&self, system: &str, model: &str, backend: Option<String>) -> String {
        if self.kind == EngineKind::Gateway {
            return format!(
                "{system}\n\nYou are reached through \"{model}\", a route on the {} backend that can hand each request to a different underlying model, so you cannot know which model is writing this reply. If the user asks which model, backend, or version they are talking to, say exactly that and do not name or guess a specific model.",
                self.label
            );
        }
        let backend = backend.unwrap_or_else(|| self.label.clone());
        format!(
            "{system}\n\nYou are currently running as the model \"{model}\", served by the {backend} backend. If the user asks which model, backend, or version they are talking to, answer with exactly that and nothing invented."
        )
    }

    /// One tool-using turn: call the model, run its tool calls, feed the
    /// results back, until it answers or the step limit.
    pub async fn run(
        &self,
        client: &reqwest::Client,
        messages: &[Value],
        bindings: &Bindings,
        tools: &impl ToolRunner,
        emit: &(dyn Fn(AgentEvent) + Send + Sync),
        cancel: &CancellationToken,
    ) -> Result<(), TurnError> {
        let (system, model) = self.system_with_identity(client, &bindings.system).await;
        let mut convo = vec![json!({ "role": "system", "content": system })];
        convo.extend(messages.iter().cloned());

        for _ in 0..self.max_tool_steps {
            let reply = self
                .complete(client, &model, &convo, &bindings.tools, cancel)
                .await?;
            if reply.tool_calls.is_empty() {
                let text = clean_answer(reply.content.as_str().unwrap_or_default());
                let truncated = (reply.finish.as_deref() == Some("length")).then_some(true);
                emit(AgentEvent::Answer { text, truncated });
                return Ok(());
            }
            let content = match reply.content {
                Value::Null => Value::String(String::new()),
                other => other,
            };
            convo.push(json!({
                "role": "assistant",
                "content": content,
                "tool_calls": reply.tool_calls,
            }));
            for call in &reply.tool_calls {
                let function = call.get("function");
                let name = function
                    .and_then(|f| f.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("undefined")
                    .to_owned();
                let args = match function.and_then(|f| f.get("arguments")) {
                    Some(Value::String(text)) if !text.is_empty() => {
                        serde_json::from_str(text).unwrap_or_else(|_| json!({}))
                    }
                    _ => json!({}),
                };
                let result = tools.run(&name, &args).await;
                emit(AgentEvent::Tool {
                    name,
                    args,
                    result: result.clone(),
                });
                let mut message = json!({ "role": "tool" });
                if let Some(id) = call.get("id").filter(|id| !id.is_null()) {
                    message["tool_call_id"] = id.clone();
                }
                message["content"] = Value::String(result);
                convo.push(message);
            }
        }
        emit(AgentEvent::Answer {
            text: STEP_LIMIT_ANSWER.to_owned(),
            truncated: None,
        });
        Ok(())
    }

    async fn complete(
        &self,
        client: &reqwest::Client,
        model: &str,
        convo: &[Value],
        tools: &[Value],
        cancel: &CancellationToken,
    ) -> Result<Reply, TurnError> {
        if cancel.is_cancelled() {
            return Err(TurnError::Aborted);
        }
        let body = json!({
            "model": model,
            "messages": convo,
            "tools": tools,
            "tool_choice": "auto",
            "max_tokens": clamp_max_tokens(self.max_tokens),
            "temperature": 0,
        });
        let request = self
            .authorize(client.post(format!("{}/v1/chat/completions", self.base_url)))
            .header(CONTENT_TYPE, "application/json")
            .timeout(self.request_timeout)
            .body(body.to_string());
        let exchange = async {
            let response = request.send().await.map_err(|error| self.failure(&error))?;
            if !response.status().is_success() {
                return Err(TurnError::Failed(format!(
                    "{} responded {}",
                    self.label,
                    response.status().as_u16()
                )));
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|error| self.failure(&error))?;
            serde_json::from_slice::<Value>(&bytes).map_err(|_| {
                TurnError::Failed(format!(
                    "the {} backend sent a reply that is not JSON",
                    self.label
                ))
            })
        };
        let body = tokio::select! {
            () = cancel.cancelled() => return Err(TurnError::Aborted),
            body = exchange => body?,
        };
        let choice = body.get("choices").and_then(|choices| choices.get(0));
        let message = choice.and_then(|choice| choice.get("message"));
        Ok(Reply {
            content: message
                .and_then(|m| m.get("content"))
                .cloned()
                .unwrap_or(Value::Null),
            tool_calls: message
                .and_then(|m| m.get("tool_calls"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            finish: choice
                .and_then(|choice| choice.get("finish_reason"))
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }

    fn failure(&self, error: &reqwest::Error) -> TurnError {
        if error.is_timeout() {
            #[allow(clippy::cast_precision_loss)]
            let seconds = (self.request_timeout.as_millis() as f64 / 1000.0 + 0.5).floor();
            TurnError::Failed(format!(
                "the {} backend did not respond within {}s — it may be loading a model, busy training, or wedged",
                self.label,
                js::number_to_json(seconds)
            ))
        } else {
            TurnError::Failed("fetch failed".to_owned())
        }
    }
}
