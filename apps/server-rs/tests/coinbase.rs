//! The Coinbase route against a stand-in Coinbase that checks every token.

#![allow(clippy::unwrap_used)]

use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};

use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use http_body_util::BodyExt;
use p256::{
    SecretKey,
    ecdsa::{Signature, SigningKey, VerifyingKey, signature::Verifier as _},
};
use penumbra_server::{
    clock::SystemClock,
    config::Config,
    db::Db,
    finances::coinbase::Coinbase,
    routes,
    state::{AppState, http_client},
    sync::store::instance_id,
};
use serde_json::{Value, json};
use tower::ServiceExt;

#[derive(Clone)]
struct Fake {
    key: VerifyingKey,
    can_trade: Arc<AtomicBool>,
    calls: Arc<AtomicUsize>,
}

async fn check_token(State(fake): State<Fake>, request: Request, next: Next) -> Response {
    fake.calls.fetch_add(1, Ordering::SeqCst);
    let token = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or_default()
        .to_owned();
    let parts: Vec<&str> = token.split('.').collect();
    let ok = parts.len() == 3 && {
        let claims: Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
        let signature = Signature::from_slice(&URL_SAFE_NO_PAD.decode(parts[2]).unwrap()).unwrap();
        claims["uri"] == format!("GET api.coinbase.com{}", request.uri().path())
            && fake
                .key
                .verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &signature)
                .is_ok()
    };
    if !ok {
        return (StatusCode::UNAUTHORIZED, "bad token").into_response();
    }
    next.run(request).await
}

fn json_body(value: &Value) -> Response {
    (
        [(header::CONTENT_TYPE, "application/json")],
        value.to_string(),
    )
        .into_response()
}

async fn fake_coinbase(fake: Fake) -> String {
    let perms = fake.can_trade.clone();
    let app = Router::new()
        .route(
            "/api/v3/brokerage/key_permissions",
            get(move || {
                let can_trade = perms.load(Ordering::SeqCst);
                async move {
                    json_body(&json!({ "can_view": true, "can_trade": can_trade,
                        "can_transfer": false, "portfolio_type": "DEFAULT" }))
                }
            }),
        )
        .route(
            "/api/v3/brokerage/accounts",
            get(|| async {
                json_body(&json!({ "has_next": false, "cursor": "", "accounts": [
                    { "currency": "BTC", "type": "ACCOUNT_TYPE_CRYPTO",
                      "available_balance": { "value": "0.03" }, "hold": { "value": "0" } },
                    { "currency": "USD", "type": "ACCOUNT_TYPE_FIAT",
                      "available_balance": { "value": "10.00" }, "hold": { "value": "0" } }
                ]}))
            }),
        )
        .route(
            "/v2/accounts",
            get(|request: Request| async move {
                if request.uri().query() == Some("limit=100") {
                    json_body(&json!({
                        "pagination": { "next_uri": "/v2/accounts?limit=100&starting_after=w1" },
                        "data": [{ "id": "w1", "type": "wallet", "currency": { "code": "BTC" } }] }))
                } else {
                    json_body(&json!({ "pagination": { "next_uri": null },
                        "data": [{ "id": "cash", "type": "fiat", "currency": { "code": "USD" } }] }))
                }
            }),
        )
        .route(
            "/v2/accounts/w1/transactions",
            get(|| async {
                json_body(&json!({ "pagination": { "next_uri": null }, "data": [
                    { "id": "t2", "type": "send", "status": "completed",
                      "created_at": "2026-02-01T00:00:00Z",
                      "amount": { "amount": "-0.01", "currency": "BTC" },
                      "native_amount": { "amount": "-600.00", "currency": "USD" } },
                    { "id": "t1", "type": "buy", "status": "completed",
                      "created_at": "2026-01-01T00:00:00Z",
                      "amount": { "amount": "0.04", "currency": "BTC" },
                      "native_amount": { "amount": "2000.00", "currency": "USD" } }
                ]}))
            }),
        )
        .route(
            "/api/v3/brokerage/best_bid_ask",
            get(|| async {
                json_body(&json!({ "pricebooks": [{ "product_id": "BTC-USD",
                    "bids": [{ "price": "90000.00", "size": "1" }],
                    "asks": [{ "price": "90002.00", "size": "1" }] }] }))
            }),
        )
        .layer(from_fn_with_state(fake, check_token));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}")
}

struct Harness {
    app: Router,
    fake: Fake,
    _dir: tempfile::TempDir,
}

async fn harness(connected: bool) -> Harness {
    let secret = SecretKey::from_slice(&[9; 32]).unwrap();
    let signing = SigningKey::from(secret);
    let fake = Fake {
        key: VerifyingKey::from(&signing),
        can_trade: Arc::default(),
        calls: Arc::default(),
    };
    let base_url = fake_coinbase(fake.clone()).await;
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
        state.coinbase = Some(Arc::new(Coinbase::new(
            "organizations/o/apiKeys/k".into(),
            signing,
            base_url,
            http_client(),
        )));
    }
    Harness {
        app: routes::router(state),
        fake,
        _dir: dir,
    }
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
async fn returns_balances_trades_and_prices() {
    let Harness { app, fake, .. } = harness(true).await;
    let (status, body) = get_json(&app, "/finances/coinbase").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["balances"],
        json!([{ "symbol": "BTC", "qtyE8": 3_000_000 }])
    );
    assert_eq!(body["prices"], json!({ "BTC": 9_000_100.0 }));
    let trades = body["trades"].as_array().unwrap();
    let ids: Vec<&str> = trades.iter().map(|t| t["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["cb:t1", "cb:t2"]);
    assert_eq!(trades[0]["side"], "buy");
    assert_eq!(trades[0]["priceCents"], 5_000_000.0);
    assert_eq!(trades[0]["account"], "Coinbase");
    assert_eq!(trades[1]["side"], "out");
    assert!(body["asOf"].as_str().is_some());

    let before = fake.calls.load(Ordering::SeqCst);
    get_json(&app, "/finances/coinbase").await;
    assert_eq!(
        fake.calls.load(Ordering::SeqCst),
        before,
        "served from cache"
    );
    get_json(&app, "/finances/coinbase?refresh=1").await;
    assert!(
        fake.calls.load(Ordering::SeqCst) > before,
        "refresh asks again"
    );
}

#[tokio::test]
async fn refuses_a_key_that_can_trade() {
    let Harness { app, fake, .. } = harness(true).await;
    fake.can_trade.store(true, Ordering::SeqCst);
    let (status, body) = get_json(&app, "/finances/coinbase").await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert!(body["message"].as_str().unwrap().contains("view-only"));
    assert_eq!(
        fake.calls.load(Ordering::SeqCst),
        1,
        "nothing past the check"
    );
}

#[tokio::test]
async fn says_when_not_set_up() {
    let Harness { app, .. } = harness(false).await;
    let (status, body) = get_json(&app, "/finances/coinbase").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not_configured");
}
