//! openlayer-tui, the terminal client.
//!
//! Startup to the first frame does no network I/O (cold start 150 ms): parse the arguments,
//! resolve the environment from variables and at most one `.devstack.json`, read the TUI's own
//! session file, enter the terminal, and draw. The runtime, the driver, and every shape
//! start after that frame.

mod event_loop;
mod terminal;
mod timing;
mod view;

use std::process::ExitCode;
use std::time::Instant;

use openlayer_client::{Client, Driver, EnvChoice, EnvError, Environment, Focus, SessionFile};
use openlayer_tui_app::{App, OpenArg, first_screen, focus_of};

use crate::timing::{Budget, Timing};

/// `openlayer-tui [--env prod|devstack[:<stack>]] [<task-id-or-slug>]`
struct Args {
    env: EnvChoice,
    open: Option<OpenArg>,
}

fn parse_args() -> Result<Args, EnvError> {
    // TODO: hand parse (two flags do not need a parser crate); `--env` else
    // OPENLAYER_TUI_ENV through EnvChoice::parse; a positional that parses as a TaskId is
    // OpenArg::Task, else a slug; with none, the slug of the working directory's single
    // `.openlayer/tasks/<slug>` link in it or an ancestor (ADR-20; the prototype's
    // `task_slug_comes_from_the_single_task_symlink_in_an_ancestor` test ports here).
    todo!()
}

fn main() -> ExitCode {
    let started = Instant::now();
    let args = match parse_args() {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    let cwd = std::env::current_dir().unwrap_or_default();
    let environment = match Environment::resolve(args.env, &cwd) {
        Ok(environment) => environment,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    let saved = SessionFile::of(&environment).load();
    let (screen, home) = first_screen(args.open);
    let client = Client::new(environment.clone(), saved, Focus::Home(home.scope.clone()));
    let mut app = App::new(client, screen, home, Instant::now());
    let focus = focus_of(&app);
    app.client.focus(focus);

    let (mut terminal, _guard) = match terminal::enter() {
        Ok(entered) => entered,
        Err(error) => {
            eprintln!("Could not open the terminal: {error}");
            return ExitCode::FAILURE;
        }
    };
    let mut timing = Timing::from_env();
    if terminal.draw(|frame| view::draw(frame, &app)).is_err() {
        return ExitCode::FAILURE;
    }
    timing.record(Budget::ColdStart, started, Instant::now());

    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    else {
        return ExitCode::FAILURE;
    };
    let (driver, inbox) = Driver::new(&environment);
    match runtime.block_on(event_loop::run(app, terminal, driver, inbox, timing)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}
