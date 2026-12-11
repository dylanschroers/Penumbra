//! Pure decisions about raw readings: which disks and addresses to report and
//! how to label them. Kept apart from collection so they can be tested.

use std::net::IpAddr;

use time::{OffsetDateTime, format_description::FormatItem, macros::format_description};

use crate::snapshot::{Address, Disk, Network, OsFamily};

/// One disk as the OS lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawDisk {
    pub mount: String,
    pub file_system: String,
    pub total: u64,
    pub available: u64,
}

/// File systems that hold no user data or only mirror another one.
const SKIPPED_FILE_SYSTEMS: &[&str] = &[
    "autofs", "devfs", "devtmpfs", "efivarfs", "nullfs", "overlay", "proc", "ramfs", "squashfs",
    "sysfs", "tmpfs",
];

/// Mounts under these hold OS internals or snap packages, not user data.
const SKIPPED_MOUNT_PREFIXES: &[&str] = &["/System/Volumes/", "/snap/", "/var/lib/docker/"];

/// The disks worth reporting, shortest mount first. Volumes that share one
/// pool of space (APFS volumes in a container, btrfs subvolumes) report the
/// same total and free space; only the first of them is kept.
#[must_use]
pub fn disks(raw: &[RawDisk]) -> Vec<Disk> {
    let mut kept: Vec<&RawDisk> = raw
        .iter()
        .filter(|disk| disk.total > 0)
        .filter(|disk| !SKIPPED_FILE_SYSTEMS.contains(&disk.file_system.as_str()))
        .filter(|disk| {
            !SKIPPED_MOUNT_PREFIXES
                .iter()
                .any(|prefix| disk.mount.starts_with(prefix))
        })
        .collect();
    kept.sort_by(|a, b| {
        a.mount
            .len()
            .cmp(&b.mount.len())
            .then_with(|| a.mount.cmp(&b.mount))
    });
    let mut seen: Vec<(u64, u64)> = Vec::new();
    kept.into_iter()
        .filter(|disk| {
            let pool = (disk.total, disk.available);
            if seen.contains(&pool) {
                false
            } else {
                seen.push(pool);
                true
            }
        })
        .map(|disk| Disk {
            mount: disk.mount.clone(),
            used: disk.total.saturating_sub(disk.available),
            total: disk.total,
        })
        .collect()
}

/// Reachable addresses, sorted, without loopback or link-local ones.
#[must_use]
pub fn addresses<'a>(raw: impl IntoIterator<Item = (&'a str, IpAddr)>) -> Vec<Address> {
    let mut found: Vec<Address> = raw
        .into_iter()
        .filter(|(_, ip)| is_reachable(*ip))
        .map(|(iface, ip)| Address {
            iface: iface.to_owned(),
            ip: ip.to_string(),
            network: network(iface, ip),
        })
        .collect();
    found.sort();
    found.dedup();
    found
}

fn is_reachable(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => !(v4.is_loopback() || v4.is_link_local() || v4.is_unspecified()),
        IpAddr::V6(v6) => !(v6.is_loopback() || v6.is_unspecified() || v6.is_unicast_link_local()),
    }
}

/// `ZeroTier` by its interface name (`zt*` on Linux, `feth*` on macOS), else a
/// private address is the LAN.
#[must_use]
pub fn network(iface: &str, ip: IpAddr) -> Network {
    if iface.starts_with("zt") || iface.starts_with("feth") {
        return Network::Zerotier;
    }
    let private = match ip {
        IpAddr::V4(v4) => v4.is_private(),
        IpAddr::V6(v6) => v6.is_unique_local(),
    };
    if private {
        Network::Lan
    } else {
        Network::Other
    }
}

/// `std::env::consts::OS` as the fleet contract names it. Umbra builds only
/// for these three.
#[must_use]
pub fn os_family(os: &str) -> OsFamily {
    match os {
        "macos" => OsFamily::Macos,
        "windows" => OsFamily::Windows,
        _ => OsFamily::Linux,
    }
}

/// A percentage rounded to one decimal and held to 0..=100.
#[must_use]
pub fn percent(value: f32) -> f64 {
    let value = f64::from(value);
    if value.is_finite() {
        (value.clamp(0.0, 100.0) * 10.0).round() / 10.0
    } else {
        0.0
    }
}

