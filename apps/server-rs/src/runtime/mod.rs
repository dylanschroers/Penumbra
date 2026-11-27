//! Where chat runs: the managed llama.cpp router, remote OpenAI-compatible
//! endpoints, the gateway, and the legacy Studio targets.

pub mod backend;
pub mod routes;
pub mod store;
pub mod supervisor;

use serde::Serialize;

use crate::{
    agent::targets::{self, TargetId},
    config::LlamaConfig,
    db::DbError,
    state::AppState,
};

pub const MANAGED: &str = "managed";
pub const GATEWAY: &str = "gateway";
const RESERVED: [&str; 4] = [MANAGED, GATEWAY, "local", "colab"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Managed,
    Remote,
    Gateway,
    Studio,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub id: String,
    pub label: String,
    pub kind: Kind,
    pub base_url: String,
    pub api_key: Option<String>,
    /// The gateway's route, the only model it serves.
    pub route: Option<String>,
}

impl Endpoint {
    #[must_use]
    pub fn editable(&self) -> bool {
        self.kind == Kind::Remote
    }
}

/// Every endpoint chat could use, in fallback order. A legacy Studio target is
/// listed when it is configured, or when nothing else serves chat.
pub async fn endpoints(state: &AppState) -> Result<Vec<Endpoint>, DbError> {
    let mut list = Vec::new();
    if let Some(gateway) = &state.config.gateway {
        list.push(Endpoint {
            id: GATEWAY.to_owned(),
            label: gateway.label.clone(),
            kind: Kind::Gateway,
            base_url: gateway.base_url.clone(),
            api_key: gateway.api_key.clone(),
            route: Some(gateway.model.clone()),
        });
    }
    if let Some(managed) = managed(state) {
        list.push(managed);
    }
    for remote in store::remotes(&state.db).await? {
        list.push(Endpoint {
            id: remote.id,
            label: remote.label,
            kind: Kind::Remote,
            base_url: remote.base_url,
            api_key: remote.api_key.filter(|key| !key.is_empty()),
            route: None,
        });
    }
    let has_managed = state.config.llama.is_some();
    for id in [TargetId::Local, TargetId::Colab] {
        if !has_managed && id == TargetId::Local
            || targets::configured(&state.db, &state.config.studio, id).await?
        {
            let credentials = targets::credentials(&state.db, &state.config.studio, id).await?;
            list.push(Endpoint {
                id: id.id().to_owned(),
                label: id.label().to_owned(),
                kind: Kind::Studio,
                base_url: credentials.base_url,
                api_key: credentials.api_key,
                route: None,
            });
        }
    }
    Ok(list)
}

fn managed(state: &AppState) -> Option<Endpoint> {
    let (base_url, api_key) = match state.config.llama.as_ref()? {
        LlamaConfig::External { base_url, api_key } => (base_url.clone(), api_key.clone()),
        LlamaConfig::Supervised(_) => {
            let supervisor = state.supervisor.as_ref()?;
            (supervisor.base_url(), Some(supervisor.api_key().to_owned()))
        }
    };
    Some(Endpoint {
        id: MANAGED.to_owned(),
        label: "llama.cpp".to_owned(),
        kind: Kind::Managed,
        base_url,
        api_key,
        route: None,
    })
}

/// The assignment if it names a listed endpoint, else the default chain's head.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ChatChoice {
    pub endpoint: Option<String>,
    pub model: Option<String>,
}

pub async fn effective_chat(
    state: &AppState,
    endpoints: &[Endpoint],
) -> Result<ChatChoice, DbError> {
    let assigned = store::chat(&state.db).await?;
    if let Some(id) = &assigned.endpoint
        && endpoints.iter().any(|endpoint| &endpoint.id == id)
    {
        return Ok(assigned);
    }
    let fallback = if let Some(first) = endpoints
        .iter()
        .find(|endpoint| matches!(endpoint.kind, Kind::Gateway | Kind::Managed))
    {
        Some(first.id.clone())
    } else if state.config.llama.is_none() {
        Some(targets::effective_chat(&state.db).await?.id().to_owned())
    } else {
        None
    };
    Ok(ChatChoice {
        endpoint: fallback,
        model: None,
    })
}

/// A lowercase id from a label, unique among `taken` and the built-in ids.
#[must_use]
pub fn slug(label: &str, taken: &[String]) -> String {
    let mut base = String::new();
    for c in label.chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c.to_ascii_lowercase());
        } else if !base.ends_with('-') && !base.is_empty() {
            base.push('-');
        }
        if base.len() >= 24 {
            break;
        }
    }
    let base = base.trim_end_matches('-');
    let base = if base.is_empty() { "remote" } else { base };
    let free = |id: &str| !RESERVED.contains(&id) && !taken.iter().any(|t| t == id);
    if free(base) {
        return base.to_owned();
    }
    (2..=taken.len() + RESERVED.len() + 2)
        .map(|n| format!("{base}-{n}"))
        .find(|id| free(id))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_unique_and_avoid_built_in_ids() {
        assert_eq!(slug("My GPU box!", &[]), "my-gpu-box");
        assert_eq!(slug("  ", &[]), "remote");
        assert_eq!(slug("Managed", &[]), "managed-2");
        assert_eq!(slug("colab", &[]), "colab-2");
        assert_eq!(
            slug("box", &["box".to_owned(), "box-2".to_owned()]),
            "box-3"
        );
        assert_eq!(slug("a very long label that keeps going", &[]).len(), 24);
    }
}
