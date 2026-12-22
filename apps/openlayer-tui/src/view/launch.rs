use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;

use openlayer_client::view::PermissionsMode;
use openlayer_client::{LaunchInto, LaunchPlan};
use openlayer_tui_app::message_box;
use openlayer_tui_app::{App, LaunchField, LaunchMode, LaunchScreen};

use super::copy::{self, Tone};
use super::message_box::MessageBox;
use super::session::{MENU_ROWS, draw_menu};
use super::{cursor_style, draw_header, text, tone_style};

const LABEL_COLUMNS: usize = 11;

pub(super) fn draw(
    frame: &mut Frame<'_>,
    (header, area): (Rect, Rect),
    app: &App,
    screen: &LaunchScreen,
    environment: &str,
    top: &mut usize,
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
    let plan = plan.as_ref();
    let commands = screen.slash_commands(&app.client, plan);
    let composer = message_box::rows(screen.composer.editor(), area.width, frame.area().height);
    let fields = u16::try_from(screen.fields().len()).unwrap_or(u16::MAX);
    let [settings, _, notes, menu, prompt] = Layout::vertical([
        Constraint::Length(fields),
        Constraint::Length(1),
        Constraint::Fill(1),
        Constraint::Length(u16::try_from(commands.len().min(MENU_ROWS)).unwrap_or(0)),
        Constraint::Length(composer),
    ])
    .areas(area);
    let width = usize::from(area.width);
    let lines: Vec<Line> = screen
        .fields()
        .iter()
        .map(|field| row(screen, plan, *field, width))
        .collect();
    frame.render_widget(Paragraph::new(lines), settings);
    let lines: Vec<Line> = plan
        .map(|plan| notes_of(screen, plan))
        .unwrap_or_default()
        .iter()
        .flat_map(|(note, tone)| {
            let style = tone_style(*tone);
            text::wrap(note, width.saturating_sub(2).max(1))
                .into_iter()
                .map(move |line| Line::styled(format!("  {line}"), style))
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), notes);
    draw_menu(frame, menu, &commands, screen.composer.command());
    let message = MessageBox {
        editor: screen.composer.editor(),
        title: "Prompt",
        placeholder: "Describe the task",
        focused: screen.mode == LaunchMode::Prompt,
        covered: app.overlay.is_some(),
    };
    message.draw(frame, prompt, top);
}

fn row(
    screen: &LaunchScreen,
    plan: Option<&LaunchPlan>,
    field: LaunchField,
    width: usize,
) -> Line<'static> {
    let label = match field {
        LaunchField::Workflow => "Workflow",
        LaunchField::Host => "Host",
        LaunchField::Directory => "Directory",
        LaunchField::Model => "Model",
    };
    let room = width.saturating_sub(2 + LABEL_COLUMNS);
    let mut quiet = plan.is_none();
    let value = match (field, &screen.mode, plan) {
        // The end of the path is where it is typed.
        (LaunchField::Directory, LaunchMode::Directory(typed), _) => {
            format!("{}▏", text::truncate_start(typed, room.saturating_sub(1)))
        }
        (_, _, None) => "Loading…".to_owned(),
        (LaunchField::Workflow, _, Some(plan)) => {
            plan.workflow.map_or("", copy::workflow).to_owned()
        }
        (LaunchField::Host, _, Some(plan)) => plan.chosen_host().map_or_else(
            || {
                quiet = true;
                "No hosts. Start a daemon to launch.".to_owned()
            },
            copy::launch_host,
        ),
        (LaunchField::Directory, _, Some(plan)) if plan.directory.trim().is_empty() => {
            quiet = true;
            "Press Enter to type a directory on the host".to_owned()
        }
        (LaunchField::Directory, _, Some(plan)) => text::truncate_start(&plan.directory, room),
        (LaunchField::Model, _, Some(plan)) => {
            let model = plan.models.get(plan.model).map_or("", |model| &model.label);
            format!("{model} · {}", copy::coding_agent(&plan.agent))
        }
    };
    let selected = screen.field == field && screen.mode != LaunchMode::Prompt;
    let (marker, style) = cursor_style(selected);
    let style = if quiet {
        tone_style(Tone::Quiet)
    } else {
        style
    };
    Line::from(vec![
        marker,
        Span::styled(format!("{label:<LABEL_COLUMNS$}"), tone_style(Tone::Quiet)),
        Span::styled(text::truncate(&text::one_line(&value), room), style),
    ])
}

fn notes_of(screen: &LaunchScreen, plan: &LaunchPlan) -> Vec<(String, Tone)> {
    let into_task = matches!(screen.launches_into(), LaunchInto::Task(_));
    let mut notes = Vec::new();
    if let Some(workflow) = plan.workflow {
        notes.push((copy::workflow_note(workflow).to_owned(), Tone::Quiet));
    }
    notes.push(if plan.permissions_mode == PermissionsMode::Bypass {
        (
            "The agent runs every tool without asking you.".to_owned(),
            Tone::Warn,
        )
    } else {
        (
            "The agent asks before it runs a tool.".to_owned(),
            Tone::Quiet,
        )
    });
    if let Some(host) = plan.chosen_host() {
        notes.extend(copy::launch_host_note(host, into_task));
    }
    notes
}
