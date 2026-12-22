mod artifact;
mod copy;
mod found;
mod home;
mod launch;
mod markdown;
mod message_box;
mod overlay;
mod session;
mod task;
mod text;

use std::time::{SystemTime, UNIX_EPOCH};

use crossterm::cursor::SetCursorStyle;
use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::view::{HealthLine, SessionStatus};
use openlayer_client::{AuthState, LaunchInto};
use openlayer_tui_app::artifact::{Shown, Viewer, takes_comments};
use openlayer_tui_app::editor::{Editor, Mode};
use openlayer_tui_app::keys::Layer;
use openlayer_tui_app::{
    App, ArtifactPane, Connection, LaunchField, LaunchScreen, Numbers, Overlay, PaneFocus, Screen,
    SessionScreen, TranscriptCursor, TranscriptFrame,
};

use self::copy::Tone;

pub use self::artifact::EmbedPlacement;

#[derive(Default)]
pub struct View {
    turns: session::TurnCache,
    message_top: usize,
    comment_top: usize,
    /// The cursor of the text box that has the keys; `None` without one.
    pub box_cursor: Option<SetCursorStyle>,
    /// `$NO_COLOR` is set. crossterm then drops colors, and with them the modifiers of their cell.
    pub no_color: bool,
    transcript: Option<TranscriptFrame>,
    help_scroll_max: usize,
    pub inside_tmux: bool,
    pub app_origin: Option<String>,
    pub hyperlinks: bool,
    pub placements: Vec<EmbedPlacement>,
    /// The wall clock for ages; snapshot tests fix it so ages read the same on every run.
    pub fixed_now_ms: Option<i64>,
}

impl View {
    /// Tells the app what only the frame just drawn knows: how far its keys can scroll.
    pub fn report_to(&mut self, app: &mut App) {
        app.transcript_frame = self.transcript.take();
        app.help_scroll_max = self.help_scroll_max;
    }

    pub fn draw(&mut self, frame: &mut Frame<'_>, app: &App) {
        let now_ms = self.fixed_now_ms.unwrap_or_else(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| {
                    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
                })
        });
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
        self.transcript = None;
        self.box_cursor = match app.layer() {
            Layer::Composer | Layer::CommentEditor => Some(SetCursorStyle::SteadyBar),
            Layer::BoxNormal | Layer::BoxVisual => Some(SetCursorStyle::SteadyBlock),
            _ => None,
        };
        let web = self.app_origin.as_deref().filter(|_| self.hyperlinks);
        let placements = &mut self.placements;
        let mut out = artifact::Out {
            placements,
            web,
            comment_top: &mut self.comment_top,
        };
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
                let approvals = screen
                    .cursor_in(&view)
                    .and_then(|session| app.client.pending_approvals_of(&session.id));
                let pane = (&screen.artifacts, &screen.task);
                if let Some(main) = with_pane(frame, body, app, pane, now_ms, &mut out) {
                    task::draw(frame, main, (screen, app.side()), &view, approvals, now_ms);
                }
            }
            Screen::Launch(screen) => {
                draw_launch(
                    frame,
                    (header, body),
                    app,
                    screen,
                    &environment,
                    &mut self.message_top,
                );
            }
            Screen::Session(screen) => {
                self.transcript = Self::draw_session(
                    frame,
                    (header, body),
                    app,
                    screen,
                    (&environment, now_ms),
                    (&mut self.turns, &mut self.message_top, &mut out),
                );
            }
        }
        draw_status(frame, status, app, self.inside_tmux);
        self.draw_overlay(frame, body, app, now_ms);
        if let Connection::Failed(error) = &app.connection {
            overlay::disconnected(frame, frame.area(), error, &environment);
        } else if !matches!(app.client.auth(), AuthState::SignedIn) {
            overlay::sign_in(frame, frame.area(), app.client.auth(), &environment);
        }
        if self.no_color {
            without_color(frame.buffer_mut());
        }
    }
}

impl View {
    fn draw_overlay(&mut self, frame: &mut Frame<'_>, body: Rect, app: &App, now_ms: i64) {
        match &app.overlay {
            Some(Overlay::Help { layer, scroll }) => {
                self.help_scroll_max = overlay::help(frame, body, *layer, *scroll);
            }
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
            Some(Overlay::Drafts { cursor }) => overlay::drafts(frame, body, app, *cursor, now_ms),
            Some(Overlay::CommandLine(_) | Overlay::Search(_)) | None => {}
        }
    }

