import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import type { IssueSource, Workflow, WorkspaceTiming } from '@/lib/new-task-form-axes'

interface TaskSettingsState {
	autoAdvanceResearchToDesign: boolean
	autoAdvanceStructureOutlineToPR: boolean
	autoAdvanceImplementationToPR: boolean

	v2IssueSource: IssueSource
	v2Workflow: Workflow
	v2WorkspaceTiming: WorkspaceTiming
	sendArtifactUpdatesToSlack: boolean

	setAutoAdvanceResearchToDesign: (value: boolean) => void
	setAutoAdvanceStructureOutlineToPR: (value: boolean) => void
	setAutoAdvanceImplementationToPR: (value: boolean) => void

	setV2IssueSource: (value: IssueSource) => void
	setV2Workflow: (value: Workflow) => void
	setV2WorkspaceTiming: (value: WorkspaceTiming) => void
	setSendArtifactUpdatesToSlack: (value: boolean) => void
}

export const useTaskSettingsStore = create<TaskSettingsState>()(
	persist(
		(set) => ({
			autoAdvanceResearchToDesign: true,
			autoAdvanceStructureOutlineToPR: false,
			autoAdvanceImplementationToPR: true,

			v2IssueSource: 'inline',
			v2Workflow: 'outline_only',
			v2WorkspaceTiming: 'later',
			sendArtifactUpdatesToSlack: true,

			setAutoAdvanceResearchToDesign: (value) => set({ autoAdvanceResearchToDesign: value }),
			setAutoAdvanceStructureOutlineToPR: (value) => set({ autoAdvanceStructureOutlineToPR: value }),
			setAutoAdvanceImplementationToPR: (value) => set({ autoAdvanceImplementationToPR: value }),

			setV2IssueSource: (value) => set({ v2IssueSource: value }),
			setV2Workflow: (value) => set({ v2Workflow: value }),
			setV2WorkspaceTiming: (value) => set({ v2WorkspaceTiming: value }),
			setSendArtifactUpdatesToSlack: (value) => set({ sendArtifactUpdatesToSlack: value }),
		}),
		{
			name: 'openlayer-task-settings',
			version: 2,
			migrate: (persistedState) => {
				const { taskMode: _removedTaskMode, ...rest } = persistedState as Record<string, unknown>
				// Jira was removed as an issue source.
				return rest.v2IssueSource === 'jira' ? { ...rest, v2IssueSource: 'inline' } : rest
			},
			partialize: (state) => ({
				autoAdvanceResearchToDesign: state.autoAdvanceResearchToDesign,
				autoAdvanceStructureOutlineToPR: state.autoAdvanceStructureOutlineToPR,
				autoAdvanceImplementationToPR: state.autoAdvanceImplementationToPR,
				v2IssueSource: state.v2IssueSource,
				v2Workflow: state.v2Workflow,
				v2WorkspaceTiming: state.v2WorkspaceTiming,
				sendArtifactUpdatesToSlack: state.sendArtifactUpdatesToSlack,
			}),
		},
	),
)
