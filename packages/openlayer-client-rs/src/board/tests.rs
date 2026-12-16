use serde::Deserialize;

use super::*;
use crate::domain::{AutoAdvanceFlags, PermissionsMode};

/// Dumped from the web's own functions by
/// `apps/openlayer-tui/scripts/board-parity/dump-goldens.ts`;
/// `check-board-parity.sh` beside it re-dumps them and runs this module.
const GOLDENS: &str = include_str!("../../tests/parity/board/goldens.json");

#[derive(Deserialize)]
struct Goldens {
    tasks: Vec<TaskFixture>,
    sessions: Vec<SessionFixture>,
    boards: Vec<BoardGolden>,
    lists: Vec<ListGolden>,
    statuses: Vec<StatusGolden>,
    drafts: Vec<DraftsGolden>,
}

#[derive(Deserialize)]
struct TaskFixture {
    id: String,
    name: String,
    slug: Option<String>,
    created_at: i64,
    updated_at: i64,
    archived: bool,
    is_draft: bool,
    resource_owner_user_id: String,
    default_working_directory: Option<String>,
    ticket_id: Option<String>,
    ticket_description: Option<String>,
    ticket_provider: Option<String>,
}

#[derive(Deserialize)]
struct SessionFixture {
    id: String,
    task_id: Option<String>,
    created_by: String,
    resource_owner_user_id: String,
    labels: Option<Vec<SessionLabel>>,
    archived: bool,
    last_activity_at: Option<i64>,
    status: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScopeFixture {
    mode: String,
    selected_user_ids: Vec<String>,
    current_user_id: Option<String>,
}

#[derive(Deserialize)]
struct BoardGolden {
    case: String,
    scope: ScopeFixture,
    columns: Vec<ColumnGolden>,
}

#[derive(Deserialize)]
struct ColumnGolden {
    id: String,
    title: String,
    cards: Vec<CardGolden>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CardGolden {
    id: String,
    title: String,
    age_timestamp_ms: i64,
    owners: Vec<String>,
    workflow_label: SessionLabel,
    status: Option<String>,
}

#[derive(Deserialize)]
struct ListGolden {
    case: String,
    scope: ScopeFixture,
    rows: Vec<ListRowGolden>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListRowGolden {
    id: String,
    latest_session_activity: Option<i64>,
    session_count: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusInput {
    status: String,
    last_activity_at: Option<i64>,
}

#[derive(Deserialize)]
struct StatusGolden {
    input: Vec<StatusInput>,
    expected: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DraftsGolden {
    user_id: String,
    expected: Vec<String>,
}

fn goldens() -> Goldens {
    serde_json::from_str(GOLDENS).unwrap()
}

fn status(name: &str) -> SessionStatus {
    match name {
        "ready_for_launch" => SessionStatus::ReadyForLaunch,
        "waiting_for_workspace" => SessionStatus::WaitingForWorkspace,
        "draft" => SessionStatus::Draft,
        "launching" => SessionStatus::Launching,
        "running" => SessionStatus::Running,
        "failed" => SessionStatus::Failed,
        "ready_for_input" => SessionStatus::ReadyForInput,
        "needs_approval" => SessionStatus::NeedsApproval,
        "waiting_for_usage_limit" => SessionStatus::WaitingForUsageLimit,
        "interrupt_requested" => SessionStatus::InterruptRequested,
        "interrupted" => SessionStatus::Interrupted,
        "resuming" => SessionStatus::Resuming,
        "lost" => SessionStatus::Lost,
        other => panic!("unexpected status {other}"),
    }
}

fn task_status_name(status: TaskStatus) -> &'static str {
    match status {
        TaskStatus::NeedsApproval => "needs_approval",
        TaskStatus::Failed => "failed",
        TaskStatus::Lost => "lost",
        TaskStatus::Running => "running",
        TaskStatus::Queued | TaskStatus::Starting => "pending",
        TaskStatus::InterruptRequested => "interrupt_requested",
    }
}

fn session(id: &str, status_name: &str, last_activity_at_ms: Option<i64>) -> Session {
    Session {
        id: id.into(),
        task_id: None,
        coding_agent: "claude".into(),
        host_id: None,
        title: None,
        summary: None,
        prompt: None,
        status: status(status_name),
        permissions_mode: PermissionsMode::default(),
        error_message: None,
        error_reason: None,
        created_at_ms: 0,
        last_activity_at_ms,
        working_directory: None,
        labels: Vec::new(),
        archived: false,
        created_by: String::new(),
        resource_owner_user_id: String::new(),
        model: None,
        resolved_model: None,
        provider: None,
        effort: None,
        fast_mode: false,
        context_window_tokens: None,
        context_window_limit: None,
        multiplayer_prompting: crate::domain::MultiplayerPrompting::default(),
    }
}

fn rows(goldens: &Goldens) -> (Vec<Task>, Vec<Session>) {
    let tasks = goldens
        .tasks
        .iter()
        .map(|task| Task {
            id: task.id.clone().into(),
            name: task.name.clone(),
            slug: task.slug.clone(),
            archived: task.archived,
            is_draft: task.is_draft,
            resource_owner_user_id: task.resource_owner_user_id.clone(),
            created_at_ms: task.created_at,
            updated_at_ms: task.updated_at,
            default_working_directory: task.default_working_directory.clone(),
            ticket_id: task.ticket_id.clone(),
            ticket_description: task.ticket_description.clone(),
            ticket_provider: task.ticket_provider.clone(),
            workflow_type: None,
            worktree_timing: None,
            auto_advance: AutoAdvanceFlags::default(),
        })
        .collect();
    let sessions = goldens
        .sessions
        .iter()
        .map(|fixture| Session {
            task_id: fixture.task_id.clone().map(Into::into),
            labels: fixture.labels.clone().unwrap_or_default(),
            archived: fixture.archived,
            created_by: fixture.created_by.clone(),
            resource_owner_user_id: fixture.resource_owner_user_id.clone(),
            ..session(&fixture.id, &fixture.status, fixture.last_activity_at)
        })
        .collect();
    (tasks, sessions)
}

fn scope(fixture: &ScopeFixture) -> TaskScope {
    TaskScope {
        mode: match fixture.mode.as_str() {
            "mine" => ScopeMode::Mine,
            "everything" => ScopeMode::Everything,
            other => panic!("unexpected mode {other}"),
        },
        selected_user_ids: fixture.selected_user_ids.clone(),
        current_user_id: fixture.current_user_id.clone(),
    }
}

#[test]
fn the_label_ranking_starts_at_todo_and_every_column_label_ranks() {
    // Given the ranking and column map generated from the web's RPI_LABELS and LABEL_TO_COLUMN
    let labels = rpi_labels();
    // Then todo ranks lowest and each label the board places has a rank
    assert_eq!(labels[0].name, "rpi:todo");
    for name in RPI.label_to_column.keys() {
        assert!(labels.iter().any(|label| &label.name == name), "{name}");
    }
}

#[test]
fn boards_match_the_web_for_every_scope() {
    // Given fixture tasks covering every RPI label, multi-session tasks, unknown labels, ties
    // within one minute, drafts, archived tasks, and several owners
    let goldens = goldens();
    let (tasks, sessions) = rows(&goldens);
    for golden in &goldens.boards {
        // When the board is built for each owner scope
        let board = columns(&tasks, &sessions, &scope(&golden.scope));
        // Then the columns, card order, and every card's fields match the web's
        let ids: Vec<_> = board.iter().map(|column| column.id).collect();
        let expected_ids: Vec<_> = golden.columns.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, expected_ids, "{}", golden.case);
        for (column, expected) in board.iter().zip(&golden.columns) {
            assert_eq!(column.title, expected.title, "{}", golden.case);
            let actual: Vec<_> = column
                .cards
                .iter()
                .map(|card| {
                    (
                        card.task_id.as_str(),
                        card.title.as_str(),
                        card.age_ms,
                        card.owner_ids.clone(),
                        card.label.clone(),
                        card.status.map(task_status_name),
                    )
                })
                .collect();
            let expected: Vec<_> = expected
                .cards
                .iter()
                .map(|card| {
                    (
                        card.id.as_str(),
                        card.title.as_str(),
                        card.age_timestamp_ms,
                        card.owners.clone(),
                        card.workflow_label.clone(),
                        card.status.as_deref(),
                    )
                })
                .collect();
            assert_eq!(actual, expected, "{} / {}", golden.case, column.id);
        }
    }
}

#[test]
fn lists_match_the_web_for_every_scope() {
    // Given the same fixtures
    let goldens = goldens();
    let (tasks, sessions) = rows(&goldens);
    for golden in &goldens.lists {
        // When the list is built for each owner scope
        let list = task_list(&tasks, &sessions, &scope(&golden.scope));
        // Then the rows, their order, latest activity, and session counts match the web's
        let actual: Vec<_> = list
            .iter()
            .map(|row| {
                (
                    row.task.id.as_str(),
                    row.latest_session_activity_ms,
                    row.session_count,
                )
            })
            .collect();
        let expected: Vec<_> = golden
            .rows
            .iter()
            .map(|row| {
                (
                    row.id.as_str(),
                    row.latest_session_activity,
                    row.session_count,
                )
            })
            .collect();
        assert_eq!(actual, expected, "{}", golden.case);
    }
}

#[test]
fn task_statuses_match_the_web() {
    // Given every session status alone, beside a newer one, and ties and gaps in activity
    for golden in &goldens().statuses {
        let sessions: Vec<_> = golden
            .input
            .iter()
            .enumerate()
            .map(|(index, input)| {
                session(&index.to_string(), &input.status, input.last_activity_at)
            })
            .collect();
        // Then the rolled-up status matches the web's
        assert_eq!(
            aggregate_task_status(&sessions).map(task_status_name),
            golden.expected.as_deref(),
            "{:?}",
            golden
                .input
                .iter()
                .map(|input| &input.status)
                .collect::<Vec<_>>()
        );
    }
}

#[test]
fn drafts_match_the_web_query() {
    // Given drafts of two users, one archived and two edited at the same time
    let goldens = goldens();
    let (tasks, _) = rows(&goldens);
    for golden in &goldens.drafts {
        // Then each user's drafts and their order match the web's live query
        let ids: Vec<_> = drafts(&tasks, &golden.user_id)
            .into_iter()
            .map(|task| task.id)
            .collect();
        assert_eq!(ids, golden.expected, "{}", golden.user_id);
    }
}

#[test]
fn a_minute_starts_at_its_first_millisecond_even_before_the_epoch() {
    // Given the web's Math.floor over milliseconds per minute
    // Then the last millisecond of a minute and the -1 of an unplaced card floor as it does
    assert_eq!(
        [
            activity_minute(59_999),
            activity_minute(60_000),
            activity_minute(-1)
        ],
        [0, 1, -1]
    );
}

#[test]
fn assign_column_places_a_task_by_its_latest_labelled_session() {
    // Given an older implementation session and a newer research one
    let mut older = session("a", "ready_for_input", Some(1));
    older.labels = vec![SessionLabel {
        name: "rpi:implementation".into(),
        title: "implementation".into(),
    }];
    let mut newer = session("b", "ready_for_input", Some(2));
    newer.labels = vec![SessionLabel {
        name: "rpi:research".into(),
        title: "research".into(),
    }];
    // Then the newer session places it in research and design, and no sessions mean todo
    assert_eq!(assign_column(&[&older, &newer]), "research-design");
    assert_eq!(assign_column(&[]), "todo");
}
