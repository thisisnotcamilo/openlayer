//! What a launch sends, and what the launch screen shows before it does: `resolve_launch` settles
//! both, so the screen cannot promise something else than what is sent.

use std::path::PathBuf;

use uuid::Uuid;

use crate::api::{LaunchRequest, LaunchSessionRequest, LaunchTaskRequest, Run};
use crate::client::Want;
use crate::commands::SlashCommand;
use crate::domain::{Host, HostId, HostState, PermissionsMode, Session, SessionId, Task, TaskId};
use crate::env::{EnvKind, Environment};
use crate::models::{HostModelCatalog, ModelOption, ModelRegistry};
use crate::store::Store;
use crate::sync::Route;
use crate::writes::{SessionTarget, WriteKind};

/// No launch procedure checks it, so the client does.
const DAEMON_VERSION_FLOOR: &str = "0.41.0";

/// The heartbeat capability of a host that only mirrors sessions started elsewhere.
const ATTACHED_SESSIONS_ONLY: &str = "attachedSessionsOnly";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workflow {
    Freeform,
    /// The web's "RPI" choice, stored as `outline_only`.
    Rpi {
        auto_advance: bool,
    },
    PrdTdd {
        auto_advance: bool,
    },
}

impl Workflow {
    /// The web's default first (`DEFAULT_RESOLVED_TASK_WORKFLOW`).
    pub const ALL: [Self; 5] = [
        Self::Rpi { auto_advance: true },
        Self::Rpi {
            auto_advance: false,
        },
        Self::PrdTdd { auto_advance: true },
        Self::PrdTdd {
            auto_advance: false,
        },
        Self::Freeform,
    ];

    fn auto_advances(self) -> bool {
        match self {
            Self::Freeform => false,
            Self::Rpi { auto_advance } | Self::PrdTdd { auto_advance } => auto_advance,
        }
    }

    /// The agent asks before it runs a tool, unless the workflow advances by itself
    /// (`getFirstSessionParams`). The web keeps a freeform session's mode in the browser, so here
    /// it is the one that asks.
    fn permissions_mode(self) -> PermissionsMode {
        if self.auto_advances() {
            PermissionsMode::Bypass
        } else {
            PermissionsMode::Default
        }
    }

