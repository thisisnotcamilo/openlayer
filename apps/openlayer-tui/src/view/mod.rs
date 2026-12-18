//! Drawing. Reads `&App` only; never mutates it, never calls the network.
//!
//! A frame costs what the screen shows: the session pane wraps only the items in view, and
//! caches them per turn by its `Arc` pointer and the width, so an unchanged item is never
//! wrapped again (keypress to frame 16 ms on a 1,500-event session). That cache
//! is the only state here, which is why drawing goes through a [`View`].

mod artifact;
mod copy;
mod home;
mod markdown;
mod overlay;
mod session;
mod task;
mod text;

use std::time::{SystemTime, UNIX_EPOCH};

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::AuthState;
use openlayer_client::view::{HealthLine, SessionStatus};
use openlayer_tui_app::artifact::{Viewer, ViewerMode, takes_comments};
use openlayer_tui_app::keys::Layer;
use openlayer_tui_app::{
    App, ArtifactPane, Connection, Numbers, Overlay, PaneFocus, Screen, SessionScreen,
    TranscriptCursor,
};

use self::copy::Tone;

pub use self::artifact::EmbedPlacement;

/// The view's memory between frames: wrapped transcript turns.
#[derive(Default)]
pub struct View {
    turns: session::TurnCache,
    /// The TUI runs inside tmux, where a copy reaches the clipboard only with `set-clipboard`.
    pub inside_tmux: bool,
    /// Where the web app is, once the driver knows; with `hyperlinks`, a page drawn as a
    /// static preview links to its artifact there.
    pub app_origin: Option<String>,
    /// The terminal draws OSC 8 links.
    pub hyperlinks: bool,
    /// Where the last frame drew each embed's rows, for the loop's `Pixels::place`.
    pub placements: Vec<EmbedPlacement>,
    /// The wall clock for ages; snapshot tests fix it so ages read the same on every run.
    pub fixed_now_ms: Option<i64>,
}

impl View {
    pub fn draw(&mut self, frame: &mut Frame<'_>, app: &App) {
        let now_ms = self.fixed_now_ms.unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| {
                    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
                })
        });
        // The blank row under the header separates it from the first block, as a blank row
        // separates blocks in the transcript.
        let [header, _, body, status] = Layout::vertical([
            Constraint::Length(1),
            Constraint::Length(1),
            Constraint::Fill(1),
            Constraint::Length(1),
        ])
        .areas(frame.area());
        let environment = app.client.environment().label();
        if !matches!(app.screen, Screen::Session(_)) {
            self.turns.clear();
        }
        self.placements.clear();
        let web = self.app_origin.as_deref().filter(|_| self.hyperlinks);
        let placements = &mut self.placements;
        let mut out = artifact::Out { placements, web };
        match &app.screen {
            Screen::Home => {
                let view = app.client.home();
                draw_header(
                    frame,
                    header,
                    &environment,
                    &home::title(&app.home, app.client.members().unwrap_or_default()),
                    None,
                    &view.health,
                    None,
                );
                let members = app.client.members().unwrap_or_default();
                home::draw(frame, body, &app.home, &view, members, now_ms);
            }
            Screen::Task(screen) => {
                let view = app.client.task_view(&screen.task);
                let title = view.task.map_or("Task", |task| task.name.as_str());
                draw_header(frame, header, &environment, title, None, &view.health, None);
                let approvals = task::cursor_session(screen, &view)
                    .and_then(|session| app.client.pending_approvals_of(&session.id));
                let pane = (&screen.artifacts, screen.pane, &screen.task);
                if let Some(main) = with_pane(frame, body, app, pane, now_ms, &mut out) {
                    task::draw(frame, main, screen, &view, approvals, now_ms);
                }
            }
            Screen::Session(screen) => {
                Self::draw_session(
                    frame,
                    (header, body),
                    app,
                    screen,
                    (&environment, now_ms),
                    (&mut self.turns, &mut out),
                );
            }
        }
        draw_status(frame, status, app, self.inside_tmux);
        match &app.overlay {
            Some(Overlay::Help { layer, scroll }) => overlay::help(frame, body, *layer, *scroll),
            Some(Overlay::ConfirmQuit) => {
                let risk = app
                    .client
                    .quit_risk()
                    .map_or(0, |risk| risk.unknown_outcome);
                overlay::confirm_quit(frame, body, risk);
            }
            Some(Overlay::ConfirmInterrupt { subagents, .. }) => {
                overlay::confirm_interrupt(frame, body, subagents);
            }
            Some(Overlay::OwnerPicker { cursor, selected }) => {
                overlay::owner_picker(frame, body, app, *cursor, selected);
            }
            Some(Overlay::CommandLine(_)) | None => {}
        }
        if let Connection::Failed(error) = &app.connection {
            overlay::disconnected(frame, frame.area(), error, &environment);
        } else if !matches!(app.client.auth(), AuthState::SignedIn) {
            overlay::sign_in(frame, frame.area(), app.client.auth(), &environment);
        }
    }
}

