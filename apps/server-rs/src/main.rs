use std::{io::IsTerminal as _, process::ExitCode};

use penumbra_server::config::Config;

fn main() -> ExitCode {
    let _ = dotenvy::from_path(".env");
    tracing_subscriber::fmt()
        .with_ansi(std::io::stdout().is_terminal())
        .with_target(false)
        .init();

    let config = match Config::from_env(|key| std::env::var(key).ok()) {
        Ok(config) => config,
        Err(error) => {
            tracing::error!(%error, "invalid configuration");
            return ExitCode::FAILURE;
        }
    };

    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(2));
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            tracing::error!(%error, "could not start the runtime");
            return ExitCode::FAILURE;
        }
    };

    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [command, label @ ..] = args.as_slice()
        && command == "enroll"
    {
        let label = label.join(" ");
        return match runtime.block_on(penumbra_server::enroll(&config, &label)) {
            Ok(issued) => {
                eprintln!(
                    "Enrolled \"{}\" ({}). Paste this token into the device's server settings; it is not shown again:",
                    issued.device.label, issued.device.id
                );
                println!("{}", issued.token);
                ExitCode::SUCCESS
            }
            Err(error) => {
                eprintln!("could not enroll: {error}");
                ExitCode::FAILURE
            }
        };
    }

    match runtime.block_on(penumbra_server::run(config)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(%error, "server failed");
            ExitCode::FAILURE
        }
    }
}
