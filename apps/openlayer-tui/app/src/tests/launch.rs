use openlayer_client::{Here, LaunchInto, LaunchRefused, Workflow};

use super::*;

/// The user's laptop, where the TUI runs, and an offline server.
struct Hosts {
    laptop: String,
    server: String,
}

fn hosts(fixture: &mut ClientFixture) -> Hosts {
    Hosts {
        laptop: fixture.own_host("laptop", true),
        server: fixture.own_host("server", false),
    }
}

fn app_at(fixture: &mut ClientFixture, hosts: &Hosts, screen: Screen) -> App {
    let mut app = app_with(fixture, screen);
    app.client.set_here(Here {
        hosts: vec![hosts.laptop.clone()],
        directory: "/work/here".to_owned(),
    });
    app
}

fn command(app: &mut App, fixture: &ClientFixture, line: &str) {
    press(app, &format!(":{line}<Enter>"));
    settle(app, fixture);
}

fn form(app: &App) -> &LaunchScreen {
    match &app.screen {
        Screen::Launch(screen) => screen,
        other => panic!("expected the launch screen, got {other:?}"),
    }
}

fn refusal(app: &App) -> Option<&LaunchRefused> {
    match app.notice() {
        Some(Notice::Refused(Refused::Launch(why))) => Some(why),
        _ => None,
    }
}

#[test]
fn new_launches_a_task_on_this_device_where_the_tui_runs() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    // Given :new, then the prompt has the keys
    command(&mut app, &fixture, "new");
    assert_eq!(app.layer(), Layer::Composer);

    press(&mut app, "Fix the login<Enter>");

    // Then one task is posted with the web's default workflow, which runs by itself
    let calls = calls(&mut app);
    let [
        Call::LaunchTask {
            task,
            session,
            name,
            message,
            host,
            directory,
            permissions_mode,
            ..
        },
    ] = calls.as_slice()
    else {
        panic!("expected one launch, got {calls:?}");
    };
    assert_eq!(
        (name.as_str(), directory.as_str()),
        ("Fix the login", "/work/here")
    );
    assert_eq!(host, &hosts.laptop);
    assert!(
        message.contains("rpi:create-research-questions"),
        "{message}"
    );
    assert_eq!(*permissions_mode, PermissionsMode::Bypass);
    // And its session is on screen with the prompt pending
    let screen = session_screen(&app);
    assert_eq!(
        (&screen.target.task, &screen.target.session),
        (task, session)
    );
    let view = app.client.session_view(&screen.target);
    assert_eq!(
        view.writes().filter_map(|w| w.text).collect::<Vec<_>>(),
        ["Fix the login"]
    );
    // And the next :new starts empty
    command(&mut app, &fixture, "new");
    assert_eq!(form(&app).composer.text(), "");
}

#[test]
fn the_settings_change_what_is_sent_and_another_host_drops_the_directory() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    command(&mut app, &fixture, "new");
    press(&mut app, "Fix it<Esc>q");
    assert_eq!(app.layer(), Layer::Launch);
    // Given the workflow one back from the first, which is freeform, and a typed directory
    press(&mut app, "hjj<Enter><C-u>/typed<Enter>");
    assert_eq!(form(&app).choices().directory.as_deref(), Some("/typed"));
    // When the host changes, then the path is not kept, as it belongs to the other machine
    press(&mut app, "kl");
    let choices = form(&app).choices();
    assert_eq!(choices.workflow, Some(Workflow::Freeform));
    assert_eq!(
        (choices.host.as_ref(), &choices.directory),
        (Some(&hosts.server), &None)
    );
    press(&mut app, "S");
    assert_eq!(refusal(&app), Some(&LaunchRefused::NoDirectory));
    press(&mut app, "j<Enter>work<Enter>S");
    assert_eq!(refusal(&app), Some(&LaunchRefused::RelativeDirectory));

    // Then a new task is sent to an offline host, where it waits
    press(&mut app, "<Enter><C-u>~/work<Enter>S");
    let calls = calls(&mut app);
    assert!(
        matches!(calls.as_slice(), [Call::LaunchTask { host, directory, message, permissions_mode, .. }]
            if host == &hosts.server && directory == "~/work" && message == "Fix it"
                && *permissions_mode == PermissionsMode::Default),
        "{calls:?}"
    );
}

#[test]
fn new_session_needs_an_open_task_and_an_online_host() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    command(&mut app, &fixture, "new-session");
    assert_eq!(app.notice(), Some(&Notice::Refused(Refused::NoTaskOpen)));

    app.screen = Screen::Task(TaskScreen::new(task_id(1)));
    command(&mut app, &fixture, "new-session");
    assert_eq!(
        form(&app).fields()[0],
        LaunchField::Host,
        "the task keeps its workflow"
    );
    // Given the offline host and a directory on it, then nothing is posted and the prompt stays
    press(&mut app, "Add tests<Esc>qlj<Enter><C-u>/x<Enter>S");
    assert!(
        matches!(refusal(&app), Some(LaunchRefused::HostOffline { host }) if host == "server"),
        "{:?}",
        app.notice()
    );
    assert!(calls(&mut app).is_empty());
    assert_eq!(form(&app).composer.text(), "Add tests");

    press(&mut app, "khS");
    let calls = calls(&mut app);
    assert!(
        matches!(calls.as_slice(), [Call::LaunchSession { task, prompt, host, directory, .. }]
            if task == &task_id(1) && prompt == "Add tests" && host == &hosts.laptop
                && directory == "/work/here"),
        "{calls:?}"
    );
}

