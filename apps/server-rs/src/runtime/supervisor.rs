//! Runs `llama-server` in router mode as a child process: starts it, restarts
//! it after a crash, and stops it with the server.

use std::{
    collections::VecDeque,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::Serialize;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, BufReader},
    process::{Child, Command},
    sync::watch,
};

use crate::config::SupervisedLlama;

const HEALTH_POLL: Duration = Duration::from_millis(250);
const READY_TIMEOUT: Duration = Duration::from_mins(2);
const STOP_GRACE: Duration = Duration::from_secs(5);
const CRASH_WINDOW: Duration = Duration::from_mins(10);
const MAX_CRASHES: usize = 5;
const MAX_BACKOFF: Duration = Duration::from_mins(1);
const LOG_LINES: usize = 200;
const REPORTED_LINES: usize = 20;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Off,
    Starting,
    Ready,
    /// Gave up after repeated crashes, or could not start at all.
    Crashed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Snapshot {
    pub state: State,
    pub pid: Option<u32>,
    pub restarts: u32,
    pub log: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Supervisor {
    inner: Arc<Inner>,
}

#[derive(Debug)]
struct Inner {
    config: SupervisedLlama,
    key: String,
    run: watch::Sender<bool>,
    status: watch::Sender<Status>,
    log: Mutex<VecDeque<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Status {
    state: State,
    pid: Option<u32>,
    restarts: u32,
}

impl Supervisor {
    /// Spawns the control task; the child starts now if autostart is on.
    #[must_use]
    pub fn spawn(config: SupervisedLlama, client: reqwest::Client) -> Self {
        let key = uuid::Uuid::new_v4().simple().to_string();
        let (run, _) = watch::channel(config.autostart);
        let (status, _) = watch::channel(Status {
            state: State::Off,
            pid: None,
            restarts: 0,
        });
        let supervisor = Self {
            inner: Arc::new(Inner {
                config,
                key,
                run,
                status,
                log: Mutex::new(VecDeque::new()),
            }),
        };
        tokio::spawn(control(supervisor.inner.clone(), client));
        supervisor
    }

    #[must_use]
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.inner.config.port)
    }

    /// Generated per process and never sent to a client.
    #[must_use]
    pub fn api_key(&self) -> &str {
        &self.inner.key
    }

    #[must_use]
    pub fn snapshot(&self) -> Snapshot {
        let status = *self.inner.status.borrow();
        let log = self.inner.log.lock().map_or_else(
            |_| Vec::new(),
            |log| {
                log.iter()
                    .skip(log.len().saturating_sub(REPORTED_LINES))
                    .cloned()
                    .collect()
            },
        );
        Snapshot {
            state: status.state,
            pid: status.pid,
            restarts: status.restarts,
            log,
        }
    }

    pub fn start(&self) {
        self.inner.status.send_modify(|status| {
            if status.state == State::Crashed {
                status.state = State::Off;
                status.restarts = 0;
            }
        });
        self.inner.run.send_replace(true);
    }

    pub fn stop(&self) {
        self.inner.run.send_replace(false);
    }

    /// Stops the child and waits until it has exited.
    pub async fn shutdown(&self) {
        self.stop();
        let mut status = self.inner.status.subscribe();
        let _ = status.wait_for(|status| status.pid.is_none()).await;
    }
}

impl Inner {
    fn set(&self, change: impl FnOnce(&mut Status)) {
        self.status.send_modify(change);
    }

    fn record(&self, line: &str) {
        let line = line.replace(&self.key, "[key]");
        if let Ok(mut log) = self.log.lock() {
            if log.len() == LOG_LINES {
                log.pop_front();
            }
            log.push_back(line);
        }
    }

    fn command(&self) -> Command {
        let config = &self.config;
        let mut command = Command::new(&config.bin);
        command
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(config.port.to_string())
            .arg("--models-dir")
            .arg(&config.models_dir)
            .arg("--jinja")
            .arg("--api-key")
            .arg(&self.key);
        if let Some(preset) = &config.preset {
            command.arg("--models-preset").arg(preset);
        }
        command
            .args(&config.args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        command
    }
}

fn capture(inner: &Arc<Inner>, stream: Option<impl AsyncRead + Unpin + Send + 'static>) {
    let Some(stream) = stream else { return };
    let inner = inner.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stream).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            inner.record(&line);
        }
    });
}

enum Ended {
    /// Asked to stop; the child is gone.
    Stopped,
    /// Exited or never became ready.
    Crashed,
}

