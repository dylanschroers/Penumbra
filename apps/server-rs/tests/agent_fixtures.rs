//! Agent behaviour recorded from the Node implementation
//! (`pnpm contracts` writes `contracts/agent-fixtures.json`).

#![allow(clippy::unwrap_used)]

use std::sync::{Arc, Mutex};

use penumbra_server::{
    agent::{
        engine::{clamp_max_tokens, normalize_base_url, pick_loaded, serving_backend},
        text::clean_answer,
        tools::ServerTools,
        weather::{self, FetchError, JsonSource},
    },
    clock::Clock,
    db::Db,
    sync::{agent_tasks::AgentTasks, model::SyncTask, store},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixtures {
    time_zone: String,
    seed: Vec<Value>,
    tools: Vec<ToolCase>,
    answers: Vec<AnswerCase>,
    weather: Vec<WeatherCase>,
    clamp_max_tokens: Vec<ClampCase>,
    base_urls: Vec<UrlCase>,
    catalogs: Vec<CatalogCase>,
}

#[derive(Deserialize)]
struct ToolCase {
    name: String,
    args: Value,
    result: String,
    tasks: Vec<Value>,
}

#[derive(Deserialize)]
struct AnswerCase {
    content: String,
    text: String,
}

#[derive(Deserialize)]
struct WeatherCase {
    name: String,
    location: String,
    geocode: Value,
    forecast: Value,
    urls: Vec<String>,
    result: String,
}

#[derive(Deserialize)]
struct ClampCase {
    value: Value,
    clamped: i64,
}

#[derive(Deserialize)]
struct UrlCase {
    url: String,
    normalized: String,
}

#[derive(Deserialize)]
struct CatalogCase {
    entries: Vec<Value>,
    model: Option<String>,
    backend: Option<String>,
}

fn fixtures() -> Fixtures {
    serde_json::from_str(include_str!("../../../contracts/agent-fixtures.json")).unwrap()
}

struct FixedClock;

impl Clock for FixedClock {
    fn now_ms(&self) -> i64 {
        1_767_571_200_000
    }
}

struct Offline;

impl JsonSource for Offline {
    async fn get_json(&self, _url: &str) -> Result<Value, FetchError> {
        Err(FetchError::Other)
    }
}

fn seed_row(seed: &Value) -> SyncTask {
    let text = |key: &str, default: &str| {
        seed.get(key)
            .and_then(Value::as_str)
            .unwrap_or(default)
            .to_owned()
    };
    SyncTask {
        id: text("id", ""),
        user_id: "local".to_owned(),
        title: text("title", ""),
        notes: None,
        priority: text("priority", "medium"),
        status: text("status", "todo"),
        due_at: None,
        created_at: text("createdAt", ""),
        updated_at: "2026-01-05T00:00:00.000Z".to_owned(),
        deleted_at: None,
        rev: None,
    }
}

#[tokio::test]
async fn tools_match_the_node_bindings() {
    let fixtures = fixtures();
    let zone = jiff::tz::TimeZone::get(&fixtures.time_zone).unwrap();
    for case in fixtures.tools {
        let dir = tempfile::tempdir().unwrap();
        let (db, _thread) = Db::open(&dir.path().join("server.db")).unwrap();
        store::push(&db, fixtures.seed.iter().map(seed_row).collect())
            .await
            .unwrap();
        let tasks = AgentTasks::new(db.clone(), Arc::new(FixedClock));
        let tools = ServerTools {
            tasks: &tasks,
            weather: &Offline,
            time_zone: &zone,
        };

        let result = tools.run(&case.name, &case.args).await;
        assert_eq!(result, case.result, "{} {}", case.name, case.args);

        let seeded: Vec<&str> = fixtures
            .seed
            .iter()
            .filter_map(|row| row["id"].as_str())
            .collect();
        let actual: Vec<Value> = store::pull::<SyncTask>(&db, 0.0)
            .await
            .unwrap()
            .into_iter()
            .map(|task| {
                json!({
                    "id": if seeded.contains(&task.id.as_str()) { task.id.clone() } else { "new".to_owned() },
                    "title": task.title,
                    "notes": task.notes,
                    "priority": task.priority,
                    "status": task.status,
                    "dueAt": task.due_at,
                    "deleted": task.deleted_at.is_some(),
                })
            })
            .collect();
        assert_eq!(actual, case.tasks, "{} {}", case.name, case.args);
    }
}

#[test]
fn answers_are_cleaned_like_node() {
    for case in fixtures().answers {
        assert_eq!(clean_answer(&case.content), case.text, "{:?}", case.content);
    }
}

struct Replay {
    replies: Vec<Value>,
    urls: Mutex<Vec<String>>,
}

impl JsonSource for Replay {
    async fn get_json(&self, url: &str) -> Result<Value, FetchError> {
        let index = {
            let mut urls = self.urls.lock().unwrap();
            urls.push(url.to_owned());
            urls.len() - 1
        };
        let reply = self.replies.get(index).cloned().unwrap_or(Value::Null);
        if let Some(kind) = reply.get("throws").and_then(Value::as_str) {
            return Err(if kind == "timeout" {
                FetchError::Timeout
            } else {
                FetchError::Other
            });
        }
        let status = reply["status"].as_u64().unwrap();
        if !(200..300).contains(&status) {
            return Err(FetchError::Status(u16::try_from(status).unwrap()));
        }
        match reply.get("raw").and_then(Value::as_str) {
            Some(raw) => serde_json::from_str(raw).map_err(|_| FetchError::Other),
            None => Ok(reply.get("body").cloned().unwrap_or_else(|| json!({}))),
        }
    }
}

#[tokio::test]
async fn weather_matches_the_node_tool() {
    for case in fixtures().weather {
        let source = Replay {
            replies: vec![case.geocode, case.forecast],
            urls: Mutex::new(Vec::new()),
        };
        let result = weather::report(&source, &case.location).await;
        assert_eq!(result, case.result, "{}", case.name);
        assert_eq!(*source.urls.lock().unwrap(), case.urls, "{}", case.name);
    }
}

#[test]
fn small_helpers_match_node() {
    let fixtures = fixtures();
    for case in fixtures.clamp_max_tokens {
        let value = match &case.value {
            Value::String(token) if token == "NaN" => f64::NAN,
            Value::String(_) => f64::INFINITY,
            number => number.as_f64().unwrap(),
        };
        assert_eq!(clamp_max_tokens(value), case.clamped, "{value}");
    }
    for case in fixtures.base_urls {
        assert_eq!(
            normalize_base_url(&case.url),
            case.normalized,
            "{:?}",
            case.url
        );
    }
    for case in fixtures.catalogs {
        let model = pick_loaded(&case.entries).unwrap();
        assert_eq!(model, case.model, "{:?}", case.entries);
        let backend = model.and_then(|model| serving_backend(&case.entries, &model).unwrap());
        assert_eq!(backend, case.backend, "{:?}", case.entries);
    }
}
