use openlayer_client::view::SlashCommand;
use openlayer_client::{
    LaunchChoices, LaunchDraft, LaunchInto, LaunchPlan, LaunchRefused, SessionId, SessionTarget,
    TaskId,
};

use super::session::{Composer, open as open_session, remember_screen};
use super::{App, Flow, Notice, Overlay, Refused, Screen, TaskScreen};
use crate::keys::{ComposerAction, DirectoryAction, DraftsAction, LaunchAction, Layer};
use crate::message_box;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchField {
    Workflow,
    Host,
    Directory,
    Model,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchMode {
    Choosing,
    Prompt,
    Directory(String),
}

#[derive(Debug)]
pub struct LaunchScreen {
    choices: LaunchChoices,
    pub composer: Composer,
    pub mode: LaunchMode,
    pub field: LaunchField,
}

impl LaunchScreen {
    fn new(LaunchDraft { choices, prompt }: LaunchDraft) -> Self {
        let mut composer = Composer::default();
        if !prompt.is_empty() {
            composer.restore(&prompt);
        }
        let mut screen = Self {
            choices,
            composer,
            mode: LaunchMode::Prompt,
            field: LaunchField::Host,
        };
        screen.field = screen.fields()[0];
        screen
    }

    pub fn launches_into(&self) -> &LaunchInto {
        &self.choices.into
    }

    pub fn choices(&self) -> &LaunchChoices {
        &self.choices
    }

    /// A session on a task that exists runs in that task's workflow.
    pub fn fields(&self) -> &'static [LaunchField] {
        const ALL: &[LaunchField] = &[
            LaunchField::Workflow,
            LaunchField::Host,
            LaunchField::Directory,
            LaunchField::Model,
        ];
        match self.choices.into {
            LaunchInto::Task(_) => &ALL[1..],
            LaunchInto::NewTask | LaunchInto::Draft(_) => ALL,
        }
    }

    pub fn layer(&self) -> Layer {
        match self.mode {
            LaunchMode::Choosing => Layer::Launch,
            LaunchMode::Prompt => message_box::layer(self.composer.editor(), Layer::Composer),
            LaunchMode::Directory(_) => Layer::LaunchDirectory,
        }
    }

    fn is_untouched(&self) -> bool {
        self.composer.is_blank() && self.choices == LaunchChoices::new(self.choices.into.clone())
    }

    fn step(&mut self, plan: &LaunchPlan, forward: bool) {
        let turn = |at: usize, len: usize| {
            if len == 0 {
                0
            } else if forward {
                (at + 1) % len
            } else {
                (at + len - 1) % len
            }
        };
        match self.field {
            LaunchField::Workflow => {
                let all = openlayer_client::Workflow::ALL;
                let at = all.iter().position(|w| Some(*w) == plan.workflow);
                self.choices.workflow = Some(all[turn(at.unwrap_or(0), all.len())]);
            }
            LaunchField::Host => {
                let to = plan.host.map_or(0, |at| turn(at, plan.hosts.len()));
                if let Some(host) = plan.hosts.get(to) {
                    self.choices.host = Some(host.id.clone());
                    // A path belongs to one host.
                    self.choices.directory = None;
                }
            }
            LaunchField::Model => {
                if let Some(model) = plan.models.get(turn(plan.model, plan.models.len())) {
                    self.choices.model = Some(model.value.clone());
                }
            }
            LaunchField::Directory => {}
        }
    }
}

/// Opens the launch screen for `into` as it was left.
pub(super) fn open(app: &mut App, into: LaunchInto) {
    remember_screen(app);
    let screen = app.launches.remove(&into).unwrap_or_else(|| {
        let prompt = match &into {
            // The web saves a draft's prompt there.
            LaunchInto::Draft(task) => app
                .client
                .task_view(task)
                .task
                .and_then(|task| task.ticket_description.clone())
                .unwrap_or_default(),
            LaunchInto::NewTask | LaunchInto::Task(_) => String::new(),
        };
        LaunchScreen::new(LaunchDraft {
            choices: LaunchChoices::new(into),
            prompt,
        })
    });
    app.screen = Screen::Launch(screen);
}