    /// `None` for a workflow only the web can launch.
    fn of_draft(task: &Task) -> Option<Self> {
        let auto_advance = task.auto_advance.questions_to_research;
        match task.workflow_type.as_deref() {
            Some("outline_only") => Some(Self::Rpi { auto_advance }),
            Some("prd_tdd") => Some(Self::PrdTdd { auto_advance }),
            Some("freeform") | None => Some(Self::Freeform),
            Some(_) => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum LaunchInto {
    NewTask,
    /// A draft saved in the web launcher. The launch keeps its id.
    Draft(TaskId),
    /// A new session on a task that exists.
    Task(TaskId),
}

/// What the user chose. `None` takes the default, which follows the rows as they load.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchDraft {
    pub into: LaunchInto,
    pub prompt: String,
    pub workflow: Option<Workflow>,
    pub host: Option<HostId>,
    pub directory: Option<String>,
    pub model: Option<String>,
}

impl LaunchDraft {
    pub fn new(into: LaunchInto) -> Self {
        Self {
            into,
            prompt: String::new(),
            workflow: None,
            host: None,
            directory: None,
            model: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchHost {
    pub id: HostId,
    pub label: String,
    pub state: HostState,
    pub this_device: bool,
    too_old: Option<String>,
}

/// The defaults and the choices of a [`LaunchDraft`], resolved against the rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchPlan {
    /// `None` for a session on an existing task, which keeps the task's.
    pub workflow: Option<Workflow>,
    /// Online first, then by name.
    pub hosts: Vec<LaunchHost>,
    /// An index into `hosts`.
    pub host: Option<usize>,
    pub directory: String,
    pub agent: String,
    pub models: Vec<ModelOption>,
    /// An index into `models`.
    pub model: usize,
    pub permissions_mode: PermissionsMode,
    provider: &'static str,
    effort: Option<String>,
}

impl LaunchPlan {
    pub fn chosen_host(&self) -> Option<&LaunchHost> {
        self.hosts.get(self.host?)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchRefused {
    NotLoaded,
    EmptyPrompt,
    NoHost,
    /// The server refuses a new session on an offline host; a new task waits for it.
    HostOffline {
        host: String,
    },
    DaemonTooOld {
        host: String,
        version: String,
        floor: &'static str,
    },
    NoDirectory,
    RelativeDirectory,
    /// Its workspace belongs to a project, which only the web launches into.
    ProjectTask,
    /// It holds a ticket, a workspace, or a workflow that launching from here would erase.
    DraftNeedsWeb,
}

/// The user's stored defaults (`auth.user.settings.get`). The web keeps every other launch
/// default in the browser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StoredDefaults {
    pub(crate) agent: String,
    pub(crate) model: String,
}

impl Default for StoredDefaults {
    fn default() -> Self {
        Self {
            agent: "claude".to_owned(),
            model: "opus".to_owned(),
        }
    }
}

/// Where the TUI runs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Here {
    /// This machine's, one per way its daemon was started; none when no daemon ever ran here.
    pub hosts: Vec<HostId>,
    pub directory: String,
}

/// The web's `getFirstSessionParams`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FirstSession {
    pub(crate) title: String,
    pub(crate) message: String,
}

fn first_session(workflow: Workflow, title: &str, slug: &str, prompt: &str) -> FirstSession {
    match workflow {
        Workflow::Freeform => FirstSession {
            title: title.to_owned(),
            message: prompt.to_owned(),
        },
        Workflow::Rpi { .. } | Workflow::PrdTdd { .. } => FirstSession {
            title: format!("research-questions: Research questions for {slug}"),
            message: format!(
                "use the rpi:create-research-questions skill for .openlayer/tasks/{slug}"
            ),
        },
    }
}

/// `None` until the hosts, the stored defaults, and the task or draft have loaded.
pub(crate) fn resolve_launch(
    store: &Store,
    here: &Here,
    draft: &LaunchDraft,
    user: Option<&str>,
    now_ms: i64,
) -> Option<LaunchPlan> {
    let synced = store.sessions.own_hosts.as_ref()?;
    let defaults = store.home.launch_defaults.as_ref()?;
    if !synced.health.loaded {
        return None;
    }
    let task = match &draft.into {
        LaunchInto::NewTask => None,
        LaunchInto::Draft(task) | LaunchInto::Task(task) => Some(store.home.task(task)?),
    };
    let mine: Vec<&Session> = match &draft.into {
        LaunchInto::Task(task) => store.home.sessions_of(task),
        LaunchInto::NewTask | LaunchInto::Draft(_) => store.home.sessions_by_recency(),
    }
    .into_iter()
    .filter(|session| Some(session.created_by.as_str()) == user)
    .collect();

    let rows: Vec<&Host> = synced
        .table
        .rows()
        .iter()
        .filter(|host| !host.attached_sessions_only)
        .collect();
    let mut hosts: Vec<LaunchHost> = rows
        .iter()
        .map(|host| LaunchHost {
            id: host.host_id.clone(),
            label: store
                .home
                .host_aliases
                .get(&host.host_id)
                .cloned()
                .unwrap_or_else(|| host.label().to_owned()),
            state: host.state(now_ms),
            this_device: here.hosts.contains(&host.host_id),
            too_old: below_floor(host),
        })
        .collect();
    hosts.sort_by_cached_key(|host| (host_rank(host.state), host.label.to_lowercase()));
    let host = preferred_host(&hosts, draft, &mine);
    let host_id = host.map(|index| hosts[index].id.as_str());

    let workflow = match (&draft.into, task) {
        (LaunchInto::Task(_), _) => None,
        (LaunchInto::Draft(_), Some(task)) => draft.workflow.or_else(|| Workflow::of_draft(task)),
        _ => draft.workflow,
    };
    let workflow = match draft.into {
        LaunchInto::Task(_) => None,
        LaunchInto::NewTask | LaunchInto::Draft(_) => Some(workflow.unwrap_or(Workflow::ALL[0])),
    };
    let directory = draft
        .directory
        .clone()
        .unwrap_or_else(|| default_directory(here, task, &mine, host_id, user));

    let catalog = rows
        .iter()
        .find(|row| Some(row.host_id.as_str()) == host_id)
        .and_then(|row| row.supported_models.clone());
    let chosen = choose_model(defaults, draft.model.as_deref(), catalog);
    Some(LaunchPlan {
        permissions_mode: workflow.map_or(PermissionsMode::Default, Workflow::permissions_mode),
        workflow,
        hosts,
        host,
        directory,
        agent: defaults.agent.clone(),
        models: chosen.models,
        model: chosen.model,
        provider: chosen.provider,
        effort: chosen.effort,
    })
}

struct ChosenModel {
    models: Vec<ModelOption>,
    model: usize,
    provider: &'static str,
    effort: Option<String>,
}

fn choose_model(
    defaults: &StoredDefaults,
    chosen: Option<&str>,
    catalog: Option<HostModelCatalog>,
) -> ChosenModel {
    let claude = defaults.agent == "claude";
    // The web picks CodeLayer's provider in the browser; Codex is where it starts.
    let provider = if claude { "anthropic" } else { "codex" };
    let registry = ModelRegistry::new(catalog);
    let (for_agent, for_provider) = (Some(defaults.agent.as_str()), Some(provider));
    let mut models = registry.options_for(for_agent, for_provider);
    // The stored model is Claude Code's.
    let wanted = chosen.map(str::to_owned).or_else(|| {
        claude.then(|| registry.resolve_model_slug(for_agent, for_provider, Some(&defaults.model)))
    });
    let model = wanted.map_or(0, |wanted| {
        let listed = models.iter().position(|option| option.value == wanted);
        listed.unwrap_or_else(|| {
            let label = registry.label_of(for_agent, for_provider, Some(&wanted));
            models.push(ModelOption {
                value: wanted,
                label,
            });
            models.len() - 1
        })
    });
    let value = models.get(model).map(|option| option.value.as_str());
    let effort = registry
        .capabilities_of(for_agent, for_provider, value)
        .default_effort;
    ChosenModel {
        models,
        model,
        provider,
        effort,
    }
}

/// The hosts first; Home's shapes, which the defaults read too, are warm or follow.
pub(crate) fn wanted(into: &LaunchInto) -> Vec<Want> {
    let mut wants = vec![
        Want::Shape(Route::OwnHosts),
        Want::Shape(Route::AgentSlashCommands),
    ];
    if let LaunchInto::Task(task) = into {
        wants.push(Want::Shape(Route::TaskSessions(task.clone())));
    }
    wants
}

/// The launch prompt's commands: best first, and empty when no `/` word is typed.
pub(crate) fn slash_commands(store: &Store, plan: &LaunchPlan, typed: &str) -> Vec<SlashCommand> {
    let Some((query, at_start)) = crate::commands::typed_query(typed) else {
        return Vec::new();
    };
    let rows = store
        .sessions
        .slash_commands
        .as_ref()
        .map_or(&[][..], |reported| reported.table.rows());
    let available = crate::commands::available(
        rows,
        plan.chosen_host().map_or("", |host| host.id.as_str()),
        &plan.agent,
        plan.directory.trim(),
        crate::commands::launcher_fallback(),
        true,
    );
    crate::commands::matching(&available, query, at_start)
}

fn host_rank(state: HostState) -> u8 {
    match state {
        HostState::Online => 0,
        HostState::Updating => 1,
        HostState::Offline => 2,
    }
}

/// `pickPreferredHostId`: the choice, else the last one used, else this device, else the first
/// online. A session on a task prefers the last one used only while it is online
/// (DraftLauncher), because the server refuses it otherwise.
fn preferred_host(hosts: &[LaunchHost], draft: &LaunchDraft, mine: &[&Session]) -> Option<usize> {
    let find = |id: &str| hosts.iter().position(|host| host.id == id);
    let online = |index: &usize| hosts[*index].state != HostState::Offline;
    let needs_online = matches!(draft.into, LaunchInto::Task(_));
    let last_used = mine
        .iter()
        .find_map(|session| session.host_id.as_deref())
        .and_then(find);
    let this_device = hosts.iter().position(|host| host.this_device);
    draft
        .host
        .as_deref()
        .and_then(find)
        .or(last_used.filter(|index| !needs_online || online(index)))
        .or(this_device.filter(|index| !needs_online || online(index)))
        .or_else(|| {
            hosts
                .iter()
                .position(|host| host.state != HostState::Offline)
        })
        .or(last_used)
        .or(this_device)
}

/// A path belongs to one host: the draft's or the task's own, where the TUI runs when that is
/// the host, else the last one used there.
fn default_directory(
    here: &Here,
    task: Option<&Task>,
    mine: &[&Session],
    host: Option<&str>,
    user: Option<&str>,
) -> String {
    let last_used = || {
        mine.iter()
            .filter(|session| session.host_id.as_deref() == host)
            .find_map(|session| session.working_directory.clone())
    };
    let given = |directory: Option<String>| directory.filter(|path| !path.trim().is_empty());
    if let Some(task) = task {
        let own = given(
            (Some(task.resource_owner_user_id.as_str()) == user)
                .then(|| task.default_working_directory.clone())
                .flatten(),
        );
        // Such a task runs in the workspace made for it, which its sessions name.
        let found = if task.worktree_timing.as_deref() == Some("now") {
            given(last_used()).or(own)
        } else {
            own.or_else(|| given(last_used()))
        };
        if let Some(found) = found {
            return found;
        }
    }
    if host.is_some_and(|host| here.hosts.iter().any(|id| id == host)) {
        return here.directory.clone();
    }
    given(last_used()).unwrap_or_default()
}

/// The session a launch creates, and the write that creates it.
pub(crate) fn launch_write(
    store: &Store,
    here: &Here,
    draft: &LaunchDraft,
    user: Option<&str>,
    now_ms: i64,
) -> Result<(SessionTarget, WriteKind), LaunchRefused> {
    let plan = resolve_launch(store, here, draft, user, now_ms).ok_or(LaunchRefused::NotLoaded)?;
    let row = match &draft.into {
        LaunchInto::NewTask => None,
        LaunchInto::Draft(task) | LaunchInto::Task(task) => store.home.task(task),
    };
    if row.is_some_and(|task| task.workspace_id.is_some()) {
        return Err(LaunchRefused::ProjectTask);
    }
    if let (LaunchInto::Draft(_), Some(task)) = (&draft.into, row)
        && (task.ticket_provider.is_some()
            || task.worktree_timing.as_deref() == Some("now")
            || Workflow::of_draft(task).is_none())
    {
        return Err(LaunchRefused::DraftNeedsWeb);
    }
    let prompt = draft.prompt.trim();
    if prompt.is_empty() {
        return Err(LaunchRefused::EmptyPrompt);
    }
    let host = plan.chosen_host().ok_or(LaunchRefused::NoHost)?;
    if let Some(version) = &host.too_old {
        return Err(LaunchRefused::DaemonTooOld {
            host: host.label.clone(),
            version: version.clone(),
            floor: DAEMON_VERSION_FLOOR,
        });
    }
    let into_task = matches!(draft.into, LaunchInto::Task(_));
    if into_task && host.state == HostState::Offline {
        return Err(LaunchRefused::HostOffline {
            host: host.label.clone(),
        });
    }
    let directory = plan.directory.trim();
    if directory.is_empty() {
        return Err(LaunchRefused::NoDirectory);
    }
    if !directory.starts_with(['/', '~']) {
        return Err(LaunchRefused::RelativeDirectory);
    }
    let model = plan
        .models
        .get(plan.model)
        .ok_or(LaunchRefused::NotLoaded)?
        .value
        .clone();
    let effort = plan.effort.clone().filter(|effort| {
        !into_task || server_takes_effort(&plan.agent, plan.provider, &model, effort)
    });
    let run = Run {
        session: Uuid::now_v7(),
        event: Uuid::now_v7(),
        host: host.id.clone(),
        directory: directory.to_owned(),
        agent: plan.agent.clone(),
        provider: plan.provider,
        model,
        effort,
        permissions_mode: plan.permissions_mode,
    };
    let session = SessionId::from(run.session);
    let (task, request) = match &draft.into {
        LaunchInto::Task(task) => (
            task.clone(),
            LaunchRequest::Session(LaunchSessionRequest {
                task: task.clone(),
                prompt: prompt.to_owned(),
                run,
            }),
        ),
        LaunchInto::NewTask | LaunchInto::Draft(_) => {
            let task = match &draft.into {
                LaunchInto::Draft(task) => task.clone(),
                _ => TaskId::from(Uuid::now_v7()),
            };
            let request = new_task(
                &task,
                row,
                prompt,
                plan.workflow.unwrap_or(Workflow::ALL[0]),
                run,
                &slug_suffix(),
            );
            (task, LaunchRequest::Task(request))
        }
    };
    let target = SessionTarget { task, session };
    let draft = draft.clone();
    Ok((target, WriteKind::launch(request, draft)))
}

/// `sessions.launch` checks the effort against the server's own table, not the host's catalog, and
/// refuses one for a model it does not list, such as Haiku 5.5. Without one, the agent decides.
fn server_takes_effort(agent: &str, provider: &str, model: &str, effort: &str) -> bool {
    ModelRegistry::default()
        .capabilities_of(Some(agent), Some(provider), Some(model))
        .effort
        .is_some_and(|levels| levels.iter().any(|level| level == effort))
}

fn new_task(
    task: &TaskId,
    draft: Option<&Task>,
    prompt: &str,
    workflow: Workflow,
    run: Run,
    suffix: &str,
) -> LaunchTaskRequest {
    let saved = |text: Option<&String>| {
        text.map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
    };
    let name = saved(draft.map(|task| &task.name)).unwrap_or_else(|| task_title(prompt));
    let slug = saved(draft.and_then(|task| task.slug.as_ref()))
        .unwrap_or_else(|| launcher_slug(&name, suffix));
    LaunchTaskRequest {
        task: task.clone(),
        first: first_session(workflow, &name, &slug, prompt),
        name,
        slug,
        prompt: prompt.to_owned(),
        workflow,
        no_worktree: draft.is_some_and(|task| task.worktree_timing.as_deref() == Some("never")),
        run,
    }
}

const TASK_SLUG_MAX_LENGTH: usize = 100;
const SLUG_SUFFIX_LENGTH: usize = 6;
const SLUG_SUFFIX_ALPHABET: &[u8; 36] = b"abcdefghijklmnopqrstuvwxyz0123456789";

fn task_slug(title: &str) -> String {
    let lowered = title.to_lowercase();
    let mut slug = String::new();
    for c in lowered.trim_matches(is_js_space).chars() {
        let c = if is_js_space(c) { '-' } else { c };
        let kept = c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
        if kept && !(c == '-' && slug.ends_with('-')) {
            slug.push(c);
        }
    }
    let slug = slug.strip_prefix('-').unwrap_or(&slug);
    let slug = slug.strip_suffix('-').unwrap_or(slug);
    // ASCII only by now, so a byte cut is the web's UTF-16 cut.
    slug[..slug.len().min(TASK_SLUG_MAX_LENGTH)]
        .trim_end_matches('-')
        .to_owned()
}

/// JavaScript's `\s` and `trim` set, which differs from Rust's `char::is_whitespace` on U+0085
/// and U+FEFF.
fn is_js_space(c: char) -> bool {
    c != '\u{85}' && (c.is_whitespace() || c == '\u{feff}')
}

fn launcher_slug(title: &str, suffix: &str) -> String {
    let base = task_slug(title);
    let prefix = base[..base
        .len()
        .min(TASK_SLUG_MAX_LENGTH - SLUG_SUFFIX_LENGTH - 1)]
        .trim_end_matches('-');
    if prefix.is_empty() {
        // The web asks for a title with a letter or a digit in it; here the title is the prompt's.
        format!("task-{suffix}")
    } else {
        format!("{prefix}-{suffix}")
    }
}

/// The web's `generateLauncherSlugSuffix`. The bytes come from std's randomly keyed `SipHash`, so
/// the crate needs no random-number dependency; a `UUIDv7`'s tail holds a counter, not randomness.
fn slug_suffix() -> String {
    use std::hash::{BuildHasher, RandomState};
    let mut suffix = String::new();
    let mut draw = 0u64;
    while suffix.len() < SLUG_SUFFIX_LENGTH {
        draw += 1;
        for byte in RandomState::new().hash_one(draw).to_le_bytes() {
            // Rejects the biased tail, as the web does.
            if byte >= 252 || suffix.len() == SLUG_SUFFIX_LENGTH {
                continue;
            }
            suffix.push(SLUG_SUFFIX_ALPHABET[usize::from(byte) % 36] as char);
        }
    }
    suffix
}

/// shortcut: the first line of the prompt, where the web asks `ai.generateTitle`; upgrade when
/// that runs on Claude Code (TODO.md).
fn task_title(prompt: &str) -> String {
    const MAX_CHARS: usize = 80;
    let line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    line.chars()
        .take(MAX_CHARS)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

/// This machine's host ids for the server: the one the desktop app keeps per server
/// (`server_state_dir` in its `daemon.rs`), and the CLI's. On a devstack, the CLI's for the stack.
/// Read only, and an unreadable file counts as none: they only pick a default.
pub fn these_hosts(environment: &Environment) -> Vec<HostId> {
    std::env::home_dir().map_or_else(Vec::new, |home| read_hosts(&home, environment))
}

fn read_hosts(home: &std::path::Path, environment: &Environment) -> Vec<HostId> {
    let state = home.join(".openlayer").join("openlayer");
    let files: Vec<PathBuf> = match environment.kind() {
        EnvKind::Devstack(stack) => vec![state.join(format!("host_id_{}", stack.as_str()))],
        EnvKind::Server(server) => vec![
            state.join("servers").join(server.id()).join("host_id"),
            state.join("host_id"),
        ],
    };
    files
        .into_iter()
        .filter_map(|file| std::fs::read_to_string(file).ok())
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect()
}

/// The API contract's `isBelowDaemonVersionFloor`, with the version it found. No version means a
/// daemon from before the field existed, and an unparseable one is a build from source.
fn below_floor(host: &Host) -> Option<String> {
    if host.attached_sessions_only || host.desktop {
        return None;
    }
    let Some(version) = host.daemon_version.as_deref() else {
        return Some("unknown".to_owned());
    };
    let (found, floor) = (cli_version(version)?, cli_version(DAEMON_VERSION_FLOOR)?);
    (found < floor).then(|| version.to_owned())
}

/// Whether a `capabilities` array in its text form, `{a,b}`, names the mirror capability.
pub(crate) fn mirrors_only(capabilities: Option<&str>) -> bool {
    capabilities.is_some_and(|names| {
        names
            .trim_matches(['{', '}'])
            .split(',')
            .any(|name| name.trim_matches('"') == ATTACHED_SESSIONS_ONLY)
    })
}

/// `major.minor.patch` with an optional `v` and prerelease or build suffix, which the floor
/// ignores so `0.40.9-rc.1` is as old as `0.40.9`.
fn cli_version(version: &str) -> Option<(u64, u64, u64)> {
    let version = version.strip_prefix('v').unwrap_or(version);
    let core = version.split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|part| {
        (!part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
            .then(|| part.parse().ok())
            .flatten()
    });
    let found = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(found)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::Value;

    use super::*;

    /// Dumped from the web's own functions by
    /// `apps/openlayer-tui/scripts/launch-parity/dump-goldens.ts`;
    /// `check-parity.sh launch` beside it re-dumps them and runs this module.
    const GOLDENS: &str = include_str!("../../tests/parity/launch/goldens.json");

    #[derive(Deserialize)]
    struct Goldens {
        suffix: String,
        slugs: Vec<SlugGolden>,
        launches: Vec<LaunchGolden>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SlugGolden {
        title: String,
        task_slug: String,
        launcher_slug: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct LaunchGolden {
        prompt: String,
        title: String,
        workflow_type: String,
        auto_advance: bool,
        never: bool,
        input: Value,
    }

    fn goldens() -> Goldens {
        serde_json::from_str(GOLDENS).unwrap()
    }

    #[test]
    fn slugs_match_the_web() {
        // Given titles with unicode, punctuation, odd spaces, and lengths at the cut
        let goldens = goldens();
        for golden in &goldens.slugs {
            assert_eq!(
                task_slug(&golden.title),
                golden.task_slug,
                "{:?}",
                golden.title
            );
            // Then a title the web has no slug for, and blocks, gets one of its own
            let expected = if golden.launcher_slug.is_empty() {
                format!("task-{}", goldens.suffix)
            } else {
                golden.launcher_slug.clone()
            };
            assert_eq!(launcher_slug(&golden.title, &goldens.suffix), expected);
        }
    }

    #[test]
    fn a_new_task_sends_what_the_web_sends() {
        // Given prompts launched with every workflow, auto-advance on and off, and a draft that
        // wants no worktree
        let goldens = goldens();
        assert!(!goldens.launches.is_empty());
        for golden in &goldens.launches {
            let auto_advance = golden.auto_advance;
            let workflow = match golden.workflow_type.as_str() {
                "freeform" => Workflow::Freeform,
                "outline_only" => Workflow::Rpi { auto_advance },
                "prd_tdd" => Workflow::PrdTdd { auto_advance },
                other => panic!("unexpected workflow {other}"),
            };
            let id = |path: &str| -> Uuid {
                golden
                    .input
                    .pointer(path)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .parse()
                    .unwrap()
            };
            let run = Run {
                session: id("/firstSession/id"),
                event: id("/firstSession/eventId"),
                host: "host".to_owned(),
                directory: "/work".to_owned(),
                agent: "claude".to_owned(),
                provider: "anthropic",
                model: "opus".to_owned(),
                effort: Some("high".to_owned()),
                permissions_mode: workflow.permissions_mode(),
            };
            let task = TaskId::from(id("/draftId"));
            let mut request = new_task(&task, None, &golden.prompt, workflow, run, &goldens.suffix);
            assert_eq!(request.name, golden.title);
            request.no_worktree = golden.never;
            assert_eq!(
                crate::api::launch_task_json(&request),
                golden.input,
                "{:?} {workflow:?}",
                golden.prompt
            );
        }
    }

    #[test]
    fn an_effort_the_servers_table_does_not_list_is_not_sent() {
        assert!(server_takes_effort("claude", "anthropic", "opus", "high"));
        assert!(!server_takes_effort("claude", "anthropic", "opus", "none"));
        // Given a model whose host offers effort levels and the server's table does not
        assert!(!server_takes_effort("claude", "anthropic", "haiku", "high"));
    }

    #[test]
    fn slug_suffix_uses_the_web_alphabet() {
        for _ in 0..200 {
            let suffix = slug_suffix();
            assert_eq!(suffix.len(), SLUG_SUFFIX_LENGTH);
            assert!(
                suffix.bytes().all(|b| SLUG_SUFFIX_ALPHABET.contains(&b)),
                "{suffix}"
            );
        }
        // And they differ, so two launches of one title do not collide on the slug
        assert_ne!(slug_suffix(), slug_suffix());
    }

    #[test]
    fn title_is_the_first_nonblank_line_cut_to_80_characters() {
        assert_eq!(
            task_title("\n\n  Fix the login bug  \nmore detail"),
            "Fix the login bug"
        );
        // Given a long unicode line, then the cut counts characters, not bytes
        let long = "日".repeat(100);
        assert_eq!(task_title(&long).chars().count(), 80);
        assert_eq!(task_title("   \n "), "");
    }

    #[test]
    fn a_daemon_is_too_old_as_the_api_contract_decides() {
        let host = |version: Option<&str>| Host {
            host_id: "h".into(),
            key: "h/u".into(),
            host_name: None,
            online: true,
            daemon_version: version.map(str::to_owned),
            last_seen_ms: 0,
            installing_update: false,
            desktop: false,
            attached_sessions_only: false,
            supported_models: None,
        };
        for version in ["0.40.9", "v0.40.9", "0.40.9-rc.1", "0.9.99"] {
            assert_eq!(below_floor(&host(Some(version))).as_deref(), Some(version));
            // And a desktop daemon reports the app's release, and a mirror is no daemon
            let desktop = Host {
                desktop: true,
                ..host(Some(version))
            };
            let mirror = Host {
                attached_sessions_only: true,
                ..host(Some(version))
            };
            assert_eq!((below_floor(&desktop), below_floor(&mirror)), (None, None));
        }
        // Given a daemon from before the version field, then it is too old
        assert_eq!(below_floor(&host(None)).as_deref(), Some("unknown"));
        // Given the floor, newer versions compared numerically, and other schemes, then it is fine
        for version in [
            "0.41.0",
            "v0.41.0",
            "0.41.1-beta",
            "0.100.0",
            "1.0.0",
            "dev",
            "2026.1",
        ] {
            assert_eq!(below_floor(&host(Some(version))), None, "{version}");
        }
    }

    #[test]
    fn a_mirror_host_is_read_from_the_array_column() {
        assert!(mirrors_only(Some("{attachedSessionsOnly}")));
        assert!(mirrors_only(Some("{\"x\",\"attachedSessionsOnly\"}")));
        assert!(!mirrors_only(Some("{attachedSessionsOnlyNot}")));
        assert!(!mirrors_only(Some("{}")));
        assert!(!mirrors_only(None));
    }

    #[test]
    fn this_machine_is_the_desktop_apps_host_and_the_clis_and_no_file_is_made() {
        let home = tempfile::tempdir().unwrap();
        let state = home.path().join(".openlayer").join("openlayer");
        let stack = Environment::fixture();
        let server = crate::env::Server::parse("https://openlayer.acme.example").unwrap();
        let desktop = state.join("servers").join(server.id());
        let acme = Environment::at(EnvKind::Server(server), state.clone());
        // Given no files, then there is no host and nothing is created
        assert!(read_hosts(home.path(), &stack).is_empty());
        assert!(!state.exists());
        // Given the desktop app's id for this server and the CLI's, then both are this machine
        std::fs::create_dir_all(&desktop).unwrap();
        std::fs::write(desktop.join("host_id"), "desktop\n").unwrap();
        std::fs::write(state.join("host_id"), "cli").unwrap();
        assert_eq!(read_hosts(home.path(), &acme), ["desktop", "cli"]);
        // Given a devstack, then only its own file counts, and an empty one is none
        assert!(read_hosts(home.path(), &stack).is_empty());
        let EnvKind::Devstack(id) = stack.kind() else {
            panic!("the fixture environment is a devstack");
        };
        let file = state.join(format!("host_id_{}", id.as_str()));
        std::fs::write(&file, "  \n").unwrap();
        assert!(read_hosts(home.path(), &stack).is_empty());
        std::fs::write(&file, "stack").unwrap();
        assert_eq!(read_hosts(home.path(), &stack), ["stack"]);
    }
}
