import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'

type DiffReviewBasePlacement = 'sidebar' | 'primary'
export type DiffReviewPresentation = DiffReviewBasePlacement | 'fullscreen'
export type DiffReviewPlacement = DiffReviewBasePlacement

export interface DiffReviewPresentationState {
	active: DiffReviewPresentation | null
	fullscreenOrigin: DiffReviewBasePlacement | null
}

interface TaskDiffReviewState {
	selectedFileByTask: Record<string, string>
	presentationByTask: Record<string, DiffReviewPresentationState>
	preferredPlacement: DiffReviewBasePlacement
	/**
	 * The dialog sits in the browser's top layer, which react-resizable-panels cannot see, so panel
	 * groups behind it disable themselves while it is open; otherwise their resize handles take
	 * clicks meant for the dialog.
	 */
	fullscreenDialogOpen: boolean
	setSelectedFile: (taskId: string, fileId: string | null) => void
	setPresentation: (taskId: string, presentation: DiffReviewPresentationState) => void
	setPreferredPlacement: (placement: DiffReviewBasePlacement) => void
	setFullscreenDialogOpen: (open: boolean) => void
}

type PersistedTaskDiffReviewState = Pick<
	TaskDiffReviewState,
	'selectedFileByTask' | 'presentationByTask' | 'preferredPlacement'
>

export function removeFullscreenPresentations(
	presentations: Record<string, DiffReviewPresentationState> | undefined,
): Record<string, DiffReviewPresentationState> {
	return Object.fromEntries(
		Object.entries(presentations ?? {}).map(([taskId, presentation]) => [
			taskId,
			presentation.active === 'fullscreen'
				? { active: presentation.fullscreenOrigin, fullscreenOrigin: null }
				: presentation,
		]),
	)
}

const noopStorage: StateStorage = {
	getItem: () => null,
	setItem: () => {},
	removeItem: () => {},
}

export const useTaskDiffReviewStore = create<TaskDiffReviewState>()(
	persist(
		(set) => ({
			selectedFileByTask: {},
			presentationByTask: {},
			preferredPlacement: 'sidebar',
			fullscreenDialogOpen: false,
			setSelectedFile: (taskId, fileId) =>
				set((state) => {
					const selectedFileByTask = { ...state.selectedFileByTask }
					if (fileId) selectedFileByTask[taskId] = fileId
					else delete selectedFileByTask[taskId]
					return { selectedFileByTask }
				}),
			setPresentation: (taskId, presentation) =>
				set((state) => ({
					presentationByTask: { ...state.presentationByTask, [taskId]: presentation },
				})),
			setPreferredPlacement: (preferredPlacement) => set({ preferredPlacement }),
			setFullscreenDialogOpen: (fullscreenDialogOpen) => set({ fullscreenDialogOpen }),
		}),
		{
			name: 'openlayer-task-diff-review',
			version: 3,
			storage: createJSONStorage(() => (typeof sessionStorage === 'undefined' ? noopStorage : sessionStorage)),
			partialize: (state): PersistedTaskDiffReviewState => ({
				selectedFileByTask: state.selectedFileByTask,
				presentationByTask: removeFullscreenPresentations(state.presentationByTask),
				preferredPlacement: state.preferredPlacement,
			}),
			merge: (persistedState, currentState) => {
				const persisted = persistedState as Partial<PersistedTaskDiffReviewState>
				return {
					...currentState,
					...persisted,
					presentationByTask: removeFullscreenPresentations(persisted.presentationByTask),
				}
			},
		},
	),
)

export const useDiffFullscreenDialogOpen = () => useTaskDiffReviewStore((state) => state.fullscreenDialogOpen)
