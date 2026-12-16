use std::path::PathBuf;

use crate::{
    agent::{GatewayConfig, targets::StudioEnv},
    finances::odds::{MARKETS, OddsSettings, parse_fees, parse_keys},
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
    #[error("set PENUMBRA_LLAMA_URL or PENUMBRA_LLAMA_BIN, not both")]
    LlamaBoth,
    #[error("PENUMBRA_LLAMA_BIN needs PENUMBRA_LLAMA_MODELS_DIR")]
    LlamaModelsDir,
    #[error("PENUMBRA_LLAMA_PORT should be a port from 1 to 65535, got {0:?}")]
    LlamaPort(String),
    #[error("PENUMBRA_TLS_PORT should be an integer from 0 to 65535, got {0:?}")]
    TlsPort(String),
    #[error(
        "{0} should be a comma list of lowercase feed keys (fees as book:0.07 or book:winnings:0.02), got {1:?}"
    )]
    OddsList(&'static str, String),
}

fn odds_settings(get: &impl Fn(&str) -> Option<String>) -> Result<OddsSettings, ConfigError> {
    let list = |name: &'static str| -> Result<Option<Vec<String>>, ConfigError> {
        match get(name).filter(|raw| !js::trim(raw).is_empty()) {
            None => Ok(None),
            Some(raw) => parse_keys(&raw)
                .map(Some)
                .ok_or(ConfigError::OddsList(name, raw)),
        }
    };
    let defaults = OddsSettings::default();
    let markets = list("PENUMBRA_ODDS_MARKETS")?;
    if let Some(markets) = &markets
        && let Some(bad) = markets.iter().find(|m| !MARKETS.contains(&m.as_str()))
    {
        return Err(ConfigError::OddsList("PENUMBRA_ODDS_MARKETS", bad.clone()));
    }
    Ok(OddsSettings {
        sports: list("PENUMBRA_ODDS_SPORTS")?.unwrap_or(defaults.sports),
        bookmakers: list("PENUMBRA_ODDS_BOOKMAKERS")?.unwrap_or(defaults.bookmakers),
        markets: markets.unwrap_or(defaults.markets),
        fees: match get("PENUMBRA_ODDS_FEES").filter(|raw| !js::trim(raw).is_empty()) {
            None => defaults.fees,
            Some(raw) => {
                parse_fees(&raw).ok_or(ConfigError::OddsList("PENUMBRA_ODDS_FEES", raw))?
            }
        },
    })
}

/// The llama.cpp router the server manages: one it supervises, or one that
/// runs beside it (a compose service).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LlamaConfig {
    Supervised(SupervisedLlama),
    External {
        base_url: String,
        api_key: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SupervisedLlama {
    pub bin: PathBuf,
    pub models_dir: PathBuf,
    pub preset: Option<PathBuf>,
    pub port: u16,
    pub args: Vec<String>,
    pub autostart: bool,
}

const DEFAULT_LLAMA_PORT: u16 = 8181;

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
    pub llama: Option<LlamaConfig>,
    /// `PENUMBRA_COINBASE_KEY_FILE`: Coinbase's key JSON, view-only.
    pub coinbase_key_file: Option<PathBuf>,
    /// `PENUMBRA_ODDS_KEY_FILE`: a file holding only The Odds API key.
    pub odds_key_file: Option<PathBuf>,
    /// `PENUMBRA_ODDS_SPORTS`, `_BOOKMAKERS`, `_MARKETS` and `_FEES`.
    pub odds: OddsSettings,
    /// `PENUMBRA_UMBRA_DB`: Umbra's telemetry, apart from task data.
    pub umbra_db: Option<PathBuf>,
    /// `PENUMBRA_TLS_PORT`: also serve HTTPS here. Off when unset.
    pub tls_port: Option<u16>,
    /// `PENUMBRA_TLS_DIR`: where the certificate and key live.
    pub tls_dir: Option<PathBuf>,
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
            llama: llama(&get)?,
            coinbase_key_file: get("PENUMBRA_COINBASE_KEY_FILE")
                .map(|value| js::trim(&value).to_owned())
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
            odds_key_file: get("PENUMBRA_ODDS_KEY_FILE")
                .map(|value| js::trim(&value).to_owned())
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
            odds: odds_settings(&get)?,
            umbra_db: get("PENUMBRA_UMBRA_DB")
                .map(|value| js::trim(&value).to_owned())
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
            tls_port: match get("PENUMBRA_TLS_PORT")
                .map(|value| js::trim(&value).to_owned())
                .filter(|value| !value.is_empty())
            {
                None => None,
                Some(raw) => Some(parse_port(&raw).ok_or(ConfigError::TlsPort(raw))?),
            },
            tls_dir: get("PENUMBRA_TLS_DIR")
                .map(|value| js::trim(&value).to_owned())
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
        })
    }

    /// `umbra.db` beside the main database unless set.
    #[must_use]
    pub fn umbra_db_path(&self) -> PathBuf {
        self.umbra_db
            .clone()
            .unwrap_or_else(|| self.db_path.with_file_name("umbra.db"))
    }

    /// `tls/` beside the main database unless set.
    #[must_use]
    pub fn tls_dir_path(&self) -> PathBuf {
        self.tls_dir
            .clone()
            .unwrap_or_else(|| self.db_path.with_file_name("tls"))
    }
}

