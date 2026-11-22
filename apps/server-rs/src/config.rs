use std::path::PathBuf;

use crate::{
    agent::{GatewayConfig, targets::StudioEnv},
    http::client_ip::{ProxyTrust, TrustError},
    js,
};

const DEFAULT_PORT: u16 = 3000;
const DEFAULT_DB_PATH: &str = "server.db";
const BUILT_IN_ORIGINS: [&str; 4] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
];

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("PORT should be an integer from 0 to 65535, got {0:?}")]
    Port(String),
    #[error(transparent)]
    Trust(#[from] TrustError),
}

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub db_path: PathBuf,
    pub trust: ProxyTrust,
    pub secret: Option<String>,
    pub origins: Vec<String>,
    pub studio: StudioEnv,
    /// `UNSLOTH_MODEL`, the model id sent in Studio chat requests.
    pub studio_model: Option<String>,
    pub gateway: Option<GatewayConfig>,
}

impl Config {
    pub fn from_env(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let port = match get("PORT") {
            None => DEFAULT_PORT,
            Some(raw) => parse_port(&raw).ok_or(ConfigError::Port(raw))?,
        };
        let origins = BUILT_IN_ORIGINS
            .iter()
            .map(|origin| (*origin).to_owned())
            .chain(
                get("PENUMBRA_ALLOWED_ORIGINS")
                    .unwrap_or_default()
                    .split(',')
                    .map(js::trim)
                    .filter(|origin| !origin.is_empty())
                    .map(str::to_owned),
            )
            .collect();
        Ok(Self {
            port,
            db_path: PathBuf::from(get("DB_PATH").unwrap_or_else(|| DEFAULT_DB_PATH.to_owned())),
            trust: ProxyTrust::from_env(get("PENUMBRA_TRUST_PROXY").as_deref())?,
            secret: get("PENUMBRA_AGENT_TOKEN").filter(|secret| !secret.is_empty()),
            origins,
            studio: StudioEnv {
                base_url: get("UNSLOTH_BASE_URL"),
                api_key: get("UNSLOTH_API_KEY"),
            },
            studio_model: get("UNSLOTH_MODEL"),
            gateway: gateway(&get),
        })
    }
}

/// Both the address and the route are required: without a route, turns would
/// go to whatever model id a request happened to carry.
fn gateway(get: &impl Fn(&str) -> Option<String>) -> Option<GatewayConfig> {
    let trimmed = |key: &str| {
        get(key)
            .map(|value| js::trim(&value).to_owned())
            .filter(|value| !value.is_empty())
    };
    Some(GatewayConfig {
        base_url: trimmed("PENUMBRA_GATEWAY_URL")?,
        model: trimmed("PENUMBRA_GATEWAY_MODEL")?,
        api_key: trimmed("PENUMBRA_GATEWAY_KEY"),
        label: trimmed("PENUMBRA_GATEWAY_LABEL").unwrap_or_else(|| "Gateway".to_owned()),
    })
}

/// `Number(process.env.PORT)` as Node's `listen` accepts it.
fn parse_port(raw: &str) -> Option<u16> {
    let value = js::to_number(raw);
    if value.fract() != 0.0 || !(0.0..=65_535.0).contains(&value) {
        return None;
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Some(value as u16)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(pairs: &[(&str, &str)]) -> Result<Config, ConfigError> {
        let pairs: Vec<(String, String)> = pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        Config::from_env(|key| {
            pairs
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value.clone())
        })
    }

    #[test]
    fn parses_ports_like_node() {
        assert_eq!(config(&[]).unwrap().port, 3000);
        assert_eq!(config(&[("PORT", " 3212 ")]).unwrap().port, 3212);
        assert_eq!(config(&[("PORT", "")]).unwrap().port, 0);
        assert_eq!(config(&[("PORT", "0x10")]).unwrap().port, 16);
        for bad in ["abc", "70000", "3212.5", "-1"] {
            assert!(config(&[("PORT", bad)]).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_secret_and_origins() {
        let config = config(&[
            ("PENUMBRA_AGENT_TOKEN", ""),
            (
                "PENUMBRA_ALLOWED_ORIGINS",
                " https://a.test , ,https://b.test",
            ),
        ])
        .unwrap();
        assert_eq!(config.secret, None);
        assert_eq!(&config.origins[4..], ["https://a.test", "https://b.test"]);
    }
}
