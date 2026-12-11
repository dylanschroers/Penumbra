//! Reads this machine through `sysinfo`. Everything here is a plain read: no
//! process is started and nothing is written.

use std::thread;

use sysinfo::{
    CpuRefreshKind, Disks, MINIMUM_CPU_UPDATE_INTERVAL, MemoryRefreshKind, Networks, RefreshKind,
    System,
};
use time::OffsetDateTime;

use crate::{
    VERSION,
    shape::{self, RawDisk},
    snapshot::{Cpu, Inventory, Os, Reading, SCHEMA, Snapshot, Usage},
};

/// Takes a snapshot. Blocks for about `MINIMUM_CPU_UPDATE_INTERVAL`, since CPU
/// use is the difference between two readings.
#[must_use]
pub fn collect() -> Snapshot {
    let mut system = System::new_with_specifics(
        RefreshKind::nothing()
            .with_cpu(CpuRefreshKind::everything())
            .with_memory(MemoryRefreshKind::everything()),
    );
    thread::sleep(MINIMUM_CPU_UPDATE_INTERVAL);
    system.refresh_cpu_usage();

    Snapshot {
        schema: SCHEMA,
        agent_version: VERSION.to_owned(),
        collected_at: shape::iso(OffsetDateTime::now_utc()),
        inventory: inventory(&system),
        reading: reading(&system),
    }
}

fn inventory(system: &System) -> Inventory {
    let networks = Networks::new_with_refreshed_list();
    let addresses = shape::addresses(networks.iter().flat_map(|(iface, data)| {
        data.ip_networks()
            .iter()
            .map(move |network| (iface.as_str(), network.addr))
    }));
    Inventory {
        hostname: System::host_name().unwrap_or_default(),
        os: Os {
            family: shape::os_family(std::env::consts::OS).to_owned(),
            name: System::name().unwrap_or_default(),
            version: System::os_version().unwrap_or_default(),
            kernel: System::kernel_version(),
        },
        arch: std::env::consts::ARCH.to_owned(),
        cpu: Cpu {
            model: system
                .cpus()
                .first()
                .map(|cpu| cpu.brand().trim().to_owned())
                .unwrap_or_default(),
            physical_cores: System::physical_core_count(),
            logical_cores: system.cpus().len(),
        },
        booted_at: shape::iso_from_unix(System::boot_time()),
        addresses,
    }
}

fn reading(system: &System) -> Reading {
    let disks = Disks::new_with_refreshed_list();
    let raw: Vec<RawDisk> = disks
        .iter()
        .map(|disk| RawDisk {
            mount: disk.mount_point().to_string_lossy().into_owned(),
            file_system: disk.file_system().to_string_lossy().into_owned(),
            total: disk.total_space(),
            available: disk.available_space(),
        })
        .collect();
    let load = System::load_average();
    Reading {
        cpu_pct: shape::percent(system.global_cpu_usage()),
        load1: (load.one.is_finite() && load.one >= 0.0 && !cfg!(windows))
            .then(|| (load.one * 100.0).round() / 100.0),
        mem: Usage::new(system.used_memory(), system.total_memory()),
        swap: Usage::new(system.used_swap(), system.total_swap()),
        disks: shape::disks(&raw),
    }
}