fn llama(get: &impl Fn(&str) -> Option<String>) -> Result<Option<LlamaConfig>, ConfigError> {
    let trimmed = |key: &str| {
        get(key)
            .map(|value| js::trim(&value).to_owned())
            .filter(|value| !value.is_empty())
    };
    match (trimmed("PENUMBRA_LLAMA_URL"), trimmed("PENUMBRA_LLAMA_BIN")) {
        (Some(_), Some(_)) => Err(ConfigError::LlamaBoth),
        (None, None) => Ok(None),
        (Some(base_url), None) => Ok(Some(LlamaConfig::External {
            base_url,
            api_key: trimmed("PENUMBRA_LLAMA_KEY"),
        })),
        (None, Some(bin)) => {
            let models_dir =
                trimmed("PENUMBRA_LLAMA_MODELS_DIR").ok_or(ConfigError::LlamaModelsDir)?;
            let port = match trimmed("PENUMBRA_LLAMA_PORT") {
                None => DEFAULT_LLAMA_PORT,
                Some(raw) => raw
                    .parse::<u16>()
                    .ok()
                    .filter(|port| *port != 0)
                    .ok_or(ConfigError::LlamaPort(raw))?,
            };
            Ok(Some(LlamaConfig::Supervised(SupervisedLlama {
                bin: PathBuf::from(bin),
                models_dir: PathBuf::from(models_dir),
                preset: trimmed("PENUMBRA_LLAMA_PRESET").map(PathBuf::from),
                port,
                args: get("PENUMBRA_LLAMA_ARGS")
                    .unwrap_or_default()
                    .split_whitespace()
                    .map(str::to_owned)
                    .collect(),
                autostart: !matches!(
                    trimmed("PENUMBRA_LLAMA_AUTOSTART").as_deref(),
                    Some("0" | "false" | "off")
                ),
            })))
        }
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
    fn reads_odds_settings() {
        let defaults = config(&[]).unwrap();
        assert_eq!(defaults.odds_key_file, None);
        assert_eq!(defaults.odds, OddsSettings::default());
        let set = config(&[
            ("PENUMBRA_ODDS_KEY_FILE", " /run/odds.key "),
            ("PENUMBRA_ODDS_SPORTS", "basketball_nba"),
            ("PENUMBRA_ODDS_BOOKMAKERS", "fanduel,kalshi"),
            ("PENUMBRA_ODDS_MARKETS", "h2h,totals"),
        ])
        .unwrap();
        assert_eq!(set.odds_key_file, Some(PathBuf::from("/run/odds.key")));
        assert_eq!(set.odds.sports, ["basketball_nba"]);
        assert_eq!(set.odds.bookmakers, ["fanduel", "kalshi"]);
        assert_eq!(set.odds.markets, ["h2h", "totals"]);
        assert_eq!(
            config(&[("PENUMBRA_ODDS_FEES", "kalshi:0.05")])
                .unwrap()
                .odds
                .fees,
            std::collections::BTreeMap::from([(
                "kalshi".to_owned(),
                crate::finances::odds::Fee::Contract(0.05)
            )])
        );
        assert!(config(&[("PENUMBRA_ODDS_FEES", "kalshi")]).is_err());
        assert!(config(&[("PENUMBRA_ODDS_MARKETS", "h2h,props")]).is_err());
        assert!(config(&[("PENUMBRA_ODDS_SPORTS", "NBA")]).is_err());
    }

    #[test]
    fn reads_llama_settings() {
        assert_eq!(config(&[]).unwrap().llama, None);
        assert_eq!(
            config(&[
                ("PENUMBRA_LLAMA_URL", " http://llama:8080 "),
                ("PENUMBRA_LLAMA_KEY", "k")
            ])
            .unwrap()
            .llama,
            Some(LlamaConfig::External {
                base_url: "http://llama:8080".to_owned(),
                api_key: Some("k".to_owned()),
            })
        );
        let supervised = config(&[
            ("PENUMBRA_LLAMA_BIN", "/opt/llama-server"),
            ("PENUMBRA_LLAMA_MODELS_DIR", "/models"),
            ("PENUMBRA_LLAMA_ARGS", " -ngl 99  --reasoning off "),
            ("PENUMBRA_LLAMA_AUTOSTART", "false"),
        ])
        .unwrap()
        .llama;
        assert_eq!(
            supervised,
            Some(LlamaConfig::Supervised(SupervisedLlama {
                bin: PathBuf::from("/opt/llama-server"),
                models_dir: PathBuf::from("/models"),
                preset: None,
                port: 8181,
                args: ["-ngl", "99", "--reasoning", "off"]
                    .map(str::to_owned)
                    .to_vec(),
                autostart: false,
            }))
        );
        assert!(matches!(
            config(&[
                ("PENUMBRA_LLAMA_URL", "http://a"),
                ("PENUMBRA_LLAMA_BIN", "/b")
            ]),
            Err(ConfigError::LlamaBoth)
        ));
        assert!(matches!(
            config(&[("PENUMBRA_LLAMA_BIN", "/b")]),
            Err(ConfigError::LlamaModelsDir)
        ));
        for bad in ["0", "abc", "70000"] {
            assert!(
                config(&[
                    ("PENUMBRA_LLAMA_BIN", "/b"),
                    ("PENUMBRA_LLAMA_MODELS_DIR", "/m"),
                    ("PENUMBRA_LLAMA_PORT", bad)
                ])
                .is_err()
            );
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
