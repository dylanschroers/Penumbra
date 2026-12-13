//! What `umbra snapshot` prints. Field names follow the Devices module's
//! fleet contract (`host` and `reading` in `packages/shared/src/fleet`), so the
//! server can pass them through. Times are the agent's clock, which the server
//! does not trust for ordering.

use serde::{Deserialize, Serialize};

/// Bumped when a field changes meaning or goes away.
pub const SCHEMA: u32 = 1;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub schema: u32,
    pub agent_version: String,
    pub collected_at: String,
    pub inventory: Inventory,
    pub reading: Reading,
}

/// What rarely changes: sent again only when it does.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub hostname: String,
    pub os: Os,
    pub arch: String,
    pub cpu: Cpu,
    pub booted_at: Option<String>,
    pub addresses: Vec<Address>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Os {
    pub family: OsFamily,
    pub name: String,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kernel: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OsFamily {
    Linux,
    Macos,
    Windows,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cpu {
    pub model: String,
    pub physical_cores: Option<usize>,
    pub logical_cores: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    pub iface: String,
    pub ip: String,
    pub network: Network,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Network {
    Zerotier,
    Lan,
    Other,
}

/// What changes every collection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub cpu_pct: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub load1: Option<f64>,
    pub mem: Usage,
    pub swap: Usage,
    pub disks: Vec<Disk>,
}

/// Bytes. `used` never exceeds `total`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Usage {
    pub used: u64,
    pub total: u64,
}

impl Usage {
    #[must_use]
    pub fn new(used: u64, total: u64) -> Self {
        Self {
            used: used.min(total),
            total,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub mount: String,
    pub used: u64,
    pub total: u64,
}
