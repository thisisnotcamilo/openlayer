//! openlayer-tui, the terminal client.
//!
//! Startup to the first frame does no network I/O (cold start 150 ms): parse the arguments,
//! resolve the environment from variables, the TUI's state file, and at most one
//! `.devstack.json`, read the TUI's own session file, enter the terminal, and draw. The probe,
//! the runtime, discovery, the driver, and every shape start after that frame.

mod clipboard;
mod event_loop;
mod external_editor;
mod pixels;
mod terminal;
mod timing;
mod view;

use std::fmt;
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use openlayer_client::{Client, EnvChoice, EnvError, Environment, Focus, SessionFile, TaskId};
use openlayer_tui_app::{App, OpenArg, first_screen, focus_of};

use crate::timing::{Budget, Timing};

const USAGE: &str =
    "Usage: openlayer-tui [--server <url> | --env devstack[:<stack>]] [<task-id-or-slug>]";

/// `openlayer-tui [--server <url> | --env devstack[:<stack>]] [<task-id-or-slug>]`
#[derive(Debug, PartialEq, Eq)]
struct Args {
    env: EnvChoice,
    open: Option<OpenArg>,
}

#[derive(Debug, PartialEq, Eq)]
enum ArgsError {
    Env(EnvError),
    MissingValue(&'static str),
    UnknownFlag(String),
    ExtraArgument(String),
}

impl fmt::Display for ArgsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Env(error) => write!(f, "Could not start openlayer-tui: {error}."),
            Self::MissingValue(flag) => {
                write!(f, "Could not start openlayer-tui: {flag} needs a value.")
            }
            Self::UnknownFlag(flag) => {
                write!(f, "Could not start openlayer-tui: {flag} is not an option.")
            }
            Self::ExtraArgument(arg) => {
                write!(
                    f,
                    "Could not start openlayer-tui: {arg} is a second task; name one."
                )
            }
        }?;
        write!(f, "\n{USAGE}")
    }
}

/// Three arguments do not need a parser crate. With no task named, the working directory's single
/// `.openlayer/tasks/<slug>` link names it (ADR-20).
fn parse_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Result<Args, ArgsError> {
    let mut env = None;
    let mut server = None;
    let mut open = None;
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        if arg == "--env" {
            env = Some(args.next().ok_or(ArgsError::MissingValue("--env"))?);
        } else if let Some(value) = arg.strip_prefix("--env=") {
            env = Some(value.to_owned());
        } else if arg == "--server" {
            server = Some(args.next().ok_or(ArgsError::MissingValue("--server"))?);
        } else if let Some(value) = arg.strip_prefix("--server=") {
            server = Some(value.to_owned());
        } else if arg.starts_with('-') {
            return Err(ArgsError::UnknownFlag(arg));
        } else if open.is_some() {
            return Err(ArgsError::ExtraArgument(arg));
        } else {
            open = Some(match TaskId::parse(&arg) {
                Ok(task) => OpenArg::Task(task),
                Err(_) => OpenArg::Slug(arg),
            });
        }
    }
    Ok(Args {
        env: EnvChoice::parse(env.as_deref(), server.as_deref()).map_err(ArgsError::Env)?,
        open: open.or_else(|| task_slug_from_directory(cwd).map(OpenArg::Slug)),
    })
}

/// The task a user means when they name none: the one whose `.openlayer/tasks/<slug>` link
/// sits in the directory or an ancestor, so a shell in a subdirectory of the worktree still
/// finds it. A checkout shared by several tasks holds several links; that is ambiguous, so it
/// returns `None` and Home opens.
fn task_slug_from_directory(directory: &Path) -> Option<String> {
    for ancestor in directory.ancestors() {
        let Ok(entries) = std::fs::read_dir(ancestor.join(".openlayer").join("tasks")) else {
            continue;
        };
        let mut slugs = entries.filter_map(|entry| {
            let entry = entry.ok()?;
            let file_type = entry.file_type().ok()?;
            let name = entry.file_name().into_string().ok()?;
            ((file_type.is_symlink() || file_type.is_dir()) && !name.starts_with('.'))
                .then_some(name)
        });
        let first = slugs.next();
        return if slugs.next().is_some() { None } else { first };
    }
    None
}