    fn draw_session(
        frame: &mut Frame<'_>,
        (header, body): (Rect, Rect),
        app: &App,
        screen: &SessionScreen,
        (environment, now_ms): (&str, i64),
        (turns, message_top, out): (&mut session::TurnCache, &mut usize, &mut artifact::Out<'_>),
    ) -> Option<TranscriptFrame> {
        let view = app.client.session_view(&screen.target);
        let task = app.client.task_view(&screen.target.task);
        let session = view.session();
        let title = task.task.map_or("Task", |task| task.name.as_str());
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
            title,
            status.as_ref().map(|(label, tone)| (label.as_str(), *tone)),
            &view.health(),
            view.live_status(),
        );
        let pane = (&screen.artifacts, &screen.target.task);
        let main = with_pane(frame, body, app, pane, now_ms, out)?;
        let content = (
            &view,
            &written,
            (app.numbers, app.side(), app.overlay.is_some()),
        );
        session::draw(frame, main, screen, content, (turns, message_top), now_ms)
    }
}

fn draw_launch(
    frame: &mut Frame<'_>,
    (header, body): (Rect, Rect),
    app: &App,
    screen: &LaunchScreen,
    environment: &str,
    message_top: &mut usize,
) {
    let title = match screen.launches_into() {
        LaunchInto::NewTask => "New task".to_owned(),
        LaunchInto::Draft(_) => "Launch a draft".to_owned(),
        LaunchInto::Task(task) => app.client.task_view(task).task.map_or_else(
            || "New session".to_owned(),
            |task| format!("New session · {}", task.name),
        ),
    };
    let health = app.client.launch_health();
    draw_header(frame, header, environment, &title, None, &health, None);
    let plan = app.client.launch_plan(screen.choices());
    let commands = app.launch_commands(screen);
    let covered = app.overlay.is_some();
    launch::draw(
        frame,
        body,
        screen,
        plan.as_ref(),
        &commands,
        (covered, message_top),
    );
}

fn with_pane(
    frame: &mut Frame<'_>,
    body: Rect,
    app: &App,
    (pane, task): (&ArtifactPane, &openlayer_client::TaskId),
    now_ms: i64,
    out: &mut artifact::Out<'_>,
) -> Option<Rect> {
    let side = app.side();
    let (main, beside) = artifact::areas(body, pane, side, app.pane_geometry());
    if let Some(area) = beside {
        let focused = side == PaneFocus::Artifact;
        artifact::draw(frame, area, (app, pane, task), focused, now_ms, out);
    }
    main
}

fn side_title(
    title: &str,
    facts: Option<(&str, Tone)>,
    focused: bool,
    width: u16,
) -> Line<'static> {
    let facts = facts.map(|(facts, tone)| Span::styled(format!("· {facts}"), tone_style(tone)));
    let room = usize::from(width).saturating_sub(
        facts
            .as_ref()
            .map_or(0, |facts| text::width(&facts.content))
            + 2,
    );
    let style = if focused {
        let filled = Modifier::BOLD | Modifier::REVERSED;
        Style::new().fg(Color::Cyan).add_modifier(filled)
    } else {
        tone_style(Tone::Quiet)
    };
    let name = Span::styled(format!(" {} ", text::truncate(title, room)), style);
    Line::from_iter([Some(name), facts].into_iter().flatten())
}

fn without_color(buffer: &mut ratatui::buffer::Buffer) {
    for cell in &mut buffer.content {
        if cell.bg != Color::Reset {
            cell.modifier.insert(Modifier::REVERSED);
        }
        cell.fg = Color::Reset;
        cell.bg = Color::Reset;
    }
}

fn tone_style(tone: Tone) -> Style {
    match tone {
        Tone::Quiet => Style::new().fg(Color::DarkGray),
        Tone::Warn => Style::new().fg(Color::Yellow),
        Tone::Error => Style::new().fg(Color::Red).add_modifier(Modifier::BOLD),
    }
}

