//! Remote endpoints and the chat assignment, in `lab_settings` beside the
//! legacy Studio keys, which stay untouched.

use serde::{Deserialize, Serialize};

use crate::{
    agent::settings,
    db::{Db, DbError},
};

use super::ChatChoice;

const KEY_REMOTES: &str = "runtime.remotes";
const KEY_CHAT_ENDPOINT: &str = "runtime.chat.endpoint";
const KEY_CHAT_MODEL: &str = "runtime.chat.model";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Remote {
    pub id: String,
    pub label: String,
    #[serde(rename = "baseURL")]
    pub base_url: String,
    #[serde(rename = "apiKey", default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

/// An unreadable value reads as no remotes rather than failing every route.
pub async fn remotes(db: &Db) -> Result<Vec<Remote>, DbError> {
    Ok(settings::read(db, KEY_REMOTES)
        .await?
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default())
}

pub async fn save_remotes(db: &Db, remotes: &[Remote]) -> Result<(), DbError> {
    settings::write(
        db,
        KEY_REMOTES,
        serde_json::to_string(remotes).unwrap_or_else(|_| "[]".to_owned()),
    )
    .await
}

pub async fn chat(db: &Db) -> Result<ChatChoice, DbError> {
    let non_empty = |value: Option<String>| value.filter(|value| !value.is_empty());
    Ok(ChatChoice {
        endpoint: non_empty(settings::read(db, KEY_CHAT_ENDPOINT).await?),
        model: non_empty(settings::read(db, KEY_CHAT_MODEL).await?),
    })
}

pub async fn assign_chat(db: &Db, endpoint: String, model: Option<String>) -> Result<(), DbError> {
    settings::write(db, KEY_CHAT_ENDPOINT, endpoint).await?;
    match model {
        Some(model) => settings::write(db, KEY_CHAT_MODEL, model).await,
        None => settings::drop(db, KEY_CHAT_MODEL).await,
    }
}

pub async fn clear_chat(db: &Db) -> Result<(), DbError> {
    settings::drop(db, KEY_CHAT_ENDPOINT).await?;
    settings::drop(db, KEY_CHAT_MODEL).await
}