impl View {
    fn draw_session(
        frame: &mut Frame<'_>,
        (header, body): (Rect, Rect),
        app: &App,
        screen: &SessionScreen,
        (environment, now_ms): (&str, i64),
        (turns, out): (&mut session::TurnCache, &mut artifact::Out<'_>),
    ) {
        let view = app.client.session_view(&screen.target);
        let task = app.client.task_view(&screen.target.task);
        let session = view.session();
        let title = format!(
            "{} › {}",
            task.task.map_or("Task", |task| task.name.as_str()),
            session
                .as_ref()
                .and_then(|s| s.display_title())
                .unwrap_or("Untitled session"),
        );
        let artifacts = app.client.task_artifacts(&screen.target.task);
        let written = session::Written {
            slug: task.task.and_then(|task| task.slug.as_deref()),
            artifacts: &artifacts,
        };
        let artifacts = artifacts.len();
        let status = session.as_ref().map(|session| {
            let (label, tone) = copy::session_label(session.status, view.host(now_ms));
            let facts = [
                Some(label),
                session.archived.then(|| "Archived".to_owned()),
                copy::permissions_mode(session.permissions_mode).map(str::to_owned),
                (artifacts > 0).then(|| copy::artifact_count(artifacts)),
            ];
            (
                facts.into_iter().flatten().collect::<Vec<_>>().join(" · "),
                tone,
            )
        });
        draw_header(
            frame,
            header,
            environment,
            &title,
            status.as_ref().map(|(label, tone)| (label.as_str(), *tone)),
            &view.health(),
            view.live_status(),
        );
        let pane = (&screen.artifacts, screen.pane, &screen.target.task);
        if let Some(main) = with_pane(frame, body, app, pane, now_ms, out) {
            let content = (&view, &written, app.numbers);
            session::draw(frame, main, screen, content, turns, now_ms);
        }
    }
}

/// Draws the artifact pane of a screen and returns where the screen's own side goes, if it
/// shows.
fn with_pane(
    frame: &mut Frame<'_>,
    body: Rect,
    app: &App,
    (pane, focus, task): (&ArtifactPane, PaneFocus, &openlayer_client::TaskId),
    now_ms: i64,
    out: &mut artifact::Out<'_>,
) -> Option<Rect> {
    let (main, beside) = artifact::areas(body, pane, focus, app.pane_geometry());
    if let Some(area) = beside {
        let focused = focus == PaneFocus::Artifact;
        artifact::draw(frame, area, (app, pane, task), focused, now_ms, out);
    }
    main
}

fn tone_style(tone: Tone) -> Style {
    match tone {
        Tone::Quiet => Style::new().fg(Color::DarkGray),
        Tone::Warn => Style::new().fg(Color::Yellow),
        Tone::Error => Style::new().fg(Color::Red).add_modifier(Modifier::BOLD),
    }
}

/// A status label: quiet reads as plain text, so only warnings and errors take color.
fn label_style(tone: Tone) -> Style {
    match tone {
        Tone::Quiet => Style::new(),
        tone => tone_style(tone),
    }
}

/// `openlayer · <env> · <where> · <status>` on the left, the worst health of the screen on the
/// right. The status keeps its room when the title is cut.
fn draw_header(
    frame: &mut Frame<'_>,
    area: Rect,
    environment: &str,
    title: &str,
    status: Option<(&str, Tone)>,
    health: &HealthLine,
    live: Option<&openlayer_client::view::LiveStatus>,
) {
    let health = copy::health_line(health, live);
    let right_width = health.as_ref().map_or(0, |(text, _)| {
        text::width(text).min(usize::from(area.width))
    });
    // The health text wins the row; the left side gives way with an ellipsis and one space.
    let status = status.map(|(label, tone)| Span::styled(format!(" · {label}"), label_style(tone)));
    let status_width = status.as_ref().map_or(0, |span| text::width(&span.content));
    let mut room = usize::from(area.width)
        .saturating_sub(right_width + usize::from(right_width > 0) + status_width);
    let mut left = Vec::new();
    for span in [
        Span::styled("openlayer", Style::new().add_modifier(Modifier::BOLD)),
        Span::styled(format!(" · {environment} · "), tone_style(Tone::Quiet)),
        Span::raw(title.to_owned()),
    ] {
        if room == 0 {
            break;
        }
        let fitted = text::truncate(&span.content, room);
        let cut = fitted != span.content;
        room = room.saturating_sub(text::width(&fitted));
        left.push(Span::styled(fitted, span.style));
        if cut {
            break;
        }
    }
    left.extend(status);
    let left = Line::from(left);
    frame.render_widget(Paragraph::new(left), area);
    if let Some((text, tone)) = health {
        let [_, right_area] = Layout::horizontal([
            Constraint::Fill(1),
            Constraint::Length(u16::try_from(right_width).unwrap_or(u16::MAX)),
        ])
        .areas(area);
        frame.render_widget(
            Paragraph::new(Span::styled(text, tone_style(tone))),
            right_area,
        );
    }
}

/// The command line or the search while one is typed, else the last notice, else the layer's
/// hint.
fn draw_status(frame: &mut Frame<'_>, area: Rect, app: &App, inside_tmux: bool) {
    if let Some(Overlay::CommandLine(line)) = &app.overlay {
        overlay::prompt(frame, area, ':', line);
        return;
    }
    if app.layer() == Layer::Search
        && let Some(ViewerMode::Searching(query)) = viewer(app).map(|viewer| &viewer.mode)
    {
        overlay::prompt(frame, area, '/', query);
        return;
    }
    let line = match app.notice() {
        Some(notice) => {
            let (mut text, tone) = copy::notice(notice);
            if inside_tmux && matches!(notice, openlayer_tui_app::Notice::Copied(_)) {
                text.push_str(copy::TMUX_CLIPBOARD_HINT);
            }
            Line::styled(text, tone_style(tone).remove_modifier(Modifier::BOLD))
        }
        None => Line::styled(hint(app), tone_style(Tone::Quiet)),
    };
    frame.render_widget(Paragraph::new(line), area);
}

fn hint(app: &App) -> String {
    let keys = match app.layer() {
        Layer::Composer if composer_edits(app) => {
            "-- INSERT --  Enter saves · ctrl-j new line · Esc cancels"
        }
        Layer::Composer if composer_menu(app) => {
            "-- INSERT --  ctrl-n/ctrl-p choose · ctrl-y completes · Enter sends"
        }
        Layer::Composer => "-- INSERT --  Enter sends · ctrl-j new line · Esc normal mode",
        Layer::Transcript => return transcript_hint(app),
        Layer::HomeFilter => "Enter keeps the filter · Esc clears it",
        Layer::Disconnected
        | Layer::SignIn
        | Layer::Help
        | Layer::ConfirmQuit
        | Layer::ConfirmInterrupt
        | Layer::CommandLine
        | Layer::Search => "",
        Layer::SessionList if session_list_waits(app) => {
            "y approve · n deny · Y approve all · ? keys · :q quits"
        }
        Layer::HomeList | Layer::SessionList => "? keys · :q quits",
        Layer::ArtifactList => "Enter opens · q closes · Tab conversation · ? keys",
        Layer::Document => return document_hint(app),
        Layer::Selecting => "-- SELECT --  j/k extend · c comment · Esc cancels",
        Layer::CommentEditor => "-- INSERT --  Enter posts · ctrl-j new line · Esc keeps the draft",
        Layer::Threads => "Enter goes to the block · r resolve · f filter · q back",
        Layer::Outline => "Enter goes to the heading · Esc back to the document · ? keys",
        Layer::OwnerPicker => "Space selects · Enter shows their tasks · Esc cancels",
    };
    keys.to_owned()
}

/// The artifact viewer of the screen on view.
fn viewer(app: &App) -> Option<&Viewer> {
    match &app.screen {
        Screen::Session(screen) => screen.artifacts.viewer(),
        Screen::Task(screen) => screen.artifacts.viewer(),
        Screen::Home => None,
    }
}

/// The viewer's keys, fewer of them where the line is narrower than all. `f` is named where the
/// screen can split, which is where it does something.
fn document_hint(app: &App) -> String {
    if viewer(app).is_some_and(|viewer| viewer.search.is_some()) {
        return "n next match · N previous match · Esc clears the search · ? keys".to_owned();
    }
    let full = match (app.can_split(), app.pane_geometry().split) {
        (false, _) => None,
        (true, true) => Some("f full screen"),
        (true, false) => Some("f split"),
    };
    let comments = takes_comments(app);
    let keys = [
        comments.then_some("c comment"),
        comments.then_some("v select"),
        comments.then_some("o outline"),
        comments.then_some("t comments"),
        comments.then_some("/ search"),
        (!comments).then_some("q back"),
        (!comments).then_some("Tab conversation"),
        full,
        comments.then_some(if matches!(app.screen, Screen::Task(_)) {
            "S copies comments"
        } else {
            "S sends comments"
        }),
        Some("? keys"),
    ];
    let mut keys: Vec<&str> = keys.into_iter().flatten().collect();
    for spare in ["v select", "/ search", "o outline"] {
        if text::width(&keys.join(" · ")) > usize::from(app.size.0) {
            keys.retain(|key| *key != spare);
        }
    }
    keys.join(" · ")
}

/// Whether the composer shows the slash command menu.
fn composer_menu(app: &App) -> bool {
    matches!(&app.screen, Screen::Session(screen)
        if !app.client.session_view(&screen.target).slash_commands(screen.composer.text()).is_empty())
}

/// Whether the composer holds a queued message being edited.
fn composer_edits(app: &App) -> bool {
    matches!(&app.screen, Screen::Session(screen) if screen.composer.editing().is_some())
}

/// Whether the session under the list cursor waits for approval, as its approval bar shows.
fn session_list_waits(app: &App) -> bool {
    let Screen::Task(screen) = &app.screen else {
        return false;
    };
    task::cursor_session(screen, &app.client.task_view(&screen.task))
        .is_some_and(|session| session.status == SessionStatus::NeedsApproval)
}

/// The transcript's keys that do something now: the queued message's under the cursor, else
/// the approval keys while one waits, else the interrupt key while the agent works; and the
/// artifacts key when the task has any.
fn transcript_hint(app: &App) -> String {
    let Screen::Session(screen) = &app.screen else {
        return String::new();
    };
    let view = app.client.session_view(&screen.target);
    let working = view.session().is_some_and(|session| {
        matches!(
            session.status,
            SessionStatus::Running | SessionStatus::WaitingForUsageLimit
        )
    });
    let now = if matches!(screen.cursor, TranscriptCursor::Queued(_)) {
        "S send now · dd remove · e edit"
    } else if !view.pending_approvals().is_empty() {
        "y approve · n deny · Y approve all · i write"
    } else if working {
        "i write · X interrupt"
    } else {
        "i write"
    };
    let artifacts = if app.client.task_artifacts(&screen.target.task).is_empty() {
        ""
    } else {
        " · a artifacts"
    };
    format!("{now}{artifacts} · q back · ? keys")
}

/// The cursor row's marker, so the row under the cursor reads without color too.
fn cursor_style(selected: bool) -> (Span<'static>, Style) {
    if selected {
        (
            Span::styled("▌ ", Style::new().fg(Color::Cyan)),
            Style::new().add_modifier(Modifier::BOLD),
        )
    } else {
        (Span::raw("  "), Style::new())
    }
}

/// The number in the margin of a row: that of the line starting there, or blank. The cursor
/// line's stands out from the rest.
fn number(numbers: Numbers, line: Option<usize>, cursor: usize, columns: u16) -> Span<'static> {
    match line {
        Some(line) => {
            let style = if line == cursor {
                Style::new().fg(Color::Reset)
            } else {
                tone_style(Tone::Quiet)
            };
            // A row may be bold or italic as a whole, its margin included.
            let style = style.remove_modifier(Modifier::all());
            Span::styled(numbers.label(line, cursor, columns), style)
        }
        None => Span::raw(" ".repeat(usize::from(columns))),
    }
}

#[cfg(test)]
mod tests;