#[test]
fn a_refused_launch_returns_with_its_prompt_its_choices_and_what_was_typed_since() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    command(&mut app, &fixture, "new");
    press(&mut app, "Fix it<Esc>qhS");
    let call = calls(&mut app).remove(0);
    // Given a follow-up typed while the launch is on its way
    press(&mut app, "ithen test");
    let input = fixtures::refuse(&call).expect("a post");
    send(&mut app, Msg::Core(input));

    assert_eq!(form(&app).composer.text(), "Fix it\n\nthen test");
    assert_eq!(form(&app).choices().workflow, Some(Workflow::Freeform));
    assert!(matches!(
        app.notice(),
        Some(Notice::Settled(Settled::LaunchRefused { .. }))
    ));
}

#[test]
fn a_launch_left_with_q_is_as_it_was_when_opened_again() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    command(&mut app, &fixture, "new");
    press(&mut app, "half a thought<Esc>qhq");
    assert_eq!(app.layer(), Layer::HomeList);
    command(&mut app, &fixture, "new");
    assert_eq!(form(&app).composer.text(), "half a thought");
    assert_eq!(form(&app).choices().workflow, Some(Workflow::Freeform));
}

#[test]
fn a_draft_opens_with_its_prompt_and_keeps_its_id_name_and_workflow() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    let draft = fixture.task("Dark mode", "dark-mode-a1b2c3");
    fixture.edit_task(&draft, |task| {
        task.is_draft = true;
        task.ticket_description = Some("Add a dark mode".to_owned());
        task.default_working_directory = Some("/work/app".to_owned());
        task.workflow_type = Some("freeform".to_owned());
    });
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    command(&mut app, &fixture, "drafts");
    assert_eq!(app.layer(), Layer::Drafts);
    press(&mut app, "<Enter>");
    settle(&mut app, &fixture);
    assert_eq!(
        form(&app).launches_into(),
        &LaunchInto::Draft(draft.clone())
    );
    assert_eq!(form(&app).composer.text(), "Add a dark mode");
    press(&mut app, "<Enter>");
    let call = calls(&mut app).remove(0);
    assert!(
        matches!(&call, Call::LaunchTask { task, name, message, directory, .. }
            if task == &draft && name == "Dark mode" && message == "Add a dark mode"
                && directory == "/work/app"),
        "{call:?}"
    );

    // Given the web launched it first, then its session opens and the prompt waits there unsent
    let running = session_id(1);
    let input = fixtures::launched_as(&call, &running).expect("a post");
    send(&mut app, Msg::Core(input));
    assert_eq!(
        session_screen(&app).target,
        SessionTarget {
            task: draft,
            session: running
        }
    );
    assert_eq!(session_screen(&app).composer.text(), "Add a dark mode");
    assert!(matches!(
        app.notice(),
        Some(Notice::Settled(Settled::LaunchedElsewhere { .. }))
    ));
}

#[test]
fn what_only_the_web_can_launch_is_refused_and_posts_nothing() {
    type Edit = fn(&mut openlayer_client::view::Task);
    let cases: [(Edit, LaunchRefused); 4] = [
        (
            |t| t.ticket_provider = Some("github".into()),
            LaunchRefused::DraftNeedsWeb,
        ),
        (
            |t| t.worktree_timing = Some("now".into()),
            LaunchRefused::DraftNeedsWeb,
        ),
        (
            |t| t.workflow_type = Some("oneshot".into()),
            LaunchRefused::DraftNeedsWeb,
        ),
        (
            |t| t.workspace_id = Some("w1".into()),
            LaunchRefused::ProjectTask,
        ),
    ];
    for (edit, why) in cases {
        let mut fixture = world().fixture;
        let hosts = hosts(&mut fixture);
        let draft = fixture.task("Draft", "draft-a1b2c3");
        fixture.edit_task(&draft, |task| {
            task.is_draft = true;
            task.ticket_description = Some("Do it".to_owned());
            edit(task);
        });
        let mut app = app_at(&mut fixture, &hosts, Screen::Home);
        command(&mut app, &fixture, "drafts");
        press(&mut app, "<Enter>");
        settle(&mut app, &fixture);
        press(&mut app, "<Enter>");
        assert_eq!(refusal(&app), Some(&why));
        assert!(calls(&mut app).is_empty());
    }
}

#[test]
fn a_mirror_host_is_not_offered_and_an_old_daemon_is_refused() {
    let mut fixture = world().fixture;
    let hosts = hosts(&mut fixture);
    fixture.edit_own_host(&hosts.server, |host| host.attached_sessions_only = true);
    fixture.edit_own_host(&hosts.laptop, |host| {
        host.daemon_version = Some("0.40.9".to_owned());
    });
    let mut app = app_at(&mut fixture, &hosts, Screen::Home);
    command(&mut app, &fixture, "new");
    let plan = app
        .client
        .launch_plan(form(&app).choices())
        .expect("a plan");
    let labels: Vec<&str> = plan.hosts.iter().map(|host| host.label.as_str()).collect();
    assert_eq!(labels, ["laptop"]);
    press(&mut app, "Fix it<Enter>");
    assert!(
        matches!(refusal(&app), Some(LaunchRefused::DaemonTooOld { version, .. }) if version == "0.40.9")
    );
}
