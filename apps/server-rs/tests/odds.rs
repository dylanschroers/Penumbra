//! The odds route against a stand-in odds feed.

#![allow(clippy::unwrap_used)]

use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering},
};

use axum::{
    Router,
    body::Body,
    extract::{Path, Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use http_body_util::BodyExt;
use penumbra_server::{
    clock::SystemClock,
    config::Config,
    db::Db,
    finances::odds::{OddsFeed, OddsSettings},
    routes,
    state::{AppState, http_client},
    sync::store::instance_id,
};
use serde_json::{Value, json};
use tower::ServiceExt;

const KEY: &str = "secretkey123";

#[derive(Clone, Default)]
struct Fake {
    calls: Arc<AtomicUsize>,
    status: Arc<AtomicU16>,
    failing_sport: Arc<AtomicBool>,
}

fn commence() -> String {
    (jiff::Timestamp::now() + jiff::SignedDuration::from_hours(5)).to_string()
}

fn updated() -> String {
    (jiff::Timestamp::now() - jiff::SignedDuration::from_mins(2)).to_string()
}

async fn odds(State(fake): State<Fake>, Path(sport): Path<String>, request: Request) -> Response {
    fake.calls.fetch_add(1, Ordering::SeqCst);
    let query: Vec<(String, String)> =
        form_urlencoded::parse(request.uri().query().unwrap_or_default().as_bytes())
            .into_owned()
            .collect();
    let param = |name: &str| {
        query
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    };
    if param("apiKey") != Some(KEY) {
        return (StatusCode::UNAUTHORIZED, "bad key").into_response();
    }
    if sport == "icehockey_nhl" && fake.failing_sport.load(Ordering::SeqCst) {
        return (StatusCode::UNPROCESSABLE_ENTITY, "unknown sport").into_response();
    }
    let status = fake.status.load(Ordering::SeqCst);
    if status != 0 {
        return (StatusCode::from_u16(status).unwrap(), "nope").into_response();
    }
    assert_eq!(param("bookmakers"), Some("fanduel,kalshi"));
    assert_eq!(param("markets"), Some("h2h"));
    assert_eq!(param("oddsFormat"), Some("decimal"));
    assert_eq!(param("includeBetLimits"), Some("true"));
    let body = if sport == "basketball_nba" {
        json!([{ "id": "e1", "sport_key": "basketball_nba", "commence_time": commence(),
            "home_team": "Knicks", "away_team": "Celtics", "bookmakers": [
                { "key": "fanduel", "title": "FanDuel", "markets": [{ "key": "h2h",
                  "last_update": updated(), "outcomes": [
                    { "name": "Knicks", "price": 2.2 }, { "name": "Celtics", "price": 1.7 }] }] },
                { "key": "kalshi", "title": "Kalshi", "markets": [{ "key": "h2h",
                  "last_update": updated(), "outcomes": [
                    { "name": "Knicks", "price": 1.9 }, { "name": "Celtics", "price": 2.05 }] }] }
            ] }])
    } else {
        json!([])
    };
    (
        [
            (header::CONTENT_TYPE.as_str(), "application/json"),
            ("x-requests-remaining", "480"),
            ("x-requests-used", "20"),
        ],
        body.to_string(),
    )
        .into_response()
}

async fn fake_feed(fake: Fake) -> String {
    let app = Router::new()
        .route("/v4/sports/{sport}/odds", get(odds))
        .with_state(fake);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}")
}

async fn harness(connected: bool, key: &str) -> (Router, Fake, tempfile::TempDir) {
    let fake = Fake::default();
    let base_url = fake_feed(fake.clone()).await;
    let dir = tempfile::tempdir().unwrap();
    let (db, _thread) = Db::open(&dir.path().join("server.db")).unwrap();
    let server_id = instance_id(&db).await.unwrap();
    let mut state = AppState::new(
        Config::from_env(|_| None).unwrap(),
        db,
        server_id,
        Arc::new(SystemClock),
    );
    if connected {
        state.odds = Some(Arc::new(OddsFeed::new(
            key.to_owned(),
            OddsSettings {
                sports: vec!["basketball_nba".into(), "icehockey_nhl".into()],
                bookmakers: vec!["fanduel".into(), "kalshi".into()],
                markets: vec!["h2h".into()],
                fees: std::collections::BTreeMap::new(),
            },
            base_url,
            http_client(),
        )));
    }
    (routes::router(state), fake, dir)
}

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let request = axum::http::Request::builder()
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn returns_arbs_quota_and_serves_from_cache() {
    let (app, fake, _dir) = harness(true, KEY).await;
    let (status, body) = get_json(&app, "/finances/odds").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["events"], 1);
    assert_eq!(body["quota"], json!({ "remaining": 480, "used": 20 }));
    assert_eq!(body["books"], json!(["fanduel", "kalshi"]));
    let arbs = body["arbs"].as_array().unwrap();
    assert_eq!(arbs.len(), 1);
    assert_eq!(arbs[0]["sport"], "NBA");
    assert_eq!(arbs[0]["event"], "Celtics at Knicks");
    let legs: Vec<(&str, &str)> = arbs[0]["legs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|leg| {
            (
                leg["bookTitle"].as_str().unwrap(),
                leg["outcome"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(legs, [("Kalshi", "Celtics"), ("FanDuel", "Knicks")]);
    assert!(arbs[0]["margin"].as_f64().unwrap() > 0.0);
    assert!(!body.to_string().contains(KEY));
    assert_eq!(fake.calls.load(Ordering::SeqCst), 2, "one call per sport");

    get_json(&app, "/finances/odds").await;
    get_json(&app, "/finances/odds?refresh=1").await;
    assert_eq!(
        fake.calls.load(Ordering::SeqCst),
        2,
        "the cache, and no refresh within a minute"
    );
}

#[tokio::test]
async fn a_refused_key_is_a_bad_gateway_that_does_not_echo_the_key() {
    let (app, _, _dir) = harness(true, "wrongkey999").await;
    let (status, body) = get_json(&app, "/finances/odds").await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert!(
        body["message"]
            .as_str()
            .unwrap()
            .contains("refused the key")
    );
    assert!(!body.to_string().contains("wrongkey999"));
}

#[tokio::test]
async fn a_sport_the_feed_fails_on_is_skipped_and_named() {
    let (app, fake, _dir) = harness(true, KEY).await;
    fake.failing_sport.store(true, Ordering::SeqCst);
    let (status, body) = get_json(&app, "/finances/odds").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["arbs"].as_array().unwrap().len(), 1);
    assert_eq!(body["skipped"][0]["sport"], "icehockey_nhl");
    assert!(
        body["skipped"][0]["reason"]
            .as_str()
            .unwrap()
            .contains("422 for icehockey_nhl")
    );
}

#[tokio::test]
async fn fails_when_every_sport_fails() {
    let (app, fake, _dir) = harness(true, KEY).await;
    fake.status.store(422, Ordering::SeqCst);
    let (status, _) = get_json(&app, "/finances/odds").await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn says_when_not_set_up() {
    let (app, _, _dir) = harness(false, KEY).await;
    let (status, body) = get_json(&app, "/finances/odds").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not_configured");
}
