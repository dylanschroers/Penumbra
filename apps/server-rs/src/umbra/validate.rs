//! What ingest accepts beyond the shape serde already checks: the bounds the
//! fleet contract promises its readers.

use std::net::IpAddr;

use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use umbra_proto::{Snapshot, snapshot::Usage};

const TEXT_MAX: usize = 256;
const LIST_MAX: usize = 256;

fn text(value: &str, what: &'static str) -> Result<(), &'static str> {
    if value.chars().count() > TEXT_MAX {
        return Err(what);
    }
    Ok(())
}

fn iso(value: &str, what: &'static str) -> Result<(), &'static str> {
    OffsetDateTime::parse(value, &Rfc3339)
        .map(|_| ())
        .map_err(|_| what)
}

fn usage(usage: &Usage, what: &'static str) -> Result<(), &'static str> {
    if usage.used > usage.total {
        return Err(what);
    }
    Ok(())
}

/// Trimmed, 1 to 255 characters.
pub fn hostname(value: &str) -> Result<String, &'static str> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 255 {
        return Err("hostname must be 1 to 255 characters");
    }
    Ok(trimmed.to_owned())
}

pub fn snapshot(snapshot: &Snapshot) -> Result<(), &'static str> {
    if snapshot.schema != 1 {
        return Err("unsupported snapshot schema");
    }
    let inventory = &snapshot.inventory;
    let reading = &snapshot.reading;
    hostname(&inventory.hostname)?;
    iso(&snapshot.collected_at, "collectedAt must be an ISO time")?;
    if let Some(booted) = &inventory.booted_at {
        iso(booted, "bootedAt must be an ISO time")?;
    }
    for (value, what) in [
        (&snapshot.agent_version, "agentVersion is too long"),
        (&inventory.os.name, "os.name is too long"),
        (&inventory.os.version, "os.version is too long"),
        (&inventory.arch, "arch is too long"),
        (&inventory.cpu.model, "cpu.model is too long"),
    ] {
        text(value, what)?;
    }
    if let Some(kernel) = &inventory.os.kernel {
        text(kernel, "os.kernel is too long")?;
    }
    if inventory.addresses.len() > LIST_MAX || reading.disks.len() > LIST_MAX {
        return Err("too many addresses or disks");
    }
    for address in &inventory.addresses {
        text(&address.iface, "iface is too long")?;
        address
            .ip
            .parse::<IpAddr>()
            .map_err(|_| "address ip must be an IP")?;
    }
    if !(0.0..=100.0).contains(&reading.cpu_pct) {
        return Err("cpuPct must be 0 to 100");
    }
    if reading
        .load1
        .is_some_and(|load| !load.is_finite() || load < 0.0)
    {
        return Err("load1 must be a non-negative number");
    }
    usage(&reading.mem, "mem used exceeds total")?;
    usage(&reading.swap, "swap used exceeds total")?;
    for disk in &reading.disks {
        if disk.mount.is_empty() {
            return Err("a disk needs a mount");
        }
        text(&disk.mount, "disk mount is too long")?;
        if disk.used > disk.total {
            return Err("disk used exceeds total");
        }
    }
    Ok(())
}
