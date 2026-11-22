//! How much of a gateway's provider limits is spent, from `GoModel`'s own
//! counters (the free providers report nothing back).

use std::time::Duration;

use reqwest::header::AUTHORIZATION;
use serde_json::{Map, Value, json};

use super::GatewayConfig;
use super::engine::normalize_base_url;

const TIMEOUT: Duration = Duration::from_secs(3);

async fn get(
    client: &reqwest::Client,
    gateway: &GatewayConfig,
    path: &str,
    time_zone: Option<&str>,
) -> Result<Value, String> {
    let mut request = client
        .get(format!("{}{path}", normalize_base_url(&gateway.base_url)))
        .timeout(TIMEOUT);
    if let Some(key) = &gateway.api_key {
        request = request.header(AUTHORIZATION, format!("Bearer {key}"));
    }
    if let Some(zone) = time_zone {
        request = request.header("X-GoModel-Timezone", zone);
    }
    let response = request.send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "gateway {path} responded {}",
            response.status().as_u16()
        ));
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}

/// `?? 0`: absent and null both count as zero.
fn or_zero(value: Option<&Value>) -> Value {
    value
        .filter(|value| !value.is_null())
        .cloned()
        .unwrap_or_else(|| json!(0))
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

pub async fn fetch(
    client: &reqwest::Client,
    gateway: &GatewayConfig,
    time_zone: &str,
) -> Result<Value, String> {
    let (limits, today) = tokio::try_join!(
        get(client, gateway, "/admin/rate-limits", None),
        get(
            client,
            gateway,
            "/admin/usage/summary?days=1",
            Some(time_zone)
        ),
    )?;
    let mut rows = Vec::new();
    let rules = limits
        .get("rate_limits")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for rule in &rules {
        let mut base = Map::new();
        for (from, to) in [
            ("subject", "subject"),
            ("period_seconds", "periodSeconds"),
            ("window_end", "resetsAt"),
        ] {
            if let Some(value) = rule.get(from) {
                base.insert(to.to_owned(), value.clone());
            }
        }
        for (unit, max, used) in [
            ("requests", "max_requests", "requests_used"),
            ("tokens", "max_tokens", "tokens_used"),
        ] {
            if truthy(rule.get(max)) {
                let mut row = base.clone();
                row.insert("unit".to_owned(), json!(unit));
                row.insert("used".to_owned(), or_zero(rule.get(used)));
                row.insert(
                    "max".to_owned(),
                    rule.get(max).cloned().unwrap_or(Value::Null),
                );
                rows.push(Value::Object(row));
            }
        }
    }
    let mut report = Map::new();
    report.insert("limits".to_owned(), Value::Array(rows));
    report.insert(
        "today".to_owned(),
        json!({ "requests": or_zero(today.get("total_requests")), "tokens": or_zero(today.get("total_tokens")) }),
    );
    if let Some(time) = limits.get("server_time") {
        report.insert("serverTime".to_owned(), time.clone());
    }
    Ok(Value::Object(report))
}