pub(super) fn open_new_session(app: &mut App) {
    let task = match &app.screen {
        Screen::Task(screen) => screen.task.clone(),
        Screen::Session(screen) => screen.target.task.clone(),
        Screen::Launch(_) | Screen::Home => {
            app.notify(Notice::Refused(Refused::NoTaskOpen));
            return;
        }
    };
    open(app, LaunchInto::Task(task));
}

pub(super) fn remember(app: &mut App, mut screen: LaunchScreen) {
    if !screen.is_untouched() {
        screen.mode = LaunchMode::Prompt;
        app.launches.insert(screen.launches_into().clone(), screen);
    }
}

fn leave(app: &mut App) {
    let Screen::Launch(screen) = &app.screen else {
        return;
    };
    let to = match screen.launches_into() {
        LaunchInto::Task(task) => Screen::Task(TaskScreen::new(task.clone())),
        LaunchInto::NewTask | LaunchInto::Draft(_) => Screen::Home,
    };
    remember_screen(app);
    app.screen = to;
}

pub(super) fn choose(app: &mut App, action: LaunchAction, count: Option<u32>) -> Flow {
    let Screen::Launch(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        LaunchAction::Move(motion) => {
            let fields = screen.fields();
            let at = fields.iter().position(|field| *field == screen.field);
            let to = motion.apply(at.unwrap_or(0), fields.len(), count, fields.len());
            screen.field = fields[to];
        }
        LaunchAction::Next | LaunchAction::Previous | LaunchAction::Change => {
            let Some(plan) = app.client.launch_plan(&screen.choices) else {
                app.notify(Notice::Refused(Refused::Launch(LaunchRefused::NotLoaded)));
                return Flow::Continue;
            };
            if screen.field == LaunchField::Directory {
                if action == LaunchAction::Change {
                    screen.mode = LaunchMode::Directory(plan.directory);
                } else {
                    app.notify(Notice::Refused(Refused::DirectoryIsTyped));
                }
            } else {
                screen.step(&plan, action != LaunchAction::Previous);
            }
        }
        LaunchAction::Write => {
            screen.mode = LaunchMode::Prompt;
            screen.composer.editor_mut().start_insert();
        }
        LaunchAction::Launch => launch(app),
        LaunchAction::Back => leave(app),
        LaunchAction::Help => app.overlay = Some(Overlay::help(Layer::Launch)),
    }
    Flow::Continue
}

