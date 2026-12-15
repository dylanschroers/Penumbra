//! What the agent keeps between runs: where it reports, its token and the
//! last `seq` it used. One small JSON file, written whole and renamed into
//! place, readable only by its owner.

use std::{
    fs,
    io::{self, Write as _},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub server: String,
    pub agent_id: String,
    pub token: String,
    pub seq: u64,
    /// Set by `enroll --allow-http`, so `run` keeps the same choice.
    #[serde(default)]
    pub allow_http: bool,
    /// Set by `enroll --pin`: the only server key this agent trusts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<String>,
}

const FILE: &str = "agent.json";

/// `UMBRA_STATE_DIR`, else `$STATE_DIRECTORY` (systemd), else a per-OS
/// default.
#[must_use]
pub fn dir(get: impl Fn(&str) -> Option<String>) -> PathBuf {
    if let Some(dir) = get("UMBRA_STATE_DIR").or_else(|| get("STATE_DIRECTORY")) {
        return PathBuf::from(dir);
    }
    if cfg!(target_os = "macos")
        && let Some(home) = get("HOME")
    {
        return PathBuf::from(home).join("Library/Application Support/umbra");
    }
    if cfg!(windows)
        && let Some(data) = get("ProgramData")
    {
        return PathBuf::from(data).join("umbra");
    }
    PathBuf::from("/var/lib/umbra")
}

pub fn load(dir: &Path) -> io::Result<Option<State>> {
    match fs::read(dir.join(FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub fn save(dir: &Path, state: &State) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let json = serde_json::to_vec_pretty(state).map_err(io::Error::other)?;
    let temp = dir.join(format!("{FILE}.tmp"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp)?;
    file.write_all(&json)?;
    file.sync_all()?;
    fs::rename(temp, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> State {
        State {
            server: "https://hub:8787".to_owned(),
            agent_id: "a1".to_owned(),
            token: "umb_x".to_owned(),
            seq: 4,
            allow_http: false,
            pin: None,
        }
    }

    #[test]
    fn saves_and_loads() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()).unwrap(), None);
        save(dir.path(), &state()).unwrap();
        assert_eq!(load(dir.path()).unwrap(), Some(state()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(dir.path().join(FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn picks_a_directory() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |key: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == key)
                    .map(|(_, v)| (*v).to_owned())
            }
        };
        assert_eq!(dir(env(&[("UMBRA_STATE_DIR", "/x")])), PathBuf::from("/x"));
        assert_eq!(dir(env(&[("STATE_DIRECTORY", "/y")])), PathBuf::from("/y"));
    }
}
