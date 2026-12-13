//! Agents shaped as the fleet contract. Links, checks and events arrive in
//! later slices, so they are empty here.

use serde::Serialize;
use umbra_proto::snapshot::{Address, Disk, Os, Usage};

use super::store::Agent;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fleet<'a> {
    generated_at: &'a str,
    hosts: Vec<Host<'a>>,
    links: [(); 0],
    checks: [(); 0],
    events: [(); 0],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Host<'a> {
    id: &'a str,
    name: &'a str,
    kind: &'a str,
    parent_id: Option<&'a str>,
    os: &'a Os,
    arch: &'a str,
    addresses: &'a [Address],
    monitored: Monitored<'a>,
    last_seen_at: Option<&'a str>,
    reported_at: &'a str,
    booted_at: Option<&'a str>,
    latest: Latest<'a>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Monitored<'a> {
    agent_version: &'a str,
    enrolled_at: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Latest<'a> {
    cpu_pct: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    load1: Option<f64>,
    mem: &'a Usage,
    disks: &'a [Disk],
}

/// An agent appears once it has sent a snapshot: before that the server
/// knows its name and nothing the contract requires.
#[must_use]
pub fn fleet<'a>(generated_at: &'a str, agents: &'a [Agent]) -> Fleet<'a> {
    let hosts = agents
        .iter()
        .filter_map(|agent| {
            let snapshot = agent.snapshot.as_ref()?;
            let inventory = &snapshot.inventory;
            let reading = &snapshot.reading;
            Some(Host {
                id: &agent.id,
                name: &agent.hostname,
                kind: &agent.kind,
                parent_id: None,
                os: &inventory.os,
                arch: &inventory.arch,
                addresses: &inventory.addresses,
                monitored: Monitored {
                    agent_version: &snapshot.agent_version,
                    enrolled_at: &agent.enrolled_at,
                },
                last_seen_at: agent.last_seen_at.as_deref(),
                reported_at: &snapshot.collected_at,
                booted_at: inventory.booted_at.as_deref(),
                latest: Latest {
                    cpu_pct: reading.cpu_pct,
                    load1: reading.load1,
                    mem: &reading.mem,
                    disks: &reading.disks,
                },
            })
        })
        .collect();
    Fleet {
        generated_at,
        hosts,
        links: [],
        checks: [],
        events: [],
    }
}
