//! A real snapshot of the machine running the tests.

use serde_json::Value;

#[test]
fn reads_this_machine() {
    let snapshot = umbra::collect();
    let inventory = &snapshot.inventory;
    assert!(!inventory.hostname.is_empty());
    assert!(inventory.cpu.logical_cores > 0);
    assert_eq!(
        inventory.os.family,
        umbra::shape::os_family(std::env::consts::OS)
    );

    let reading = &snapshot.reading;
    assert!((0.0..=100.0).contains(&reading.cpu_pct));
    assert!(reading.mem.total > 0);
    assert!(reading.mem.used <= reading.mem.total);
    assert!(reading.swap.used <= reading.swap.total);
    assert!(!reading.disks.is_empty(), "no disk reported");
    for disk in &reading.disks {
        assert!(disk.used <= disk.total, "{}", disk.mount);
    }
}

#[test]
fn serializes_with_the_fleet_contract_names() {
    let json = serde_json::to_value(umbra::collect()).unwrap();
    for key in [
        "schema",
        "agentVersion",
        "collectedAt",
        "inventory",
        "reading",
    ] {
        assert!(json.get(key).is_some(), "missing {key}");
    }
    let reading = &json["reading"];
    for key in ["cpuPct", "mem", "swap", "disks"] {
        assert!(reading.get(key).is_some(), "missing reading.{key}");
    }
    assert!(reading["mem"]["used"].is_u64());
    let collected = json["collectedAt"].as_str().unwrap();
    assert_eq!(collected.len(), "2026-01-01T00:00:00.000Z".len());
    assert!(collected.ends_with('Z'));
    if let Some(Value::Array(addresses)) = json["inventory"].get("addresses") {
        for address in addresses {
            let network = address["network"].as_str().unwrap();
            assert!(["zerotier", "lan", "other"].contains(&network));
        }
    }
}
