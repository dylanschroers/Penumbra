//! The zod argument checks behind the agent's tools, with zod's messages,
//! which the model reads back.

use serde_json::{Map, Value};

use crate::js;

#[derive(Clone, Copy, Debug)]
pub enum Kind {
    Text {
        min: Option<usize>,
        max: Option<usize>,
    },
    OneOf(&'static [&'static str]),
}

#[derive(Clone, Copy, Debug)]
pub enum Presence {
    Required,
    Optional,
    Default(&'static str),
}

#[derive(Clone, Copy, Debug)]
pub struct Field {
    pub key: &'static str,
    pub kind: Kind,
    pub presence: Presence,
}

/// zod's `getParsedType` names.
fn type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn options(allowed: &[&str]) -> String {
    allowed
        .iter()
        .map(|option| format!("'{option}'"))
        .collect::<Vec<_>>()
        .join(" | ")
}

fn check(kind: Kind, value: &Value) -> Option<String> {
    match kind {
        Kind::Text { min, max } => {
            let Value::String(text) = value else {
                return Some(format!("Expected string, received {}", type_name(value)));
            };
            let length = js::utf16_len(text);
            if min.is_some_and(|min| length < min) {
                return Some(format!(
                    "String must contain at least {} character(s)",
                    min.unwrap_or_default()
                ));
            }
            if max.is_some_and(|max| length > max) {
                return Some(format!(
                    "String must contain at most {} character(s)",
                    max.unwrap_or_default()
                ));
            }
            None
        }
        Kind::OneOf(allowed) => match value {
            Value::String(text) if allowed.contains(&text.as_str()) => None,
            Value::String(text) => Some(format!(
                "Invalid enum value. Expected {}, received '{text}'",
                options(allowed)
            )),
            other => Some(format!(
                "Expected {}, received {}",
                options(allowed),
                type_name(other)
            )),
        },
    }
}

/// Parses `args` against `fields`, dropping unknown keys and filling
/// defaults; otherwise every issue as `path: message`.
pub fn parse(args: &Value, fields: &[Field]) -> Result<Map<String, Value>, Vec<String>> {
    let Value::Object(input) = args else {
        return Err(vec![format!(
            "(args): Expected object, received {}",
            type_name(args)
        )]);
    };
    let mut parsed = Map::new();
    let mut issues = Vec::new();
    for field in fields {
        match (input.get(field.key), field.presence) {
            (None, Presence::Required) => issues.push(format!("{}: Required", field.key)),
            (None, Presence::Optional) => {}
            (None, Presence::Default(value)) => {
                parsed.insert(field.key.to_owned(), Value::String(value.to_owned()));
            }
            (Some(value), _) => match check(field.kind, value) {
                Some(message) => issues.push(format!("{}: {message}", field.key)),
                None => {
                    parsed.insert(field.key.to_owned(), value.clone());
                }
            },
        }
    }
    if issues.is_empty() {
        Ok(parsed)
    } else {
        Err(issues)
    }
}