fn main() -> ExitCode {
    // The render worker is this binary too, started by `pixels::worker` after the first frame.
    // It must branch before anything else: no terminal, no environment, no session file.
    if std::env::args().nth(1).as_deref() == Some(pixels::RENDER_WORKER) {
        return pixels::worker::run();
    }
    let started = Instant::now();
    let cwd = std::env::current_dir().unwrap_or_default();
    let args = match parse_args(std::env::args().skip(1), &cwd) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::from(2);
        }
    };
    let remember = matches!(args.env, EnvChoice::Server(_));
    let environment = match Environment::resolve(args.env, &cwd) {
        Ok(environment) => environment,
        Err(error) => {
            eprintln!("Could not start openlayer-tui: {error}.");
            return ExitCode::from(2);
        }
    };
    let saved = SessionFile::of(&environment).load();
    let (screen, home) = first_screen(args.open);
    let client = Client::new(environment.clone(), saved, Focus::Home(home.scope.clone()));
    let mut app = App::new(client, screen, home, Instant::now());
    let focus = focus_of(&app);
    app.client.focus(focus);

    let (mut terminal, guard) = match terminal::enter() {
        Ok(entered) => entered,
        Err(error) => {
            eprintln!("Could not open the terminal: {error}");
            return ExitCode::FAILURE;
        }
    };
    if let Ok(size) = terminal.size() {
        app.size = (size.width, size.height);
    }
    let mut timing = Timing::from_env();
    let mut view = view::View::default();
    view.no_color = std::env::var_os("NO_COLOR").is_some_and(|value| !value.is_empty());
    if terminal.draw(|frame| view.draw(frame, &app)).is_err() {
        return ExitCode::FAILURE;
    }
    timing.record(Budget::ColdStart, started, Instant::now());
    // After the first frame, so its rounds never delay it, and before the loop's EventStream,
    // because both read the same input.
    let probe = terminal::probe();
    view.inside_tmux = probe.capabilities.inside_tmux;
    view.hyperlinks = probe.capabilities.hyperlinks;
    app.reports_shift_enter = probe.capabilities.shift_enter;
    if let Err(error) = guard.use_keyboard(probe.capabilities.keyboard()) {
        drop(guard);
        eprintln!("Could not keep drawing to the terminal: {error}");
        return ExitCode::FAILURE;
    }

    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    else {
        return ExitCode::FAILURE;
    };
    let start = event_loop::Start {
        app,
        terminal,
        guard,
        view,
        environment,
        remember,
        timing,
        typed_input: probe.typed_input,
        capabilities: probe.capabilities,
    };
    // The loop restores the terminal as it ends.
    let result = runtime.block_on(event_loop::run(start));
    // Printed on the restored screen, where it stays readable after the TUI is gone.
    if let Some(notice) = probe.notice {
        eprintln!("{notice}");
    }
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Could not keep drawing to the terminal: {error}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    type Expected = Result<(EnvChoice, Option<OpenArg>), ArgsError>;

    fn parse(args: &[&str]) -> Result<Args, ArgsError> {
        let empty = tempfile::tempdir().expect("a temp dir");
        parse_args(args.iter().map(|a| (*a).to_owned()), empty.path())
    }

    #[test]
    fn arguments_parse_to_an_environment_and_a_task() {
        let task = "0195f7a2-8d1e-7c3a-9b4f-2a6c1d0e5f71";
        let stack =
            |id| EnvChoice::Devstack(Some(openlayer_client::StackId::parse(id).expect("a stack")));
        let url = "https://openlayer.acme.example";
        let server = || EnvChoice::Server(openlayer_client::Server::parse(url).expect("a server"));
        let cases: [(&[&str], Expected); 13] = [
            (&[], Ok((EnvChoice::Remembered, None))),
            (&["--server", url], Ok((server(), None))),
            (
                &[task, "--server=https://OPENLAYER.acme.example/"],
                Ok((
                    server(),
                    Some(OpenArg::Task(TaskId::parse(task).expect("a task id"))),
                )),
            ),
            (
                &["--env", "devstack"],
                Ok((EnvChoice::Devstack(None), None)),
            ),
            (
                &["--env=devstack:wt-a", "fix-login-a1b2c3"],
                Ok((
                    stack("wt-a"),
                    Some(OpenArg::Slug("fix-login-a1b2c3".to_owned())),
                )),
            ),
            (&["--env"], Err(ArgsError::MissingValue("--env"))),
            (&["--server"], Err(ArgsError::MissingValue("--server"))),
            (
                &["--env", "prod"],
                Err(ArgsError::Env(EnvError::Unknown("prod".to_owned()))),
            ),
            (
                &["--server", url, "--env", "devstack"],
                Err(ArgsError::Env(EnvError::TwoTargets)),
            ),
            (
                &["--server", "openlayer.acme.example/app"],
                Err(ArgsError::Env(EnvError::InvalidServer(
                    openlayer_client::OriginRefusal::NotUrl,
                ))),
            ),
            (
                &["--verbose"],
                Err(ArgsError::UnknownFlag("--verbose".to_owned())),
            ),
            (
                &["--server", url, "one", "two"],
                Err(ArgsError::ExtraArgument("two".to_owned())),
            ),
            (
                &["--server", "http://openlayer.acme.example"],
                Err(ArgsError::Env(EnvError::InvalidServer(
                    openlayer_client::OriginRefusal::NotHttps,
                ))),
            ),
        ];
        for (args, expected) in cases {
            let parsed = parse(args).map(|a| (a.env, a.open));
            assert_eq!(parsed, expected, "for {args:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn task_slug_comes_from_the_single_task_symlink_in_an_ancestor() {
        // Given a checkout with an empty .openlayer/tasks and a shell two levels down
        let root = tempfile::tempdir().expect("a temp dir");
        let tasks = root.path().join(".openlayer").join("tasks");
        std::fs::create_dir_all(&tasks).expect("tasks dir");
        let nested = root.path().join("src").join("deep");
        std::fs::create_dir_all(&nested).expect("nested dir");
        assert_eq!(task_slug_from_directory(&nested), None);

        // When one task link and a dotfile sit there, then the link names the task
        std::os::unix::fs::symlink(root.path(), tasks.join("fix-login-a1b2c3")).expect("link");
        std::fs::write(tasks.join(".DS_Store"), "").expect("dotfile");
        assert_eq!(
            task_slug_from_directory(&nested).as_deref(),
            Some("fix-login-a1b2c3")
        );
        let args =
            parse_args(["--env".to_owned(), "devstack:wt-a".to_owned()], &nested).expect("args");
        assert_eq!(
            args.open,
            Some(OpenArg::Slug("fix-login-a1b2c3".to_owned()))
        );

        // Given a shared checkout with two task links, then the task is ambiguous
        std::os::unix::fs::symlink(root.path(), tasks.join("other-task-d4e5f6")).expect("link");
        assert_eq!(task_slug_from_directory(&nested), None);
    }
}
