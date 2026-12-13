//! Enrolment and ingest. The agent only ever calls out: the server steers it
//! through the config in each reply.

use serde::{Deserialize, Serialize};

use crate::snapshot::Snapshot;

/// Agent tokens start with this, device tokens with `pen_`, so each gate can
/// refuse the other's without a lookup.
pub const AGENT_TOKEN_PREFIX: &str = "umb_";

/// `POST /umbra/enroll`: trade a one-time code for an agent token.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollRequest {
    pub code: String,
    pub hostname: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollReply {
    pub agent_id: String,
    /// Shown once; the server keeps only its hash.
    pub token: String,
    pub config: AgentConfig,
}

/// `POST /umbra/ingest` with `Authorization: Bearer umb_…`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestRequest {
    /// Counts up from 1 per agent. A retry resends the same `seq`, which the
    /// server acknowledges without storing it twice.
    pub seq: u64,
    pub snapshot: Snapshot,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestReply {
    /// The highest `seq` the server holds for this agent.
    pub acked: u64,
    pub config: AgentConfig,
}

/// What the server asks of the agent, sent with every reply.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub interval_secs: u32,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self { interval_secs: 60 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speaks_camel_case() {
        let reply = IngestReply {
            acked: 3,
            config: AgentConfig::default(),
        };
        assert_eq!(
            serde_json::to_string(&reply).unwrap(),
            r#"{"acked":3,"config":{"intervalSecs":60}}"#
        );
        let enroll: EnrollRequest =
            serde_json::from_str(r#"{"code":"ABCD-EFGH","hostname":"msi"}"#).unwrap();
        assert_eq!(enroll.hostname, "msi");
    }
}
