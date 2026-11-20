//! Reference answers generated from the libraries the Node server uses
//! (`pnpm contracts` writes `contracts/fixtures.json`).

#![allow(clippy::unwrap_used)]

use penumbra_server::{
    clock::is_zod_datetime,
    devices::store::is_valid_label,
    http::{body::parse_json, client_ip::ProxyTrust},
    js, sync,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixtures {
    datetimes: Vec<Verdict>,
    strings: Vec<StringCase>,
    numbers: Vec<NumberCase>,
    queries: Vec<QueryCase>,
    number_json: Vec<NumberJsonCase>,
    json: Vec<JsonCase>,
    proxy: Vec<ProxyCase>,
}

#[derive(Deserialize)]
struct Verdict {
    text: String,
    valid: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StringCase {
    text: String,
    utf16_length: usize,
    trimmed: String,
    valid_label: bool,
}

#[derive(Deserialize)]
struct NumberCase {
    text: String,
    value: Value,
}

#[derive(Deserialize)]
struct QueryCase {
    query: String,
    since: Value,
}

#[derive(Deserialize)]
struct NumberJsonCase {
    value: Value,
    json: String,
}

#[derive(Deserialize)]
struct JsonCase {
    text: String,
    valid: bool,
    value: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyCase {
    trust: Option<String>,
    peer: String,
    forwarded_for: Option<String>,
    client: Option<String>,
}

fn fixtures() -> Fixtures {
    serde_json::from_str(include_str!("../../../contracts/fixtures.json")).unwrap()
}

fn decode_number(value: &Value) -> f64 {
    match value {
        Value::String(text) => match text.as_str() {
            "NaN" => f64::NAN,
            "Infinity" => f64::INFINITY,
            "-Infinity" => f64::NEG_INFINITY,
            "-0" => -0.0,
            other => panic!("unexpected number token {other}"),
        },
        other => other.as_f64().unwrap(),
    }
}

fn same_number(left: f64, right: f64) -> bool {
    (left.is_nan() && right.is_nan()) || left.to_bits() == right.to_bits()
}

#[test]
fn datetimes_match_zod() {
    for case in fixtures().datetimes {
        assert_eq!(is_zod_datetime(&case.text), case.valid, "{:?}", case.text);
    }
}

#[test]
fn strings_match_javascript() {
    for case in fixtures().strings {
        assert_eq!(
            js::utf16_len(&case.text),
            case.utf16_length,
            "{:?}",
            case.text
        );
        assert_eq!(js::trim(&case.text), case.trimmed, "{:?}", case.text);
        assert_eq!(
            is_valid_label(&case.text),
            case.valid_label,
            "{:?}",
            case.text
        );
    }
}

#[test]
fn numbers_match_number_constructor() {
    for case in fixtures().numbers {
        let expected = decode_number(&case.value);
        let actual = js::to_number(&case.text);
        assert!(
            same_number(actual, expected),
            "{:?}: {actual} != {expected}",
            case.text
        );
    }
}

#[test]
fn since_matches_fastify_query_parsing() {
    for case in fixtures().queries {
        let query = (!case.query.is_empty()).then_some(case.query.as_str());
        let expected = decode_number(&case.since);
        let actual = sync::query::since(query);
        assert!(
            same_number(actual, expected),
            "{:?}: {actual} != {expected}",
            case.query
        );
    }
}

#[test]
fn numbers_serialize_like_json_stringify() {
    for case in fixtures().number_json {
        let json = format!(
            r#"{{"cursor":{}}}"#,
            js::number_to_json(decode_number(&case.value))
        );
        assert_eq!(json, case.json, "{:?}", case.value);
    }
}

#[test]
fn json_bodies_match_secure_json_parse() {
    for case in fixtures().json {
        let parsed = parse_json(&case.text);
        assert_eq!(parsed.is_ok(), case.valid, "{:?}", case.text);
        if let (Ok(value), Some(expected)) = (parsed, case.value) {
            let expected: Value = serde_json::from_str(&expected).unwrap();
            assert_eq!(value, expected, "{:?}", case.text);
        }
    }
}

#[test]
fn client_addresses_match_proxy_addr() {
    for case in fixtures().proxy {
        let trust = ProxyTrust::from_env(case.trust.as_deref());
        match case.client {
            None => assert!(trust.is_err(), "{:?} should refuse to boot", case.trust),
            Some(expected) => {
                let trust = trust.unwrap_or_else(|error| panic!("{:?}: {error}", case.trust));
                let actual = trust.client_ip(&case.peer, case.forwarded_for.as_deref());
                assert_eq!(
                    actual, expected,
                    "trust {:?}, peer {:?}, forwarded {:?}",
                    case.trust, case.peer, case.forwarded_for
                );
            }
        }
    }
}
