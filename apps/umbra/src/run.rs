//! The report loop: collect, send, wait the interval the server asked for.
//! The server keeps only the latest state for now, so a failed send is not
//! queued: the next attempt carries a fresh snapshot under a new `seq`.
//! A spool lands with metric history (docs/UMBRA.md, slice 5).

use std::time::Duration;

use umbra_proto::{Snapshot, wire::IngestRequest};

use crate::{
    client::{CallError, Server},
    state::State,
};

const BACKOFF_MIN: Duration = Duration::from_secs(5);
const BACKOFF_MAX: Duration = Duration::from_mins(5);
const INTERVAL_MIN_SECS: u32 = 10;

/// What one pass did, so `run` knows how long to wait.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Sent { interval: Duration },
    Failed,
    Refused(String),
}

/// One report. `seq` is saved before the send, so a crash never reuses one.
pub fn tick(
    server: &impl Server,
    state: &mut State,
    snapshot: Snapshot,
    save: &mut impl FnMut(&State) -> std::io::Result<()>,
) -> Outcome {
    state.seq += 1;
    if let Err(error) = save(state) {
        eprintln!("umbra: could not save state: {error}");
        return Outcome::Failed;
    }
    let request = IngestRequest {
        seq: state.seq,
        snapshot,
    };
    match server.ingest(&state.token, &request) {
        Ok(reply) => Outcome::Sent {
            interval: Duration::from_secs(u64::from(
                reply.config.interval_secs.max(INTERVAL_MIN_SECS),
            )),
        },
        Err(CallError::Transient(message)) => {
            eprintln!("umbra: report failed, will retry: {message}");
            Outcome::Failed
        }
        Err(CallError::Refused(message)) => Outcome::Refused(message),
    }
}

/// Doubles from `BACKOFF_MIN` to `BACKOFF_MAX`.
#[must_use]
pub fn backoff(failures: u32) -> Duration {
    BACKOFF_MIN
        .saturating_mul(2_u32.saturating_pow(failures.saturating_sub(1)))
        .min(BACKOFF_MAX)
}

/// Reports until the server refuses the token.
pub fn run(
    server: &impl Server,
    state: &mut State,
    collect: impl Fn() -> Snapshot,
    mut save: impl FnMut(&State) -> std::io::Result<()>,
    sleep: impl Fn(Duration),
) -> String {
    let mut failures = 0;
    loop {
        match tick(server, state, collect(), &mut save) {
            Outcome::Sent { interval } => {
                failures = 0;
                sleep(interval);
            }
            Outcome::Failed => {
                failures += 1;
                sleep(backoff(failures));
            }
            Outcome::Refused(message) => return message,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};

    use umbra_proto::wire::{AgentConfig, IngestReply};

    use super::*;

    struct Fake {
        replies: RefCell<Vec<Result<IngestReply, CallError>>>,
        seen: RefCell<Vec<u64>>,
    }

    impl Server for Fake {
        fn ingest(&self, _: &str, request: &IngestRequest) -> Result<IngestReply, CallError> {
            self.seen.borrow_mut().push(request.seq);
            self.replies.borrow_mut().remove(0)
        }
    }

    fn ok(acked: u64, interval_secs: u32) -> IngestReply {
        IngestReply {
            acked,
            config: AgentConfig { interval_secs },
        }
    }

    fn state() -> State {
        State {
            server: "https://hub".to_owned(),
            agent_id: "a".to_owned(),
            token: "umb_x".to_owned(),
            seq: 7,
            allow_http: false,
            pin: None,
        }
    }

    #[test]
    fn reports_at_the_servers_interval_and_backs_off_on_failure() {
        let fake = Fake {
            replies: RefCell::new(vec![
                Ok(ok(8, 60)),
                Err(CallError::Transient("down".to_owned())),
                Err(CallError::Transient("down".to_owned())),
                Ok(ok(11, 1)),
                Err(CallError::Refused("revoked".to_owned())),
            ]),
            seen: RefCell::default(),
        };
        let mut state = state();
        let saved = Cell::new(0);
        let slept = RefCell::new(vec![]);
        let reason = run(
            &fake,
            &mut state,
            crate::collect,
            |s| {
                saved.set(s.seq);
                Ok(())
            },
            |d| slept.borrow_mut().push(d.as_secs()),
        );
        assert_eq!(reason, "revoked");
        assert_eq!(*fake.seen.borrow(), vec![8, 9, 10, 11, 12]);
        assert_eq!(saved.get(), 12);
        assert_eq!(*slept.borrow(), vec![60, 5, 10, 10]);
    }

    #[test]
    fn backoff_is_capped() {
        assert_eq!(backoff(1), BACKOFF_MIN);
        assert_eq!(backoff(3), Duration::from_secs(20));
        assert_eq!(backoff(40), BACKOFF_MAX);
    }
}
