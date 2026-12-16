//! Auto-advance as the web shows it: which switches a task offers, whose values apply, and the
//! switch a session's own phase hands off through.
//!
//! The handoffs run on the server (`check-auto-advance.ts`); this module only decides what to
//! show and which flag a toggle writes. Sources: `lib/workflow-auto-advance.ts`,
//! `lib/auto-advance-policy.ts`, `hooks/useTaskSettings.ts`, `hooks/useTaskWorkflowInfo.ts`, and
//! `hooks/session-detail/useSessionAutoAdvance.ts` in openlayer-ui.

use crate::domain::{AutoAdvanceFlags, SessionLabel, Task, TaskUserSettings};

/// One switch, named by the phase it hands off from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    QuestionsToResearch,
    ResearchToDesign,
    AfterPlan,
    WorktreeToImplementation,
    ImplementationToPr,
}

impl Step {
    pub fn is_on(self, flags: AutoAdvanceFlags) -> bool {
        match self {
            Self::QuestionsToResearch => flags.questions_to_research,
            Self::ResearchToDesign => flags.research_to_design,
            Self::AfterPlan => flags.after_plan,
            Self::WorktreeToImplementation => flags.worktree_to_implementation,
            Self::ImplementationToPr => flags.implementation_to_pr,
        }
    }

    /// The `tasks.update` field that sets this switch; the server writes the owner's task row
    /// or the caller's `task_user_settings` row.
    pub fn api_field(self) -> &'static str {
        match self {
            Self::QuestionsToResearch => "autoAdvanceQuestionsToResearch",
            Self::ResearchToDesign => "autoAdvanceResearchToDesign",
            Self::AfterPlan => "autoAdvanceAfterPlan",
            Self::WorktreeToImplementation => "autoAdvanceWorktreeToImplementation",
            Self::ImplementationToPr => "autoAdvanceImplementationToPr",
        }
    }

    /// The phase the switch launches, short enough for one line of five; the plan switch
    /// launches implementation directly unless the worktree is set up later.
    pub fn target_name(self, worktree_timing: Option<&str>) -> &'static str {
        match self {
            Self::QuestionsToResearch => "research",
            Self::ResearchToDesign => "design",
            Self::AfterPlan if skips_deferred_worktree(worktree_timing) => "impl",
            Self::AfterPlan => "worktree",
            Self::WorktreeToImplementation => "impl",
            Self::ImplementationToPr => "pr",
        }
    }
}

fn skips_deferred_worktree(worktree_timing: Option<&str>) -> bool {
    matches!(worktree_timing, Some("now" | "never"))
}

/// The switches the web's task sidebar lists, in its order. The two research switches always
/// show; the rest follow `getVisibleAutoAdvanceToggles`.
pub fn visible_steps(workflow_type: Option<&str>, worktree_timing: Option<&str>) -> Vec<Step> {
    let mut steps = vec![Step::QuestionsToResearch, Step::ResearchToDesign];
    // The web checks the legacy `rpi` value; RPI tasks launched today store `outline_only`
    // (ADR-51), so they do not show this switch on the web either.
    if workflow_type == Some("rpi") {
        steps.push(Step::AfterPlan);
    }
    let guided = !matches!(workflow_type, None | Some("oneshot"));
    if guided && worktree_timing.unwrap_or("later") == "later" {
        steps.push(Step::WorktreeToImplementation);
    }
    if workflow_type.is_some() {
        steps.push(Step::ImplementationToPr);
    }
    steps
}

/// The values that apply for `user_id`: the task's own for its owner, otherwise the user's
/// override row, falling back to the task's when the user has none.
pub fn effective_flags(
    task: &Task,
    user_id: &str,
    settings: &[TaskUserSettings],
) -> AutoAdvanceFlags {
    if task.resource_owner_user_id == user_id {
        return task.auto_advance;
    }
    settings
        .iter()
        .find(|row| row.task_id == task.id && row.user_id == user_id)
        .map_or(task.auto_advance, |row| row.auto_advance)
}

