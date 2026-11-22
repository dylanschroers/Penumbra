//! The `get_weather` tool: Open-Meteo, which needs no key. Never fails; every
//! outcome is a sentence for the model to relay.

use std::time::Duration;

use serde_json::Value;

use crate::js;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const GEOCODE_URL: &str = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL: &str = "https://api.open-meteo.com/v1/forecast";

#[derive(Debug)]
pub enum FetchError {
    Status(u16),
    Timeout,
    Other,
}

/// A JSON GET, so tests can stand in for Open-Meteo.
pub trait JsonSource {
    fn get_json(&self, url: &str) -> impl Future<Output = Result<Value, FetchError>> + Send;
}

impl JsonSource for reqwest::Client {
    async fn get_json(&self, url: &str) -> Result<Value, FetchError> {
        let classify = |error: &reqwest::Error| {
            if error.is_timeout() {
                FetchError::Timeout
            } else {
                FetchError::Other
            }
        };
        let response = self
            .get(url)
            .timeout(REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|error| classify(&error))?;
        if !response.status().is_success() {
            return Err(FetchError::Status(response.status().as_u16()));
        }
        let bytes = response.bytes().await.map_err(|error| classify(&error))?;
        serde_json::from_slice(&bytes).map_err(|_| FetchError::Other)
    }
}

fn condition(code: i64) -> Option<&'static str> {
    Some(match code {
        0 => "clear",
        1 => "mainly clear",
        2 => "partly cloudy",
        3 => "overcast",
        45 => "foggy",
        48 => "freezing fog",
        51 => "light drizzle",
        53 => "drizzle",
        55 => "heavy drizzle",
        56 => "light freezing drizzle",
        57 => "freezing drizzle",
        61 => "light rain",
        63 => "rain",
        65 => "heavy rain",
        66 => "light freezing rain",
        67 => "freezing rain",
        71 => "light snow",
        73 => "snow",
        75 => "heavy snow",
        77 => "snow grains",
        80 => "light rain showers",
        81 => "rain showers",
        82 => "heavy rain showers",
        85 => "light snow showers",
        86 => "snow showers",
        95 => "thunderstorms",
        96 => "thunderstorms with hail",
        99 => "thunderstorms with heavy hail",
        _ => return None,
    })
}

/// `Math.round`: halves round toward positive infinity.
fn round(value: f64) -> f64 {
    (value + 0.5).floor()
}

fn text(value: f64) -> String {
    js::number_to_json(value)
}

fn temperature(celsius: f64) -> String {
    format!(
        "{}°C ({}°F)",
        text(round(celsius)),
        text(round(celsius * 9.0 / 5.0 + 32.0))
    )
}

/// `String(value)` for what a JSON field can hold.
fn js_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => text(number.as_f64().unwrap_or(f64::NAN)),
        Value::Null => "null".to_owned(),
        Value::Bool(flag) => flag.to_string(),
        Value::Array(_) | Value::Object(_) => value.to_string(),
    }
}

/// `Number(value)` for what a JSON field can hold.
fn js_number(value: &Value) -> f64 {
    match value {
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => js::to_number(text),
        Value::Bool(flag) => f64::from(u8::from(*flag)),
        Value::Null => 0.0,
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn url(base: &str, pairs: &[(&str, &str)]) -> String {
    let mut query = form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        query.append_pair(key, value);
    }
    format!("{base}?{}", query.finish())
}

pub async fn report(source: &impl JsonSource, location: &str) -> String {
    let query = js::trim(location);
    let outcome = async {
        let geo = source
            .get_json(&url(
                GEOCODE_URL,
                &[
                    ("name", query),
                    ("count", "1"),
                    ("language", "en"),
                    ("format", "json"),
                ],
            ))
            .await?;
        let place = geo
            .get("results")
            .and_then(|results| results.get(0))
            .cloned();
        let (Some(latitude), Some(longitude)) = (
            place.as_ref().and_then(|p| p.get("latitude")),
            place.as_ref().and_then(|p| p.get("longitude")),
        ) else {
            return Ok(None);
        };
        let forecast = source
            .get_json(&url(
                FORECAST_URL,
                &[
                    ("latitude", &js_string(latitude)),
                    ("longitude", &js_string(longitude)),
                    (
                        "current",
                        "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
                    ),
                ],
            ))
            .await?;
        Ok(Some((
            place.unwrap_or(Value::Null),
            forecast.get("current").cloned(),
        )))
    }
    .await;

    let (place, current) = match outcome {
        Ok(Some(found)) => found,
        Ok(None) => return format!("No place called \"{query}\" was found."),
        Err(error) => {
            let reason = match error {
                FetchError::Status(status) => format!("it answered {status}"),
                FetchError::Timeout => "it did not respond in time".to_owned(),
                FetchError::Other => "there may be no network connection".to_owned(),
            };
            return format!("Could not reach the weather service — {reason}.");
        }
    };
    let field = |name: &str| current.as_ref().and_then(|current| current.get(name));
    let Some(temperature_2m) = field("temperature_2m").map(js_number) else {
        return format!("The weather service returned no conditions for \"{query}\".");
    };

    let name = place
        .get("name")
        .map_or_else(|| query.to_owned(), js_string);
    let label = [
        Some(Value::String(name)),
        place.get("admin1").cloned(),
        place.get("country").cloned(),
    ]
    .into_iter()
    .flatten()
    .filter(truthy)
    .map(|value| js_string(&value))
    .collect::<Vec<_>>()
    .join(", ");
    let mut parts = vec![temperature(temperature_2m)];
    if let Some(described) = field("weather_code")
        .map(js_number)
        .filter(|code| code.fract() == 0.0)
        .and_then(|code| {
            #[allow(clippy::cast_possible_truncation)]
            condition(code as i64)
        })
    {
        parts.push(described.to_owned());
    }
    if let Some(feels) = field("apparent_temperature").map(js_number) {
        #[allow(clippy::float_cmp)]
        if round(feels) != round(temperature_2m) {
            parts.push(format!("feels like {}", temperature(feels)));
        }
    }
    if let Some(wind) = field("wind_speed_10m").map(js_number) {
        parts.push(format!("wind {} km/h", text(round(wind))));
    }
    format!("{label}: {}.", parts.join(", "))
}
