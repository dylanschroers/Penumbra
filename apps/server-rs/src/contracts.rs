//! `contracts/server.json`, generated from `packages/shared`.

use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompts {
    pub policy: String,
    pub persona_default: String,
    pub files_policy_template: String,
}

#[derive(Debug, Deserialize)]
pub struct Tools {
    pub server: Vec<Value>,
    pub client: Vec<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub persona_max: usize,
    pub max_tokens_local: i64,
    pub max_tokens_server: i64,
    pub max_tokens_min: i64,
    pub max_tokens_max: i64,
    pub max_tool_steps_server: usize,
    pub client_tools_max: usize,
    pub client_roots_max: usize,
}

#[derive(Debug, Deserialize)]
pub struct Contracts {
    pub prompts: Prompts,
    pub tools: Tools,
    pub limits: Limits,
}

pub static CONTRACTS: LazyLock<Contracts> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../contracts/server.json"))
        .unwrap_or_else(|error| panic!("contracts/server.json is invalid: {error}"))
});

/// `composeSystem(persona)`: policy, then the trimmed persona when not blank.
#[must_use]
pub fn compose_system(persona: &str) -> String {
    let persona = crate::js::trim(persona);
    if persona.is_empty() {
        CONTRACTS.prompts.policy.clone()
    } else {
        format!("{} {persona}", CONTRACTS.prompts.policy)
    }
}

/// The tool name in an `OpenAI` tool spec.
#[must_use]
pub fn tool_name(spec: &Value) -> &str {
    spec["function"]["name"].as_str().unwrap_or_default()
}