/// The switch a session's phase hands off through, and the step it launches, for the composer
/// bar; `None` for a session outside RPI or at a phase that hands off by hand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NextStep {
    pub step: Step,
    pub name: &'static str,
}

pub fn next_step(labels: &[SessionLabel], workflow_type: Option<&str>) -> Option<NextStep> {
    // The web takes the first label that is a handoff source, even when it has no switch.
    let source = labels.iter().find_map(|label| match label.name.as_str() {
        "rpi:research-questions" => Some(Some((Step::QuestionsToResearch, "research"))),
        "rpi:research" if workflow_type == Some("prd_tdd") => {
            Some(Some((Step::ResearchToDesign, "PRD")))
        }
        "rpi:research" => Some(Some((Step::ResearchToDesign, "design"))),
        "rpi:plan" => Some(Some((Step::AfterPlan, "worktree setup"))),
        "rpi:worktree-setup" => Some(Some((Step::WorktreeToImplementation, "implementation"))),
        "rpi:implementation" => Some(Some((Step::ImplementationToPr, "PR description"))),
        "rpi:design" | "rpi:design-prd" | "rpi:design-tdd" | "rpi:structure" => Some(None),
        _ => None,
    })?;
    source.map(|(step, name)| NextStep { step, name })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use serde::Deserialize;
    use serde_json::Value;

    use super::*;

    /// Dumped from the web's own functions by
    /// `apps/openlayer-tui/scripts/auto-advance-parity/dump-goldens.ts`;
    /// `check-auto-advance-parity.sh` beside it re-dumps them and runs this module.
    const GOLDENS: &str = include_str!("../tests/parity/auto-advance/goldens.json");

    const ALL_STEPS: [Step; 5] = [
        Step::QuestionsToResearch,
        Step::ResearchToDesign,
        Step::AfterPlan,
        Step::WorktreeToImplementation,
        Step::ImplementationToPr,
    ];

    /// The web's step names and the TUI's shorter ones for the same step.
    const WEB_NEXT_STEP_NAMES: [(&str, &str); 6] = [
        ("research session", "research"),
        ("design session", "design"),
        ("Product Requirements Document", "PRD"),
        ("worktree setup session", "worktree setup"),
        ("implementation session", "implementation"),
        ("PR description session", "PR description"),
    ];

    const WEB_PLAN_LABELS: [(&str, &str); 2] = [
        ("Plan → Worktree", "worktree"),
        ("Plan → Implementation", "impl"),
    ];

    #[derive(Deserialize)]
    struct Goldens {
        visible: Vec<VisibleGolden>,
        settings: Vec<SettingsGolden>,
        next: Vec<NextGolden>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct VisibleGolden {
        workflow_type: Option<String>,
        worktree_timing: Option<String>,
        steps: Vec<String>,
        plan_label: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SettingsGolden {
        task: Option<TaskGolden>,
        user_id: Option<String>,
        rows: Vec<RowGolden>,
        flags: HashMap<String, bool>,
    }

    #[derive(Deserialize)]
    struct TaskGolden {
        id: String,
        owner: String,
        flags: FlagsGolden,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RowGolden {
        task_id: String,
        user_id: String,
        #[serde(flatten)]
        flags: FlagsGolden,
    }

    #[derive(Deserialize)]
    struct FlagsGolden {
        auto_advance_questions_to_research: bool,
        auto_advance_research_to_design: bool,
        auto_advance_after_plan: bool,
        auto_advance_worktree_to_implementation: bool,
        auto_advance_implementation_to_pr: bool,
    }

    impl From<&FlagsGolden> for AutoAdvanceFlags {
        fn from(golden: &FlagsGolden) -> Self {
            Self {
                questions_to_research: golden.auto_advance_questions_to_research,
                research_to_design: golden.auto_advance_research_to_design,
                after_plan: golden.auto_advance_after_plan,
                worktree_to_implementation: golden.auto_advance_worktree_to_implementation,
                implementation_to_pr: golden.auto_advance_implementation_to_pr,
            }
        }
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct NextGolden {
        labels: Value,
        workflow_type: Option<String>,
        show: bool,
        step: Option<String>,
        next_step_name: Option<String>,
    }

    fn goldens() -> Goldens {
        serde_json::from_str(GOLDENS).expect("goldens.json parses")
    }

    /// Collects every mismatch, so one run shows all the answers that drifted.
    fn assert_all(mismatches: &[String]) {
        assert!(
            mismatches.is_empty(),
            "{} answers differ from the web:\n{}",
            mismatches.len(),
            mismatches.join("\n")
        );
    }

    #[test]
    fn visible_steps_and_the_plan_target_match_the_web() {
        let mut mismatches = Vec::new();
        for golden in goldens().visible {
            let (workflow, timing) = (
                golden.workflow_type.as_deref(),
                golden.worktree_timing.as_deref(),
            );
            let steps: Vec<_> = visible_steps(workflow, timing)
                .into_iter()
                .map(Step::api_field)
                .collect();
            if steps != golden.steps {
                mismatches.push(format!(
                    "{workflow:?}/{timing:?} steps: {steps:?} != {:?}",
                    golden.steps
                ));
            }
            let target = Step::AfterPlan.target_name(timing);
            let expected = WEB_PLAN_LABELS
                .iter()
                .find(|(web, _)| *web == golden.plan_label)
                .map(|(_, tui)| *tui);
            if Some(target) != expected {
                mismatches.push(format!(
                    "{timing:?} plan target: {target:?} for the web's {:?}",
                    golden.plan_label
                ));
            }
        }
        assert_all(&mismatches);
    }

    #[test]
    fn effective_flags_match_the_web_for_owners_viewers_and_override_rows() {
        let mut mismatches = Vec::new();
        for golden in goldens().settings {
            // Without an open task the TUI shows no switches (`auto_advance_line`), so the web's
            // all-off fallback for a missing task has no Rust counterpart.
            let Some(task_golden) = &golden.task else {
                continue;
            };
            let mut task = task("", (&task_golden.flags).into());
            task.id = task_golden.id.clone().into();
            task.resource_owner_user_id = task_golden.owner.clone();
            let rows: Vec<_> = golden
                .rows
                .iter()
                .map(|row| TaskUserSettings {
                    id: format!("{}-{}", row.task_id, row.user_id),
                    task_id: row.task_id.clone().into(),
                    user_id: row.user_id.clone(),
                    auto_advance: (&row.flags).into(),
                })
                .collect();
            // The TUI passes an empty user id when it has none.
            let user = golden.user_id.as_deref().unwrap_or_default();
            let flags = effective_flags(&task, user, &rows);
            for step in ALL_STEPS {
                let expected = golden.flags.get(step.api_field()).copied();
                if Some(step.is_on(flags)) != expected {
                    mismatches.push(format!(
                        "user {:?}, rows {:?}, {step:?}: {} != {expected:?}",
                        golden.user_id,
                        rows.iter().map(|row| &row.id).collect::<Vec<_>>(),
                        step.is_on(flags)
                    ));
                }
            }
        }
        assert_all(&mismatches);
    }

    #[test]
    fn the_next_step_matches_the_web_for_every_label_list_and_workflow() {
        let mut mismatches = Vec::new();
        for golden in goldens().next {
            let labels = SessionLabel::decode_list(golden.labels.clone());
            let workflow = golden.workflow_type.as_deref();
            let actual =
                next_step(&labels, workflow).map(|next| (next.step.api_field(), next.name));
            let expected = golden.show.then(|| {
                let web_name = golden.next_step_name.as_deref().unwrap_or_default();
                let name = WEB_NEXT_STEP_NAMES
                    .iter()
                    .find(|(web, _)| *web == web_name)
                    .map_or("<unmapped web name>", |(_, tui)| *tui);
                (golden.step.as_deref().unwrap_or_default(), name)
            });
            if actual != expected {
                mismatches.push(format!(
                    "{} {workflow:?}: {actual:?} != {expected:?}",
                    golden.labels
                ));
            }
        }
        assert_all(&mismatches);
    }

    fn label(name: &str) -> SessionLabel {
        SessionLabel {
            name: name.into(),
            title: String::new(),
        }
    }

    fn task(owner: &str, flags: AutoAdvanceFlags) -> Task {
        Task {
            id: "t1".into(),
            name: "Task".into(),
            slug: None,
            archived: false,
            is_draft: false,
            resource_owner_user_id: owner.into(),
            created_at_ms: 0,
            updated_at_ms: 0,
            default_working_directory: None,
            ticket_id: None,
            ticket_description: None,
            ticket_provider: None,
            workflow_type: Some("prd_tdd".into()),
            worktree_timing: Some("never".into()),
            auto_advance: flags,
        }
    }

    #[test]
    fn steps_follow_the_workflow_and_worktree_timing() {
        use Step::*;
        // Given the web's cases: no workflow, oneshot, legacy rpi deferred, prd_tdd never, outline_only later
        assert_eq!(
            visible_steps(None, None),
            [QuestionsToResearch, ResearchToDesign]
        );
        assert_eq!(
            visible_steps(Some("oneshot"), Some("later")),
            [QuestionsToResearch, ResearchToDesign, ImplementationToPr]
        );
        assert_eq!(
            visible_steps(Some("rpi"), None),
            [
                QuestionsToResearch,
                ResearchToDesign,
                AfterPlan,
                WorktreeToImplementation,
                ImplementationToPr
            ]
        );
        assert_eq!(
            visible_steps(Some("prd_tdd"), Some("never")),
            [QuestionsToResearch, ResearchToDesign, ImplementationToPr]
        );
        // Then outline_only, how RPI is stored today, has no plan switch, as on the web
        assert_eq!(
            visible_steps(Some("outline_only"), Some("later")),
            [
                QuestionsToResearch,
                ResearchToDesign,
                WorktreeToImplementation,
                ImplementationToPr
            ]
        );
    }

    #[test]
    fn the_owner_reads_the_task_and_others_read_their_override_or_the_task() {
        let task_flags = AutoAdvanceFlags {
            research_to_design: true,
            ..Default::default()
        };
        let override_flags = AutoAdvanceFlags {
            implementation_to_pr: true,
            ..Default::default()
        };
        let task = task("owner", task_flags);
        let settings = [TaskUserSettings {
            id: "s1".into(),
            task_id: "t1".into(),
            user_id: "viewer".into(),
            auto_advance: override_flags,
        }];
        assert_eq!(effective_flags(&task, "owner", &settings), task_flags);
        assert_eq!(effective_flags(&task, "viewer", &settings), override_flags);
        // Given a user with no override row, the task's values apply
        assert_eq!(effective_flags(&task, "stranger", &settings), task_flags);
    }

    #[test]
    fn a_session_hands_off_through_its_first_source_label() {
        let next = |labels: &[&str], workflow| {
            next_step(
                &labels.iter().map(|name| label(name)).collect::<Vec<_>>(),
                workflow,
            )
            .map(|next| (next.step, next.name))
        };
        assert_eq!(
            next(&["rpi:research"], Some("prd_tdd")),
            Some((Step::ResearchToDesign, "PRD"))
        );
        assert_eq!(
            next(&["rpi:research"], Some("outline_only")),
            Some((Step::ResearchToDesign, "design"))
        );
        // Given a design label first, the session hands off by hand even with a later plan label
        assert_eq!(next(&["rpi:design-prd", "rpi:plan"], None), None);
        // Given an unrelated label first, the next source label counts
        assert_eq!(
            next(&["other", "rpi:plan"], None),
            Some((Step::AfterPlan, "worktree setup"))
        );
        assert_eq!(next(&[], None), None);
    }
}
