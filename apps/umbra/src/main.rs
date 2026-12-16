use std::{io::Write, process::ExitCode};

const USAGE: &str = "\
Usage: umbra <command>

Commands:
  snapshot [--pretty]                   Print this machine's state as JSON
  enroll <server> <code> [--pin <pin>] [--allow-http]
                                        Join a Penumbra server with a code from it.
                                        --pin trusts only the server key it names
                                        (sha256//..., shown with the code)
  run [--once]                          Report to the server until stopped, or once
  version                               Print the agent version
  help                                  Print this help

State lives in UMBRA_STATE_DIR, else $STATE_DIRECTORY, else a per-OS default.
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["snapshot"] => print_snapshot(false),
        ["snapshot", "--pretty"] => print_snapshot(true),
        ["enroll", server, code, rest @ ..] if enroll_options(rest).is_some() => {
            let (pin, allow_http) = enroll_options(rest).unwrap_or_default();
            enroll(server, code, pin, allow_http)
        }
        ["run"] => run(false),
        ["run", "--once"] => run(true),
        ["version" | "--version" | "-V"] => print_out(&format!("umbra {}\n", umbra::VERSION)),
        ["help" | "--help" | "-h"] => print_out(USAGE),
        _ => {
            eprint!("{USAGE}");
            ExitCode::from(2)
        }
    }
}

fn fail(message: &str) -> ExitCode {
    eprintln!("umbra: {message}");
    ExitCode::FAILURE
}

fn state_dir() -> std::path::PathBuf {
    umbra::state::dir(|key| std::env::var(key).ok())
}

/// `[--pin <pin>] [--allow-http]`, in either order, each at most once.
fn enroll_options<'a>(mut rest: &[&'a str]) -> Option<(Option<&'a str>, bool)> {
    let (mut pin, mut allow_http) = (None, false);
    loop {
        match rest {
            [] => return Some((pin, allow_http)),
            ["--pin", value, tail @ ..] if pin.is_none() => {
                pin = Some(*value);
                rest = tail;
            }
            ["--allow-http", tail @ ..] if !allow_http => {
                allow_http = true;
                rest = tail;
            }
            _ => return None,
        }
    }
}

fn enroll(server: &str, code: &str, pin: Option<&str>, allow_http: bool) -> ExitCode {
    let dir = state_dir();
    match umbra::state::load(&dir) {
        Ok(Some(existing)) => {
            return fail(&format!(
                "already enrolled with {} as {}. Remove {} to enroll again.",
                existing.server,
                existing.agent_id,
                dir.join("agent.json").display()
            ));
        }
        Ok(None) => {}
        Err(error) => return fail(&format!("could not read state: {error}")),
    }
    let base = match umbra::client::check_url(server, allow_http) {
        Ok(base) => base,
        Err(message) => return fail(&message),
    };
    let http = match umbra::client::Http::new(base.clone(), pin) {
        Ok(http) => http,
        Err(message) => return fail(&message),
    };
    let request = umbra_proto::wire::EnrollRequest {
        code: code.to_owned(),
        hostname: umbra::collect().inventory.hostname,
    };
    let reply = match http.enroll(&request) {
        Ok(reply) => reply,
        Err(error) => return fail(&format!("enrolment failed: {error}")),
    };
    let state = umbra::state::State {
        server: base,
        agent_id: reply.agent_id,
        token: reply.token,
        seq: 0,
        allow_http,
        pin: pin.map(|pin| pin.trim().to_owned()),
    };
    if let Err(error) = umbra::state::save(&dir, &state) {
        return fail(&format!("enrolled, but could not save state: {error}"));
    }
    print_out(&format!(
        "Enrolled as {} with {}. Start reporting with `umbra run`.\n",
        state.agent_id, state.server
    ))
}

fn run(once: bool) -> ExitCode {
    let dir = state_dir();
    let mut state = match umbra::state::load(&dir) {
        Ok(Some(state)) => state,
        Ok(None) => return fail("not enrolled: run `umbra enroll <server> <code>` first"),
        Err(error) => return fail(&format!("could not read state: {error}")),
    };
    let base = match umbra::client::check_url(&state.server, state.allow_http) {
        Ok(base) => base,
        Err(message) => return fail(&message),
    };
    let http = match umbra::client::Http::new(base, state.pin.as_deref()) {
        Ok(http) => http,
        Err(message) => return fail(&message),
    };
    if once {
        let mut save = |state: &umbra::state::State| umbra::state::save(&dir, state);
        return match umbra::run::tick(&http, &mut state, umbra::collect(), &mut save) {
            umbra::run::Outcome::Sent { .. } => ExitCode::SUCCESS,
            umbra::run::Outcome::Failed => ExitCode::FAILURE,
            umbra::run::Outcome::Refused(reason) => {
                fail(&format!("the server refused this agent: {reason}"))
            }
        };
    }
    let reason = umbra::run::run(
        &http,
        &mut state,
        umbra::collect,
        |state| umbra::state::save(&dir, state),
        std::thread::sleep,
    );
    // Exit 0 so systemd and launchd, which restart only on failure, leave a
    // revoked agent stopped.
    eprintln!("umbra: the server refused this agent: {reason}. Stopping; enroll again to resume.");
    ExitCode::SUCCESS
}

fn print_snapshot(pretty: bool) -> ExitCode {
    let snapshot = umbra::collect();
    let json = if pretty {
        serde_json::to_string_pretty(&snapshot)
    } else {
        serde_json::to_string(&snapshot)
    };
    match json {
        Ok(json) => print_out(&format!("{json}\n")),
        Err(error) => {
            eprintln!("umbra: could not encode the snapshot: {error}");
            ExitCode::FAILURE
        }
    }
}

/// A closed pipe (`umbra snapshot | head`) is not an error worth a panic.
fn print_out(text: &str) -> ExitCode {
    match std::io::stdout().lock().write_all(text.as_bytes()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) if error.kind() == std::io::ErrorKind::BrokenPipe => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("umbra: {error}");
            ExitCode::FAILURE
        }
    }
}