const ISO: &[FormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");

/// UTC with milliseconds, as JavaScript's `toISOString` writes it.
#[must_use]
pub fn iso(at: OffsetDateTime) -> String {
    at.to_offset(time::UtcOffset::UTC)
        .format(ISO)
        .unwrap_or_default()
}

/// Seconds since the epoch as an ISO time; `None` for zero (unknown).
#[must_use]
pub fn iso_from_unix(seconds: u64) -> Option<String> {
    if seconds == 0 {
        return None;
    }
    let seconds = i64::try_from(seconds).ok()?;
    OffsetDateTime::from_unix_timestamp(seconds).ok().map(iso)
}

#[cfg(test)]
mod tests {
    use std::net::{Ipv4Addr, Ipv6Addr};

    use super::*;

    fn raw(mount: &str, file_system: &str, total: u64, available: u64) -> RawDisk {
        RawDisk {
            mount: mount.to_owned(),
            file_system: file_system.to_owned(),
            total,
            available,
        }
    }

    #[test]
    fn keeps_one_volume_per_shared_pool() {
        let found = disks(&[
            raw("/System/Volumes/Data", "apfs", 500, 200),
            raw("/", "apfs", 500, 200),
            raw("/Volumes/Backup", "apfs", 2000, 1500),
        ]);
        assert_eq!(
            found,
            vec![
                Disk {
                    mount: "/".to_owned(),
                    used: 300,
                    total: 500
                },
                Disk {
                    mount: "/Volumes/Backup".to_owned(),
                    used: 500,
                    total: 2000
                },
            ]
        );
    }

    #[test]
    fn skips_pseudo_and_empty_file_systems() {
        let found = disks(&[
            raw("/", "ext4", 100, 40),
            raw("/dev/shm", "tmpfs", 50, 50),
            raw("/snap/core/1", "squashfs", 10, 0),
            raw("/snap/other", "ext4", 10, 1),
            raw("/boot/efi", "vfat", 0, 0),
            raw("/boot", "ext4", 20, 10),
        ]);
        let mounts: Vec<&str> = found.iter().map(|disk| disk.mount.as_str()).collect();
        assert_eq!(mounts, ["/", "/boot"]);
    }

    #[test]
    fn never_reports_more_used_than_total() {
        let found = disks(&[raw("/", "ext4", 100, 400)]);
        assert_eq!(found[0].used, 0);
    }

    #[test]
    fn labels_networks() {
        let zt = IpAddr::V4(Ipv4Addr::new(10, 144, 167, 228));
        assert_eq!(network("ztabcdef", zt), Network::Zerotier);
        assert_eq!(network("feth1234", zt), Network::Zerotier);
        assert_eq!(
            network("en0", IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20))),
            Network::Lan
        );
        assert_eq!(network("en0", "fd12::1".parse().unwrap()), Network::Lan);
        assert_eq!(
            network("en0", IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))),
            Network::Other
        );
    }

    #[test]
    fn drops_loopback_and_link_local_addresses() {
        let found = addresses([
            ("lo0", IpAddr::V4(Ipv4Addr::LOCALHOST)),
            ("lo0", IpAddr::V6(Ipv6Addr::LOCALHOST)),
            ("en0", "fe80::1".parse().unwrap()),
            ("en0", IpAddr::V4(Ipv4Addr::new(169, 254, 1, 1))),
            ("en0", IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20))),
            ("en0", IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20))),
        ]);
        assert_eq!(
            found,
            vec![Address {
                iface: "en0".to_owned(),
                ip: "192.168.1.20".to_owned(),
                network: Network::Lan,
            }]
        );
    }

    #[test]
    fn holds_percent_in_range() {
        assert!((percent(12.345) - 12.3).abs() < f64::EPSILON);
        assert!((percent(-3.0)).abs() < f64::EPSILON);
        assert!((percent(250.0) - 100.0).abs() < f64::EPSILON);
        assert!((percent(f32::NAN)).abs() < f64::EPSILON);
    }

    #[test]
    fn writes_times_like_javascript() {
        let at = OffsetDateTime::from_unix_timestamp(1_796_959_769).unwrap()
            + time::Duration::milliseconds(592);
        assert_eq!(iso(at), "2026-12-11T03:29:29.592Z");
        assert_eq!(iso_from_unix(0), None);
        assert_eq!(
            iso_from_unix(1_796_959_769).as_deref(),
            Some("2026-12-11T03:29:29.000Z")
        );
    }

    #[test]
    fn names_os_families() {
        assert_eq!(os_family("macos"), OsFamily::Macos);
        assert_eq!(os_family("linux"), OsFamily::Linux);
        assert_eq!(os_family("windows"), OsFamily::Windows);
    }
}
