//! Behaviour that needs a controlled clock or direct inspection.

#![allow(clippy::unwrap_used)]

use std::sync::{
    Arc,
    atomic::{AtomicI64, Ordering},
};

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use penumbra_server::{
    clock::Clock, config::Config, db::Db, routes, state::AppState, sync::store::instance_id,
};
use serde_json::{Value, json};
use tower::ServiceExt;

struct FakeClock(AtomicI64);

impl Clock for FakeClock {
    fn now_ms(&self) -> i64 {
        self.0.load(Ordering::SeqCst)
    }
}

struct Harness {
    app: Router,
    clock: Arc<FakeClock>,
    _dir: tempfile::TempDir,
}

async fn harness() -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let (db, _thread) = Db::open(&dir.path().join("server.db")).unwrap();
    let server_id = instance_id(&db).await.unwrap();
    let clock = Arc::new(FakeClock(AtomicI64::new(1_767_225_600_000)));
    let config = Config::from_env(|_| None).unwrap();
    let app = routes::router(AppState::new(config, db, server_id, clock.clone()));
    Harness {
        app,
        clock,
        _dir: dir,
    }
}

async fn send(app: &Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, body)
}

fn json_request(method: &str, uri: &str, body: &Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn row(id: &str, title: &str, updated_at: &str) -> Value {
    json!({
        "id": id, "userId": "local", "title": title, "status": "todo",
        "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": updated_at,
        "deletedAt": null, "rev": null,
    })
}

#[tokio::test]
async fn records_device_use_at_most_every_20_seconds() {
    let Harness { app, clock, .. } = harness().await;
    let (status, issued) = send(
        &app,
        json_request("POST", "/auth/devices", &json!({ "label": "Phone" })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let token = issued["token"].as_str().unwrap().to_owned();
    let last_seen = |clock_ms: i64| {
        clock.0.store(clock_ms, Ordering::SeqCst);
        let request = Request::builder()
            .uri("/auth/devices")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        let app = app.clone();
        async move {
            let (status, devices) = send(&app, request).await;
            assert_eq!(status, StatusCode::OK);
            devices[0]["lastSeenAt"].as_str().unwrap().to_owned()
        }
    };

    let start = 1_767_225_600_000;
    let first = last_seen(start).await;
    assert_eq!(first, "2026-01-01T00:00:00.000Z");
    assert_eq!(last_seen(start + 19_999).await, first);
    assert_eq!(last_seen(start + 20_000).await, "2026-01-01T00:00:20.000Z");
}

#[tokio::test]
async fn limits_a_body_without_a_declared_length() {
    let Harness { app, .. } = harness().await;
    let oversized = vec![b' '; 16 * 1024 * 1024 + 1];
    let chunks: Vec<Result<axum::body::Bytes, std::io::Error>> = oversized
        .chunks(64 * 1024)
        .map(|chunk| Ok(axum::body::Bytes::copy_from_slice(chunk)))
        .collect();
    let request = Request::builder()
        .method("POST")
        .uri("/sync/tasks")
        .header("content-type", "application/json")
        .body(Body::from_stream(futures_util::stream::iter(chunks)))
        .unwrap();
    let (status, body) = send(&app, request).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body["code"], "FST_ERR_CTP_BODY_TOO_LARGE");
}

#[tokio::test]
async fn applies_rows_in_order_within_one_push() {
    let Harness { app, .. } = harness().await;
    let rows = json!({ "rows": [
        row("a", "newer", "2026-01-02T00:00:00.000Z"),
        row("a", "older", "2026-01-01T00:00:00.000Z"),
        row("b", "only", "2026-01-01T00:00:00.000Z"),
    ]});
    let (status, pushed) = send(&app, json_request("POST", "/sync/tasks", &rows)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(pushed["cursor"], 2);

    let pull = Request::builder()
        .uri("/sync/tasks?since=0")
        .body(Body::empty())
        .unwrap();
    let (_, pulled) = send(&app, pull).await;
    let titles: Vec<&str> = pulled["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, ["newer", "only"]);
}
