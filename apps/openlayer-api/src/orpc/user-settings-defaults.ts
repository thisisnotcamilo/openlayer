/**
 * A member has no user_settings row until they first change a setting, so these values, not the
 * column defaults, govern a fresh member. Every reader shares them so the UI, the admin panel, and
 * the daemon agree about the same member.
 */
export const USER_SETTINGS_DEFAULTS = {
	theme: 'vercel-dark-vscode',
	experimental_subagents_enabled: false,
	claude_code_effect_runtime_enabled: false,
	haiku_research_subagents_enabled: false,
	default_model: 'opus',
	default_agent: 'claude' as const,
	prefer_batch_queue_delivery: true,
	sidebar_variant: 'flat' as 'flat' | 'grouped',
	show_task_phase_labels: false,
	projects_v2_enabled: false,
	experiment_flags: {},
	onboarding_dismissed_at: null,
	first_task_completed_at: null,
	first_structured_workflow_completed_at: null,
	first_inbound_comment_received_at: null,
	metrics_advanced_enabled: true,
}

/** The org flag is the opt-in; the member's metrics_advanced_enabled is an admin-controlled exclusion. */
export function resolveEffectiveMetricsCollection(
	orgCommitTrackingEnabled: boolean | null | undefined,
	memberMetricsAdvancedEnabled: boolean,
): boolean {
	return (orgCommitTrackingEnabled ?? false) && memberMetricsAdvancedEnabled
}
