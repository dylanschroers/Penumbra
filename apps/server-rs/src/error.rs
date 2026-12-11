use axum::{
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

pub const JSON_CONTENT_TYPE: &str = "application/json; charset=utf-8";

/// Every failure a request can end in, with Node's status and body.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("route {method}:{url} not found")]
    RouteNotFound { method: String, url: String },
    #[error("unsupported media type")]
    UnsupportedMediaType,
    #[error("request body is too large")]
    PayloadTooLarge,
    #[error("request body could not be read")]
    BodyUnreadable,
    #[error("empty JSON body")]
    EmptyJson,
    #[error("invalid JSON body")]
    InvalidJson,
    #[error("request failed validation")]
    Validation(Value),
    #[error("bad device label")]
    BadDeviceLabel,
    #[error("device not found")]
    DeviceNotFound,
    #[error("invalid enrolment code")]
    InvalidCode,
    #[error("agent not found")]
    AgentNotFound,
    #[error("device still active")]
    DeviceActive,
    #[error("invalid access token")]
    InvalidToken,
    #[error("access token required")]
    TokenRequired,
    #[error("loopback only")]
    LocalOnly,
    #[error("{0} is not set up on this server")]
    NotConfigured(&'static str),
    #[error("{0}")]
    Upstream(String),
    #[error("internal error: {0}")]
    Internal(String),
}

impl From<crate::db::DbError> for AppError {
    fn from(error: crate::db::DbError) -> Self {
        Self::Internal(error.to_string())
    }
}

fn fastify(status: StatusCode, code: &str, message: &str) -> Value {
    json!({
        "statusCode": status.as_u16(),
        "code": code,
        "error": status.canonical_reason().unwrap_or_default(),
        "message": message,
    })
}

fn reason(error: &str, message: &str) -> Value {
    json!({ "error": error, "message": message })
}

impl AppError {
    #[allow(clippy::too_many_lines)]
    fn parts(&self) -> (StatusCode, Value) {
        match self {
            Self::RouteNotFound { method, url } => (
                StatusCode::NOT_FOUND,
                json!({
                    "message": format!("Route {method}:{url} not found"),
                    "error": "Not Found",
                    "statusCode": 404,
                }),
            ),
            Self::UnsupportedMediaType => {
                let status = StatusCode::UNSUPPORTED_MEDIA_TYPE;
                let body = fastify(
                    status,
                    "FST_ERR_CTP_INVALID_MEDIA_TYPE",
                    "Unsupported Media Type",
                );
                (status, body)
            }
            Self::PayloadTooLarge => {
                let status = StatusCode::PAYLOAD_TOO_LARGE;
                let body = fastify(
                    status,
                    "FST_ERR_CTP_BODY_TOO_LARGE",
                    "Request body is too large",
                );
                (status, body)
            }
            Self::BodyUnreadable => {
                let status = StatusCode::BAD_REQUEST;
                let body = fastify(
                    status,
                    "FST_ERR_CTP_INVALID_CONTENT_LENGTH",
                    "Request body size did not match Content-Length",
                );
                (status, body)
            }
            Self::EmptyJson => {
                let status = StatusCode::BAD_REQUEST;
                let body = fastify(
                    status,
                    "FST_ERR_CTP_EMPTY_JSON_BODY",
                    "Body cannot be empty when content-type is set to 'application/json'",
                );
                (status, body)
            }
            Self::InvalidJson => {
                let status = StatusCode::BAD_REQUEST;
                let body = fastify(
                    status,
                    "FST_ERR_CTP_INVALID_JSON_BODY",
                    "Body is not valid JSON but content-type is set to 'application/json'",
                );
                (status, body)
            }
            Self::Validation(detail) => (StatusCode::BAD_REQUEST, json!({ "error": detail })),
            Self::BadDeviceLabel => (
                StatusCode::BAD_REQUEST,
                reason(
                    "bad_request",
                    "A device needs a label to be told apart from the others.",
                ),
            ),
            Self::DeviceNotFound => (
                StatusCode::NOT_FOUND,
                reason("not_found", "No device with that id still has access."),
            ),
            Self::InvalidCode => (
                StatusCode::UNAUTHORIZED,
                reason(
                    "unauthorized",
                    "That enrolment code is unknown, used or expired. Make a new one.",
                ),
            ),
            Self::AgentNotFound => (
                StatusCode::NOT_FOUND,
                reason("not_found", "No Umbra agent with that id still has access."),
            ),
            Self::DeviceActive => (StatusCode::CONFLICT, reason("conflict", "Revoke it first.")),
            Self::InvalidToken => (
                StatusCode::UNAUTHORIZED,
                reason(
                    "unauthorized",
                    "That access token is not valid, or has been revoked.",
                ),
            ),
            Self::TokenRequired => (
                StatusCode::UNAUTHORIZED,
                reason("unauthorized", "This server requires an access token."),
            ),
            Self::LocalOnly => (
                StatusCode::FORBIDDEN,
                reason(
                    "local_only",
                    "This route serves loopback only. Add a device from the server machine, or set PENUMBRA_AGENT_TOKEN.",
                ),
            ),
            Self::NotConfigured(what) => (
                StatusCode::NOT_FOUND,
                reason(
                    "not_configured",
                    &format!("{what} is not set up on this server."),
                ),
            ),
            Self::Upstream(message) => (StatusCode::BAD_GATEWAY, reason("bad_gateway", message)),
            Self::Internal(detail) => {
                tracing::error!(%detail, "request failed");
                let status = StatusCode::INTERNAL_SERVER_ERROR;
                (
                    status,
                    json!({
                        "statusCode": 500,
                        "error": "Internal Server Error",
                        "message": "Internal Server Error",
                    }),
                )
            }
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, body) = self.parts();
        json_response(status, body.to_string())
    }
}

/// A serialized JSON body with Node's content type.
#[must_use]
pub fn json_response(status: StatusCode, body: String) -> Response {
    let mut response = (status, body).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(JSON_CONTENT_TYPE),
    );
    response
}

pub type AppResult<T> = Result<T, AppError>;