async fn control(inner: Arc<Inner>, client: reqwest::Client) {
    let mut run = inner.run.subscribe();
    let mut crashes: VecDeque<Instant> = VecDeque::new();
    loop {
        if run.wait_for(|run| *run).await.is_err() {
            return;
        }
        let mut child = match inner.command().spawn() {
            Ok(child) => child,
            Err(error) => {
                inner.record(&format!(
                    "could not start {}: {error}",
                    inner.config.bin.display()
                ));
                inner.set(|status| status.state = State::Crashed);
                inner.run.send_replace(false);
                continue;
            }
        };
        capture(&inner, child.stdout.take());
        capture(&inner, child.stderr.take());
        inner.set(|status| {
            status.state = State::Starting;
            status.pid = child.id();
        });

        let ended = watch_child(&inner, &client, &mut child, &mut run).await;
        inner.set(|status| status.pid = None);
        match ended {
            Ended::Stopped => {
                inner.set(|status| status.state = State::Off);
                crashes.clear();
            }
            Ended::Crashed => {
                let now = Instant::now();
                crashes.push_back(now);
                while crashes
                    .front()
                    .is_some_and(|at| now.duration_since(*at) > CRASH_WINDOW)
                {
                    crashes.pop_front();
                }
                if crashes.len() >= MAX_CRASHES {
                    inner.record("llama-server kept crashing; start it again once fixed");
                    inner.set(|status| status.state = State::Crashed);
                    inner.run.send_replace(false);
                    crashes.clear();
                    continue;
                }
                inner.set(|status| {
                    status.state = State::Starting;
                    status.restarts += 1;
                });
                tokio::select! {
                    () = tokio::time::sleep(backoff(crashes.len())) => {}
                    _ = run.wait_for(|run| !*run) => {
                        inner.set(|status| status.state = State::Off);
                    }
                }
            }
        }
    }
}

/// 1s after the first crash in the window, doubling to a minute.
fn backoff(crashes: usize) -> Duration {
    let exponent = u32::try_from(crashes.saturating_sub(1))
        .unwrap_or(u32::MAX)
        .min(6);
    (Duration::from_secs(1) * 2u32.pow(exponent)).min(MAX_BACKOFF)
}

async fn watch_child(
    inner: &Arc<Inner>,
    client: &reqwest::Client,
    child: &mut Child,
    run: &mut watch::Receiver<bool>,
) -> Ended {
    let group = child.id();
    let health = format!("http://127.0.0.1:{}/health", inner.config.port);
    let started = Instant::now();
    let mut ready = false;
    let mut poll = tokio::time::interval(HEALTH_POLL);
    loop {
        tokio::select! {
            exit = child.wait() => {
                let code = exit.map_or_else(|error| error.to_string(), |status| status.to_string());
                inner.record(&format!("llama-server exited: {code}"));
                // Model servers it spawned outlive it and hold memory.
                kill_group(group);
                return Ended::Crashed;
            }
            changed = run.changed() => {
                if changed.is_err() || !*run.borrow() {
                    terminate(child).await;
                    return Ended::Stopped;
                }
            }
            _ = poll.tick(), if !ready => {
                let up = client
                    .get(&health)
                    .timeout(HEALTH_POLL * 4)
                    .send()
                    .await
                    .is_ok_and(|response| response.status().is_success());
                if up {
                    ready = true;
                    inner.set(|status| status.state = State::Ready);
                } else if started.elapsed() > READY_TIMEOUT {
                    inner.record("llama-server did not become healthy in time");
                    terminate(child).await;
                    return Ended::Crashed;
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Stop {
    Term,
    Kill,
}

#[cfg(unix)]
fn signal_group(group: Option<u32>, stop: Stop) {
    use nix::sys::signal::{Signal, killpg};
    let signal = match stop {
        Stop::Term => Signal::SIGTERM,
        Stop::Kill => Signal::SIGKILL,
    };
    if let Some(pid) = group.and_then(|pid| i32::try_from(pid).ok()) {
        let _ = killpg(nix::unistd::Pid::from_raw(pid), signal);
    }
}

#[cfg(not(unix))]
fn signal_group(_group: Option<u32>, _stop: Stop) {}

fn kill_group(group: Option<u32>) {
    signal_group(group, Stop::Kill);
}

/// SIGTERM to the whole group, so router-spawned model servers go too, then
/// SIGKILL to whatever is left after the grace period.
async fn terminate(child: &mut Child) {
    let group = child.id();
    signal_group(group, Stop::Term);
    let _ = tokio::time::timeout(STOP_GRACE, child.wait()).await;
    kill_group(group);
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_to_a_minute() {
        assert_eq!(
            (1..=8).map(|n| backoff(n).as_secs()).collect::<Vec<_>>(),
            [1, 2, 4, 8, 16, 32, 60, 60]
        );
    }
}
