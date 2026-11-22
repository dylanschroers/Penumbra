//! The editable persona and token cap. Server-side, never client-supplied:
//! the prompt drives write tools.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::{
    contracts::CONTRACTS,
    db::{Db, DbError},
    js,
};

use super::settings;

const KEY_PERSONA: &str = "agent.persona";
const KEY_MAX_TOKENS: &str = "agent.maxTokens";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptState {
    pub persona: String,
    pub fallback: String,
    pub policy: String,
    pub source: &'static str,
    pub max_length: usize,
    pub max_tokens: Option<Value>,
}

impl PromptState {
    #[must_use]
    pub fn max_tokens(&self) -> Option<f64> {
        self.max_tokens.as_ref().and_then(Value::as_f64)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    BadRequest,
    TooLong,
    OutOfRange,
}

/// A JS number as JSON: integers without a fraction.
#[must_use]
pub fn number_value(value: f64) -> Value {
    serde_json::from_str(&js::number_to_json(value)).unwrap_or(Value::Null)
}

pub async fn current(db: &Db) -> Result<PromptState, DbError> {
    let stored = settings::read(db, KEY_PERSONA).await?;
    let cap = settings::read(db, KEY_MAX_TOKENS)
        .await?
        .map(|cap| js::to_number(&cap));
    let default = CONTRACTS.prompts.persona_default.clone();
    Ok(PromptState {
        source: if stored.is_some() {
            "settings"
        } else {
            "default"
        },
        persona: stored.unwrap_or_else(|| default.clone()),
        fallback: default,
        policy: CONTRACTS.prompts.policy.clone(),
        max_length: CONTRACTS.limits.persona_max,
        max_tokens: cap.filter(|cap| cap.is_finite()).map(number_value),
    })
}

fn tokens_accepted(value: Option<f64>) -> bool {
    let limits = &CONTRACTS.limits;
    #[allow(clippy::cast_precision_loss)]
    value.is_none_or(|value| {
        (limits.max_tokens_min as f64..=limits.max_tokens_max as f64).contains(&value)
    })
}

fn is_integer(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .filter(|number| number.is_finite() && number.fract() == 0.0)
}

/// `promptBody` then `PromptStore.update`: every field is checked before any
/// is written, so a refused edit changes nothing.
pub async fn update(
    db: &Db,
    body: Option<&Value>,
) -> Result<Result<PromptState, Refusal>, DbError> {
    let Some(Value::Object(fields)) = body else {
        return Ok(Err(Refusal::BadRequest));
    };
    let Ok((persona, max_tokens)) = parse_patch(fields) else {
        return Ok(Err(Refusal::BadRequest));
    };
    if persona
        .as_ref()
        .is_some_and(|persona| js::utf16_len(persona) > CONTRACTS.limits.persona_max)
    {
        return Ok(Err(Refusal::TooLong));
    }
    if max_tokens.is_some_and(|value| !tokens_accepted(value)) {
        return Ok(Err(Refusal::OutOfRange));
    }
    if let Some(persona) = persona {
        settings::write(db, KEY_PERSONA, persona).await?;
    }
    match max_tokens {
        Some(None) => settings::drop(db, KEY_MAX_TOKENS).await?,
        Some(Some(value)) => settings::write(db, KEY_MAX_TOKENS, js::number_to_json(value)).await?,
        None => {}
    }
    Ok(Ok(current(db).await?))
}

type Patch = (Option<String>, Option<Option<f64>>);

fn parse_patch(fields: &Map<String, Value>) -> Result<Patch, ()> {
    let persona = match fields.get("persona") {
        None => None,
        Some(Value::String(persona)) => Some(persona.clone()),
        Some(_) => return Err(()),
    };
    let max_tokens = match fields.get("maxTokens") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(value) => Some(Some(is_integer(value).ok_or(())?)),
    };
    Ok((persona, max_tokens))
}

/// Back to the shipped persona; the token cap is kept.
pub async fn clear(db: &Db) -> Result<PromptState, DbError> {
    settings::drop(db, KEY_PERSONA).await?;
    current(db).await
}