fn label_style(tone: Tone) -> Style {
    match tone {
        Tone::Quiet => Style::new(),
        tone => tone_style(tone),
    }
}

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
    let status = status.map(|(label, tone)| Span::styled(format!(" · {label}"), label_style(tone)));
    let status_width = status.as_ref().map_or(0, |span| text::width(&span.content));
    let mut room = usize::from(area.width)
        .saturating_sub(right_width + usize::from(right_width > 0) + status_width);
    let mut left = Vec::new();
    for span in [
        Span::styled("openlayer", Style::new().add_modifier(Modifier::BOLD)),
        Span::styled(format!(" · {environment} · "), tone_style(Tone::Quiet)),
        Span::raw(text::one_line(title)),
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

fn draw_status(frame: &mut Frame<'_>, area: Rect, app: &App, inside_tmux: bool) {
    let prompt = match &app.overlay {
        Some(Overlay::CommandLine(line)) => Some((':', line)),
        Some(Overlay::Search(query)) => Some(('/', query)),
        Some(
            Overlay::Help { .. }
            | Overlay::ConfirmQuit
            | Overlay::ConfirmInterrupt { .. }
            | Overlay::Drafts { .. }
            | Overlay::OwnerPicker { .. },
        )
        | None => None,
    };
    if let Some((key, typed)) = prompt {
        overlay::prompt(frame, area, key, typed);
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

const SEARCH_HINT: &str = "n next match · N previous match · Esc ends the search · ? keys";

fn list_hint(app: &App, side: &str) -> String {
    let search = match (&app.screen, app.side()) {
        (Screen::Task(screen), PaneFocus::Main) => screen.search.is_some(),
        (Screen::Task(screen), PaneFocus::Artifact) => screen.artifacts.search.is_some(),
        (Screen::Session(screen), _) => screen.artifacts.search.is_some(),
        (Screen::Home | Screen::Launch(_), _) => false,
    };
    if search {
        return SEARCH_HINT.to_owned();
    }
    let keys = [
        Some("Enter opens"),
        Some("/ search"),
        full_screen_hint(app),
        Some(side),
        Some("? keys"),
    ];
    fitted(keys, &["/ search"], app)
}

fn fitted<const N: usize>(keys: [Option<&str>; N], spare: &[&str], app: &App) -> String {
    let mut keys: Vec<&str> = keys.into_iter().flatten().collect();
    for spare in spare {
        if text::width(&keys.join(" · ")) > usize::from(app.size.0) {
            keys.retain(|key| key != spare);
        }
    }
    // On a narrower line still, the last key stays: it names the way out or the key help.
    while keys.len() > 1 && text::width(&keys.join(" · ")) > usize::from(app.size.0) {
        keys.remove(keys.len() - 2);
    }
    keys.join(" · ")
}

fn full_screen_hint(app: &App) -> Option<&'static str> {
    let hidden = match &app.screen {
        Screen::Session(screen) => &screen.artifacts,
        Screen::Task(screen) => &screen.artifacts,
        Screen::Home | Screen::Launch(_) => return None,
    };
    match (app.can_split(), app.pane_geometry().split) {
        _ if matches!(hidden.shown, Shown::Hidden) => None,
        (false, _) => None,
        (true, true) => Some("f full screen"),
        (true, false) => Some("f split"),
    }
}

fn hint(app: &App) -> String {
    let keys = match app.layer() {
        Layer::Composer if matches!(app.screen, Screen::Launch(_)) => {
            return box_hint(app, "Enter launches");
        }
        Layer::Composer if composer_forks(app) => {
            return box_hint(app, "Enter forks · ctrl-t archives this one");
        }
        Layer::Composer if composer_edits(app) => {
            return box_hint(app, "Enter saves");
        }
        Layer::Composer if composer_menu(app) => {
            "-- INSERT --  ctrl-n/ctrl-p choose · ctrl-y completes · Enter sends"
        }
        Layer::Composer => return box_hint(app, "Enter sends"),
        Layer::BoxNormal | Layer::BoxVisual => return box_hint(app, box_enter(app)),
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
        Layer::HomeList => "? keys · :q quits",
        Layer::SessionList => return list_hint(app, "Tab artifacts"),
        Layer::ArtifactList => return list_hint(app, "q closes · Tab sessions"),
        Layer::Document => return document_hint(app),
        Layer::Selecting => "-- SELECT --  j/k extend · c comment · Esc cancels",
        Layer::CommentEditor => return box_hint(app, "Enter posts"),
        Layer::Threads => "Enter goes to the block · r resolve · f filter · q back",
        Layer::Outline => "Enter goes to the heading · Esc back to the document · ? keys",
        Layer::Launch if launch_field(app) == Some(LaunchField::Directory) => {
            "Enter types the directory · i write the prompt · S launch · q back · ? keys"
        }
        Layer::Launch => "h/l change · i write the prompt · S launch · q back · ? keys",
        Layer::LaunchDirectory => "Enter keeps the directory · ctrl-u clears it · Esc cancels",
        Layer::Drafts => "Enter opens the draft · Esc closes",
        Layer::OwnerPicker => "Space selects · Enter shows their tasks · Esc cancels",
    };
    keys.to_owned()
}

fn box_enter(app: &App) -> &'static str {
    match app.side() {
        PaneFocus::Artifact => "Enter posts",
        PaneFocus::Main if matches!(app.screen, Screen::Launch(_)) => "Enter launches",
        PaneFocus::Main if composer_forks(app) => "Enter forks",
        PaneFocus::Main if composer_edits(app) => "Enter saves",
        PaneFocus::Main => "Enter sends",
    }
}

const VISUAL_KEYS: [&str; 4] = ["y copy", "d delete", "c change", "Esc ends"];

fn box_hint(app: &App, enter: &str) -> String {
    let newline = if app.reports_shift_enter {
        "shift+Enter new line"
    } else {
        "ctrl-j new line"
    };
    let (mode, keys) = match app.message_box().map(Editor::mode) {
        Some(Mode::Insert) | None => (
            "INSERT",
            [enter, newline, "ctrl-g editor", "Esc normal mode"],
        ),
        Some(Mode::Normal) => ("NORMAL", [enter, "i insert", "ctrl-g editor", "q leaves"]),
        Some(Mode::Visual) => ("VISUAL", VISUAL_KEYS),
        Some(Mode::VisualLine) => ("VISUAL LINE", VISUAL_KEYS),
    };
    let first = format!("-- {mode} --  {}", keys[0]);
    let help = (mode != "INSERT").then_some("? keys");
    let keys = [
        Some(first.as_str()),
        Some(keys[1]),
        Some(keys[2]),
        Some(keys[3]),
        help,
    ];
    fitted(keys, &["ctrl-g editor", "? keys"], app)
}

fn viewer(app: &App) -> Option<&Viewer> {
    match &app.screen {
        Screen::Session(screen) => screen.artifacts.viewer(),
        Screen::Task(screen) => screen.artifacts.viewer(),
        Screen::Home | Screen::Launch(_) => None,
    }
}

fn document_hint(app: &App) -> String {
    if viewer(app).is_some_and(|viewer| viewer.search.is_some()) {
        return SEARCH_HINT.to_owned();
    }
    let full = full_screen_hint(app);
    let comments = takes_comments(app);
    let keys = [
        comments.then_some("c comment"),
        comments.then_some("v select"),
        comments.then_some("o outline"),
        comments.then_some("t comments"),
        comments.then_some("/ search"),
        full,
        comments.then_some(if matches!(app.screen, Screen::Task(_)) {
            "S copies comments"
        } else {
            "S sends comments"
        }),
        Some("Tab sessions"),
        Some("q back"),
        Some("? keys"),
    ];
    let spare = [
        "v select",
        "q back",
        "Tab sessions",
        "/ search",
        "o outline",
    ];
    fitted(keys, &spare, app)
}

fn composer_menu(app: &App) -> bool {
    matches!(&app.screen, Screen::Session(screen)
        if !app.client.session_view(&screen.target).slash_commands(screen.composer.typed()).is_empty())
}

fn launch_field(app: &App) -> Option<LaunchField> {
    match &app.screen {
        Screen::Launch(screen) => Some(screen.field),
        Screen::Home | Screen::Task(_) | Screen::Session(_) => None,
    }
}

fn composer_forks(app: &App) -> bool {
    matches!(&app.screen, Screen::Session(screen) if screen.composer.forking().is_some())
}

fn composer_edits(app: &App) -> bool {
    matches!(&app.screen, Screen::Session(screen) if screen.composer.editing().is_some())
}

fn session_list_waits(app: &App) -> bool {
    let Screen::Task(screen) = &app.screen else {
        return false;
    };
    screen
        .cursor_in(&app.client.task_view(&screen.task))
        .is_some_and(|session| session.status == SessionStatus::NeedsApproval)
}

fn transcript_hint(app: &App) -> String {
    let Screen::Session(screen) = &app.screen else {
        return String::new();
    };
    if screen.search.is_some() {
        return SEARCH_HINT.to_owned();
    }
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
    let artifacts = !app.client.task_artifacts(&screen.target.task).is_empty();
    let keys = [
        Some(now),
        Some("/ search"),
        full_screen_hint(app),
        artifacts.then_some("Tab artifacts"),
        Some("q back"),
        Some("? keys"),
    ];
    fitted(keys, &["f full screen", "/ search"], app)
}

fn side_bar(selected: bool, focused: bool) -> Span<'static> {
    match (selected, focused) {
        (true, true) => Span::styled("▌", Style::new().fg(Color::Cyan)),
        (true, false) => Span::styled("▏", tone_style(Tone::Quiet)),
        (false, _) => Span::raw(" "),
    }
}

fn side_cursor_style(selected: bool, focused: bool) -> (Span<'static>, Style) {
    if selected && !focused {
        (Span::styled("▏ ", tone_style(Tone::Quiet)), Style::new())
    } else {
        cursor_style(selected)
    }
}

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
