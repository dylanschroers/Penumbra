use std::{io::Write, process::ExitCode};

const USAGE: &str = "\
Usage: umbra <command>

Commands:
  snapshot [--pretty]  Print this machine's state as JSON
  version              Print the agent version
  help                 Print this help
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["snapshot"] => print_snapshot(false),
        ["snapshot", "--pretty"] => print_snapshot(true),
        ["version" | "--version" | "-V"] => print_out(&format!("umbra {}\n", umbra::VERSION)),
        ["help" | "--help" | "-h"] => print_out(USAGE),
        _ => {
            eprint!("{USAGE}");
            ExitCode::from(2)
        }
    }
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
