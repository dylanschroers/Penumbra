//! The agent's two calls to the server. Behind a trait so the run loop is
//! tested without a network.

use std::time::Duration;

use umbra_proto::wire::{EnrollReply, EnrollRequest, IngestReply, IngestRequest};

#[derive(Debug, PartialEq, Eq)]
pub enum CallError {
    /// The server refused the token or code: retrying will not help.
    Refused(String),
    /// Anything that may pass on a retry: network, timeouts, 5xx.
    Transient(String),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(message) | Self::Transient(message) => formatter.write_str(message),
        }
    }
}

pub trait Server {
    fn ingest(&self, token: &str, request: &IngestRequest) -> Result<IngestReply, CallError>;
}

/// `https://` only, unless the operator chose plain HTTP for a server reached
/// over an encrypted overlay such as `ZeroTier`.
pub fn check_url(url: &str, allow_http: bool) -> Result<String, String> {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") || (allow_http && trimmed.starts_with("http://")) {
        return Ok(trimmed.to_owned());
    }
    if trimmed.starts_with("http://") {
        return Err(format!(
            "{trimmed} is plain HTTP: the token would cross the network unencrypted. \
             Pass --allow-http only if the server is reached over an encrypted overlay \
             such as ZeroTier."
        ));
    }
    Err(format!("{trimmed} is not an http(s) URL"))
}

pub struct Http {
    base: String,
    client: reqwest::blocking::Client,
}

impl Http {
    /// With a `pin`, trusts only the server key it names (`crate::pinned`).
    pub fn new(base: String, pin: Option<&str>) -> Result<Self, String> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut builder = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent(concat!("umbra/", env!("CARGO_PKG_VERSION")));
        if let Some(pin) = pin {
            if !base.starts_with("https://") {
                return Err(format!("{base} is not HTTPS, so there is no key to pin"));
            }
            builder = builder.tls_backend_preconfigured(crate::pinned::config(pin)?);
        }
        let client = builder.build().map_err(|error| error.to_string())?;
        Ok(Self { base, client })
    }

    fn post<B: serde::Serialize, R: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        token: Option<&str>,
        body: &B,
    ) -> Result<R, CallError> {
        let mut request = self.client.post(format!("{}{path}", self.base)).json(body);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let response = request
            .send()
            .map_err(|error| CallError::Transient(with_causes(&error)))?;
        let status = response.status();
        if status.is_success() {
            return response
                .json()
                .map_err(|error| CallError::Transient(error.to_string()));
        }
        let text = response.text().unwrap_or_default();
        let message = format!("{path}: {status} {text}");
        if status.is_server_error() || status.as_u16() == 429 || status.as_u16() == 408 {
            Err(CallError::Transient(message))
        } else {
            Err(CallError::Refused(message))
        }
    }

    pub fn enroll(&self, request: &EnrollRequest) -> Result<EnrollReply, CallError> {
        self.post("/umbra/enroll", None, request)
    }
}

/// reqwest's own message says only that sending failed; the cause, such as a
/// certificate that doesn't match the pin, is further down the chain.
fn with_causes(error: &dyn std::error::Error) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    message
}

impl Server for Http {
    fn ingest(&self, token: &str, request: &IngestRequest) -> Result<IngestReply, CallError> {
        self.post("/umbra/ingest", Some(token), request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_plain_http_unless_asked() {
        assert_eq!(
            check_url("https://hub:8787/", false).unwrap(),
            "https://hub:8787"
        );
        assert!(check_url("http://10.144.68.30:8787", false).is_err());
        assert_eq!(
            check_url("http://10.144.68.30:8787", true).unwrap(),
            "http://10.144.68.30:8787"
        );
        assert!(check_url("ftp://hub", true).is_err());
    }
}
