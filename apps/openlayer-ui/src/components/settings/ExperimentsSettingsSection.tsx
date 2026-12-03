import type { ExperimentFlagName } from '@openlayer/db/tables/user-settings'
import { Label } from '@openlayer/ui/components/label'
import { Switch } from '@openlayer/ui/components/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@openlayer/ui/components/tooltip'
import type { ReactNode } from 'react'

import { useSettingsStore } from '@/hooks/stores/settingsStore'
import { useUpdateUserSettingsMutation } from '@/hooks/useUpdateUserSettingsMutation'

function SettingRow({
	htmlFor,
	label,
	description,
	children,
}: {
	htmlFor?: string
	label: string
	description: ReactNode
	children?: ReactNode
}) {
	return (
		<div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
			<div className="min-w-0 space-y-1">
				<Label htmlFor={htmlFor} className="text-sm font-medium">
					{label}
				</Label>
				<p className="text-sm text-muted-foreground">{description}</p>
			</div>
			{children && <div className="flex items-center sm:shrink-0">{children}</div>}
		</div>
	)
}

function SectionHeading({ children }: { children: ReactNode }) {
	return (
		<h2 className="border-b pb-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
			{children}
		</h2>
	)
}

export function ExperimentsSettingsSection() {
	const experimentalSubagentsEnabled = useSettingsStore((s) => s.experimentalSubagentsEnabled)
	const setExperimentalSubagentsEnabled = useSettingsStore((s) => s.setExperimentalSubagentsEnabled)
	const haikuResearchSubagentsEnabled = useSettingsStore((s) => s.haikuResearchSubagentsEnabled)
	const setHaikuResearchSubagentsEnabled = useSettingsStore((s) => s.setHaikuResearchSubagentsEnabled)
	const diffViewerEnabled = useSettingsStore((s) => s.diffViewerEnabled)
	const scratchPadEnabled = useSettingsStore((s) => s.scratchPadEnabled)
	const githubPrPanelEnabled = useSettingsStore((s) => s.githubPrPanelEnabled)
	const useFoldCodingAgent = useSettingsStore((s) => s.useFoldCodingAgent)
	const agentCommandDiscoveryEnabled = useSettingsStore((s) => s.agentCommandDiscoveryEnabled)
	const claudeInAppSignInEnabled = useSettingsStore((s) => s.claudeInAppSignInEnabled)
	const codexInAppSignInEnabled = useSettingsStore((s) => s.codexInAppSignInEnabled)
	const hostStatsEnabled = useSettingsStore((s) => s.hostStatsEnabled)
	const projectsV2Enabled = useSettingsStore((s) => s.projectsV2Enabled)
	const setProjectsV2Enabled = useSettingsStore((s) => s.setProjectsV2Enabled)
	const orgSettings = useSettingsStore((s) => s.orgSettings)

	const { updateUserSettings, isPending: isUpdatingUserSettings } = useUpdateUserSettingsMutation()

	const handleSubagentsToggle = (checked: boolean) => {
		setExperimentalSubagentsEnabled(checked)
		updateUserSettings({ experimentalSubagentsEnabled: checked })
	}

	const handleHaikuResearchSubagentsToggle = (checked: boolean) => {
		setHaikuResearchSubagentsEnabled(checked)
		updateUserSettings({ haikuResearchSubagentsEnabled: checked })
	}

	// Projects V2 only turns on. The server ignores `false`, and the switch locks once checked.
	const handleProjectsV2Toggle = (checked: boolean) => {
		if (!checked) return
		setProjectsV2Enabled(true)
		updateUserSettings({ projectsV2Enabled: true })
	}

	const handleExperimentToggle = (flag: ExperimentFlagName) => (checked: boolean) => {
		useSettingsStore.setState({ [flag]: checked })
		updateUserSettings({ experiments: { [flag]: checked } })
	}

	return (
		<div className="max-w-3xl space-y-6">
			<SectionHeading>GA</SectionHeading>
			<SettingRow
				htmlFor="experimental-subagents-enabled"
				label="openlayer library researcher"
				description="openlayer-managed context-efficient dependency & library search tool that delegates to a cloud-based agentic workflow."
			>
				<TooltipProvider>
					<Tooltip>
						<TooltipTrigger asChild>
							<div>
								<Switch
									id="experimental-subagents-enabled"
									checked={experimentalSubagentsEnabled}
									onCheckedChange={handleSubagentsToggle}
									disabled={!orgSettings.experimentalSubagentsEnabled || isUpdatingUserSettings}
								/>
							</div>
						</TooltipTrigger>
						{!orgSettings.experimentalSubagentsEnabled && (
							<TooltipContent>Your organization has disabled this feature</TooltipContent>
						)}
					</Tooltip>
				</TooltipProvider>
			</SettingRow>

			<SettingRow
				htmlFor="haiku-research-subagents-enabled"
				label="Faster research subagents"
				description="Use a faster, lighter model (Haiku) for research subagents (codebase-analyzer, codebase-locator, codebase-pattern-finder). May reduce cost and latency for research tasks."
			>
				<TooltipProvider>
					<Tooltip>
						<TooltipTrigger asChild>
							<div>
								<Switch
									id="haiku-research-subagents-enabled"
									checked={haikuResearchSubagentsEnabled}
									onCheckedChange={handleHaikuResearchSubagentsToggle}
									disabled={!orgSettings.haikuResearchSubagentsEnabled || isUpdatingUserSettings}
								/>
							</div>
						</TooltipTrigger>
						{!orgSettings.haikuResearchSubagentsEnabled && (
							<TooltipContent>Your organization has disabled this feature</TooltipContent>
						)}
					</Tooltip>
				</TooltipProvider>
			</SettingRow>

			<SettingRow
				htmlFor="diff-viewer-enabled"
				label="Collaborative diff viewer"
				description='Collaborative diff viewer for tasks created with "Worktree now".'
			>
				<Switch
					id="diff-viewer-enabled"
					checked={diffViewerEnabled}
					onCheckedChange={handleExperimentToggle('diffViewerEnabled')}
				/>
			</SettingRow>

			<SettingRow
				htmlFor="agent-command-discovery-enabled"
				label="Discovered slash commands"
				description="List the slash commands and skills the agent offers on the selected host in the composer menu. When off, the menu shows the built-in list."
			>
				<Switch
					id="agent-command-discovery-enabled"
					checked={agentCommandDiscoveryEnabled}
					onCheckedChange={handleExperimentToggle('agentCommandDiscoveryEnabled')}
				/>
			</SettingRow>

			<SectionHeading>Alpha</SectionHeading>
			<SettingRow
				htmlFor="projects-v2-enabled"
				label="Projects and workspaces"
				description="Use projects and workspaces to organize your tasks. Once on, it can't be turned off in this organization."
			>
				<Switch
					id="projects-v2-enabled"
					checked={projectsV2Enabled}
					onCheckedChange={handleProjectsV2Toggle}
					disabled={projectsV2Enabled || isUpdatingUserSettings}
				/>
			</SettingRow>
			<SettingRow
				htmlFor="scratch-pad-enabled"
				label="Local scratch pad"
				description="Show a task-scoped notes tab in task and session sidebars. Notes stay on this device."
			>
				<Switch
					id="scratch-pad-enabled"
					checked={scratchPadEnabled}
					onCheckedChange={handleExperimentToggle('scratchPadEnabled')}
				/>
			</SettingRow>
			<SettingRow
				htmlFor="github-pr-panel-enabled"
				label="GitHub PR panel"
				description="Show a GitHub tab in the session sidebar with the pull request for the branch."
			>
				<Switch
					id="github-pr-panel-enabled"
					checked={githubPrPanelEnabled}
					onCheckedChange={handleExperimentToggle('githubPrPanelEnabled')}
				/>
			</SettingRow>
			<SettingRow
				htmlFor="use-fold-coding-agent"
				label="Use Fold coding agent"
				description="Run newly created Codex sessions with Fold instead of CodeLayer. Existing sessions keep their backend."
			>
				<Switch
					id="use-fold-coding-agent"
					checked={useFoldCodingAgent}
					onCheckedChange={handleExperimentToggle('useFoldCodingAgent')}
				/>
			</SettingRow>
			<SettingRow
				htmlFor="claude-in-app-sign-in-enabled"
				label="Claude sign-in from the app"
				description="Sign in to Claude from the app instead of the terminal."
			>
				<Switch
					id="claude-in-app-sign-in-enabled"
					checked={claudeInAppSignInEnabled}
					onCheckedChange={handleExperimentToggle('claudeInAppSignInEnabled')}
				/>
			</SettingRow>
			<SettingRow
				htmlFor="codex-in-app-sign-in-enabled"
				label="Codex sign-in from the app"
				description="Sign in to Codex from the app instead of the terminal."
			>
				<Switch
					id="codex-in-app-sign-in-enabled"
					checked={codexInAppSignInEnabled}
					onCheckedChange={handleExperimentToggle('codexInAppSignInEnabled')}
				/>
			</SettingRow>
			<SettingRow
				htmlFor="host-stats-enabled"
				label="Host load"
				description="Show cpu, memory, load, disk and the busiest processes for each host in the host picker, the session header and Hosts settings."
			>
				<Switch
					id="host-stats-enabled"
					checked={hostStatsEnabled}
					onCheckedChange={handleExperimentToggle('hostStatsEnabled')}
				/>
			</SettingRow>
		</div>
	)
}
