//! Request bodies, read and rejected exactly where Fastify does.

use axum::{
    body::{Body, Bytes},
    extract::Request,
    http::{HeaderMap, Method, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::Value;

use crate::{error::AppError, js};

pub const BODY_LIMIT: usize = 16 * 1024 * 1024;

/// What a route receives, as Fastify's default parsers produce it.
#[derive(Clone, Debug, PartialEq)]
pub enum ParsedBody {
    None,
    Json(Value),
    Text(String),
    Bytes(Bytes),
}

#[derive(Clone, Copy)]
enum Parser {
    Json,
    Text,
    Bytes,
}

/// Fastify's `bodywith` methods, minus `OPTIONS`, which CORS answers first.
fn reads_body(method: &Method) -> bool {
    matches!(
        *method,
        Method::DELETE | Method::PATCH | Method::POST | Method::PUT
    )
}

pub async fn parse_body(request: Request, next: Next) -> Response {
    if !reads_body(request.method()) {
        return next.run(request).await;
    }
    let (mut parts, body) = request.into_parts();
    let known = crate::routes::is_known(&parts.method, parts.uri.path());
    match read(&parts.headers, body, known).await {
        Ok(parsed) => {
            parts.extensions.insert(parsed);
            next.run(Request::from_parts(parts, Body::empty())).await
        }
        Err(Reject::Error(error)) => error.into_response(),
        Err(Reject::RouteNotFound) => {
            crate::routes::not_found(&parts.method, &parts.uri).into_response()
        }
    }
}

enum Reject {
    Error(AppError),
    RouteNotFound,
}

async fn read(headers: &HeaderMap, body: Body, known: bool) -> Result<ParsedBody, Reject> {
    let no_parser = || {
        if known {
            Reject::Error(AppError::UnsupportedMediaType)
        } else {
            Reject::RouteNotFound
        }
    };
    let parser = match headers.get(header::CONTENT_TYPE) {
        None => {
            let content_length = headers.get(header::CONTENT_LENGTH);
            let empty = !headers.contains_key(header::TRANSFER_ENCODING)
                && content_length.is_none_or(|value| value.as_bytes() == b"0");
            return if empty {
                Ok(ParsedBody::None)
            } else {
                Err(no_parser())
            };
        }
        Some(value) => {
            let media_type = std::str::from_utf8(value.as_bytes())
                .ok()
                .and_then(media_type)
                .ok_or(Reject::Error(AppError::UnsupportedMediaType))?;
            match media_type.as_str() {
                "application/json" => Parser::Json,
                "text/plain" => Parser::Text,
                "application/octet-stream" => Parser::Bytes,
                _ => return Err(no_parser()),
            }
        }
    };

    if let Some(length) = headers.get(header::CONTENT_LENGTH) {
        let declared = js::to_number(&String::from_utf8_lossy(length.as_bytes()));
        #[allow(clippy::cast_precision_loss)]
        if declared > BODY_LIMIT as f64 {
            return Err(Reject::Error(AppError::PayloadTooLarge));
        }
    }
    let bytes = axum::body::to_bytes(body, BODY_LIMIT)
        .await
        .map_err(|error| {
            let too_large = std::error::Error::source(&error)
                .is_some_and(<dyn std::error::Error>::is::<http_body_util::LengthLimitError>);
            Reject::Error(if too_large {
                AppError::PayloadTooLarge
            } else {
                AppError::BodyUnreadable
            })
        })?;

    match parser {
        Parser::Bytes => Ok(ParsedBody::Bytes(bytes)),
        Parser::Text => Ok(ParsedBody::Text(
            String::from_utf8_lossy(&bytes).into_owned(),
        )),
        Parser::Json => {
            let text =
                std::str::from_utf8(&bytes).map_err(|_| Reject::Error(AppError::BodyUnreadable))?;
            parse_json(text)
                .map(ParsedBody::Json)
                .map_err(Reject::Error)
        }
    }
}

/// Fastify's `ContentType`: the lowercased `type/subtype`, or `None` when the
/// header is malformed.
fn media_type(header: &str) -> Option<String> {
    let is_token = |text: &str| {
        !text.is_empty()
            && text
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_!#$%&'*+.^`|~-".contains(c))
    };
    if header.is_empty() || header == "undefined" {
        return None;
    }
    let media = header.split_once(';').map_or(header, |(media, _)| media);
    let (kind, subtype) = media.split_once('/')?;
    let kind = kind
        .trim_start_matches(js::is_whitespace)
        .to_ascii_lowercase();
    let subtype = subtype
        .trim_end_matches(js::is_whitespace)
        .to_ascii_lowercase();
    (is_token(&kind) && is_token(&subtype)).then(|| format!("{kind}/{subtype}"))
}

/// Fastify's default JSON parser: `secure-json-parse` with prototype and
/// constructor poisoning rejected.
pub fn parse_json(text: &str) -> Result<Value, AppError> {
    if text.is_empty() {
        return Err(AppError::EmptyJson);
    }
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let value: Value = serde_json::from_str(text).map_err(|_| AppError::InvalidJson)?;
    if is_poisoned(&value) {
        return Err(AppError::InvalidJson);
    }
    Ok(value)
}

fn is_poisoned(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            map.contains_key("__proto__")
                || map
                    .get("constructor")
                    .and_then(Value::as_object)
                    .is_some_and(|constructor| constructor.contains_key("prototype"))
                || map.values().any(is_poisoned)
        }
        Value::Array(items) => items.iter().any(is_poisoned),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_media_types_like_fastify() {
        assert_eq!(
            media_type("APPLICATION/JSON").as_deref(),
            Some("application/json")
        );
        assert_eq!(
            media_type("application/json; charset=latin1").as_deref(),
            Some("application/json")
        );
        assert_eq!(
            media_type("application/json;").as_deref(),
            Some("application/json")
        );
        assert_eq!(media_type(" text/plain ").as_deref(), Some("text/plain"));
        assert_eq!(media_type("text /plain"), None);
        assert_eq!(media_type("json"), None);
        assert_eq!(media_type(""), None);
    }
}