pub(super) fn directory(app: &mut App, action: DirectoryAction) -> Flow {
    let Screen::Launch(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    let LaunchMode::Directory(typed) = &mut screen.mode else {
        return Flow::Continue;
    };
    match action {
        DirectoryAction::Type(c) => typed.push(c),
        DirectoryAction::Backspace => {
            typed.pop();
        }
        DirectoryAction::Clear => typed.clear(),
        DirectoryAction::Keep => {
            // An empty one goes back to the default.
            let kept = typed.trim().to_owned();
            screen.choices.directory = (!kept.is_empty()).then_some(kept);
            screen.mode = LaunchMode::Choosing;
        }
    }
    Flow::Continue
}

pub(super) fn stop_editing(app: &mut App) {
    if let Screen::Launch(screen) = &mut app.screen {
        screen.mode = LaunchMode::Choosing;
    }
}

pub(super) fn type_directory(app: &mut App, text: &str) {
    if let Screen::Launch(LaunchScreen {
        mode: LaunchMode::Directory(typed),
        ..
    }) = &mut app.screen
    {
        typed.push_str(text);
    }
}

impl App {
    /// The slash command menu over the launch prompt.
    pub fn launch_commands(&self, screen: &LaunchScreen) -> Vec<SlashCommand> {
        if screen.mode != LaunchMode::Prompt {
            return Vec::new();
        }
        self.client
            .launch_plan(&screen.choices)
            .map(|plan| self.client.launch_commands(&plan, screen.composer.typed()))
            .unwrap_or_default()
    }
}

pub(super) fn composer(app: &mut App, action: ComposerAction) -> Flow {
    let commands = match &app.screen {
        Screen::Launch(screen) => app.launch_commands(screen),
        _ => return Flow::Continue,
    };
    let Screen::Launch(screen) = &mut app.screen else {
        return Flow::Continue;
    };
    match action {
        ComposerAction::Edit(action) => {
            screen.composer.reset_menu();
            return message_box::insert(app, action);
        }
        ComposerAction::ArchiveOnFork => app.notify(Notice::Refused(Refused::NotForking)),
        ComposerAction::NextCommand
        | ComposerAction::PreviousCommand
        | ComposerAction::PickCommand => screen.composer.menu(action, &commands),
    }
    Flow::Continue
}

/// A refused launch stays open, so nothing typed or chosen is lost.
pub(super) fn launch(app: &mut App) {
    let Screen::Launch(screen) = &app.screen else {
        return;
    };
    let draft = LaunchDraft {
        choices: screen.choices.clone(),
        prompt: screen.composer.text().to_owned(),
    };
    match app.client.launch(&draft) {
        Ok(created) => {
            app.screen = Screen::Home;
            open_session(app, created);
        }
        Err(refused) => app.notify(Notice::Refused(Refused::Launch(refused))),
    }
}

/// The session `session` was never created, so its screen gives way to the launch screen, with
/// what was typed in it since. Another launch begun meanwhile keeps its choices.
pub(super) fn launch_refused(app: &mut App, session: &SessionId, draft: LaunchDraft) {
    let shown = shows(app, session);
    let into = draft.choices.into.clone();
    let prompt = draft.prompt.clone();
    if shown {
        remember_screen(app);
        app.screen = Screen::Home;
    }
    let typed_since = app
        .drafts
        .remove(session)
        .map(|mut composer| composer.take())
        .unwrap_or_default();
    let form = match &mut app.screen {
        Screen::Launch(screen) if screen.launches_into() == &into => {
            screen.composer.restore(&prompt);
            screen
        }
        _ => app
            .launches
            .entry(into.clone())
            .and_modify(|screen| {
                screen.composer.restore(&prompt);
            })
            .or_insert_with(|| LaunchScreen::new(draft)),
    };
    if !typed_since.is_empty() {
        form.composer.append(&typed_since);
    }
    if shown {
        open(app, into);
    }
}

/// The draft runs as `launched` already, so the prompt goes to that session's composer.
pub(super) fn launched_elsewhere(
    app: &mut App,
    session: &SessionId,
    launched: SessionTarget,
    prompt: &str,
) {
    if shows(app, session) {
        open_session(app, launched.clone());
    }
    app.drafts.remove(session);
    let composer = match &mut app.screen {
        Screen::Session(screen) if screen.target == launched => &mut screen.composer,
        _ => app.drafts.entry(launched.session).or_default(),
    };
    composer.restore(prompt);
}

fn shows(app: &App, session: &SessionId) -> bool {
    matches!(&app.screen, Screen::Session(screen) if &screen.target.session == session)
}

pub(super) fn drafts(app: &mut App, action: DraftsAction, count: Option<u32>) -> Flow {
    let page = app.page();
    let rows: Vec<TaskId> = app
        .client
        .drafts()
        .unwrap_or_default()
        .into_iter()
        .map(|task| task.id)
        .collect();
    let Some(Overlay::Drafts { cursor }) = &mut app.overlay else {
        return Flow::Continue;
    };
    match action {
        DraftsAction::Move(motion) => *cursor = motion.apply(*cursor, rows.len(), count, page),
        DraftsAction::Open => {
            if let Some(task) = rows.get(*cursor).cloned() {
                app.overlay = None;
                open(app, LaunchInto::Draft(task));
            }
        }
    }
    Flow::Continue
}
