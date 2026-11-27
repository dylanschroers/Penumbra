//! Compute targets: which Studio chat uses, resolved at use time.

use serde::Serialize;

use crate::db::{Db, DbError};

use super::settings;

pub const DEFAULT_STUDIO_URL: &str = "http://127.0.0.1:8888";
const KEY_LOCAL_URL: &str = "studio.baseURL";
const KEY_LOCAL_API: &str = "studio.apiKey";
const KEY_COLAB_URL: &str = "colab.baseURL";
const KEY_COLAB_API: &str = "colab.apiKey";
const KEY_ASSIGN_CHAT: &str = "assign.chat";

/// `UNSLOTH_BASE_URL` and `UNSLOTH_API_KEY`, the local target's defaults.
#[derive(Clone, Debug, Default)]
pub struct StudioEnv {
    pub base_url: Option<String>,
    pub api_key: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetId {
    Local,
    Colab,
}

impl TargetId {
    #[must_use]
    pub fn id(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Colab => "colab",
        }
    }

    #[must_use]
    pub fn label(self) -> &'static str {
        match self {
            Self::Local => "Local Studio",
            Self::Colab => "Colab",
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Target {
    pub id: String,
    pub label: String,
}

impl From<TargetId> for Target {
    fn from(id: TargetId) -> Self {
        Self {
            id: id.id().to_owned(),
            label: id.label().to_owned(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Credentials {
    pub base_url: String,
    /// `None` means no bearer.
    pub api_key: Option<String>,
}

pub async fn credentials(db: &Db, env: &StudioEnv, id: TargetId) -> Result<Credentials, DbError> {
    let non_empty = |key: Option<String>| key.filter(|key| !key.is_empty());
    Ok(match id {
        TargetId::Local => {
            let stored_key = settings::read(db, KEY_LOCAL_API).await?;
            Credentials {
                base_url: settings::read(db, KEY_LOCAL_URL)
                    .await?
                    .or_else(|| env.base_url.clone())
                    .unwrap_or_else(|| DEFAULT_STUDIO_URL.to_owned()),
                api_key: match stored_key {
                    None => non_empty(env.api_key.clone()),
                    stored => non_empty(stored),
                },
            }
        }
        TargetId::Colab => Credentials {
            base_url: settings::read(db, KEY_COLAB_URL).await?.unwrap_or_default(),
            api_key: non_empty(settings::read(db, KEY_COLAB_API).await?),
        },
    })
}

/// Whether a target has an address of its own: a stored one, or the env's for
/// the local Studio.
pub async fn configured(db: &Db, env: &StudioEnv, id: TargetId) -> Result<bool, DbError> {
    let key = match id {
        TargetId::Local => KEY_LOCAL_URL,
        TargetId::Colab => KEY_COLAB_URL,
    };
    let stored = settings::read(db, key)
        .await?
        .is_some_and(|url| !url.is_empty());
    Ok(stored || id == TargetId::Local && env.base_url.as_ref().is_some_and(|url| !url.is_empty()))
}

/// The chat assignment, unless it names a target with no address, then local.
pub async fn effective_chat(db: &Db) -> Result<TargetId, DbError> {
    if settings::read(db, KEY_ASSIGN_CHAT).await?.as_deref() != Some("colab") {
        return Ok(TargetId::Local);
    }
    let configured = settings::read(db, KEY_COLAB_URL)
        .await?
        .is_some_and(|url| !url.is_empty());
    Ok(if configured {
        TargetId::Colab
    } else {
        TargetId::Local
    })
}
