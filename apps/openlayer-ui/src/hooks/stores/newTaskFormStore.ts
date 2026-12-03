import { create } from 'zustand'

import type { OperationStatus } from '@/components/OperationStatusRow'

export interface ResolutionHint {
	text: string
	url: string
	anchorText: string
}

export interface SubmitOperation {
	id: string
	name: string
	status: OperationStatus
	errorMessage?: string
	resolutionHint?: ResolutionHint
	command?: string
	scope?: 'task' | 'session' | 'workspace'
}

type SubmitState = {
	isSubmitting: boolean
	operations: SubmitOperation[]
	createdTaskId: string | null
}

const submitInitialState: SubmitState = {
	isSubmitting: false,
	operations: [],
	createdTaskId: null,
}

interface NewTaskFormStore {
	userSelectedHostId: string
	setUserSelectedHostId: (id: string) => void

	launchModalOpen: boolean
	setLaunchModalOpen: (open: boolean) => void
	saveDraftDialogOpen: boolean
	setSaveDraftDialogOpen: (open: boolean) => void
	slugManuallyEdited: boolean
	setSlugManuallyEdited: (edited: boolean) => void
	nameManuallyEdited: boolean
	setNameManuallyEdited: (edited: boolean) => void

	submitState: SubmitState
	startSubmit: () => void
	setOperations: (operations: SubmitOperation[]) => void
	updateOperation: (id: string, updates: Partial<SubmitOperation>) => void
	setCreatedTaskId: (taskId: string) => void
	finishSubmit: () => void
	abortSubmit: () => void

	resetUIState: () => void
}

const initialUIState = {
	launchModalOpen: false,
	saveDraftDialogOpen: false,
	slugManuallyEdited: false,
	nameManuallyEdited: false,
}

export const useNewTaskFormStore = create<NewTaskFormStore>((set) => ({
	userSelectedHostId: '',
	setUserSelectedHostId: (id) => set({ userSelectedHostId: id }),

	...initialUIState,
	setLaunchModalOpen: (open) => set({ launchModalOpen: open }),
	setSaveDraftDialogOpen: (open) => set({ saveDraftDialogOpen: open }),
	setSlugManuallyEdited: (edited) => set({ slugManuallyEdited: edited }),
	setNameManuallyEdited: (edited) => set({ nameManuallyEdited: edited }),

	submitState: submitInitialState,
	startSubmit: () => set({ submitState: { isSubmitting: true, operations: [], createdTaskId: null } }),
	setOperations: (operations) => set((state) => ({ submitState: { ...state.submitState, operations } })),
	updateOperation: (id, updates) =>
		set((state) => ({
			submitState: {
				...state.submitState,
				operations: state.submitState.operations.map((op) => (op.id === id ? { ...op, ...updates } : op)),
			},
		})),
	setCreatedTaskId: (taskId) => set((state) => ({ submitState: { ...state.submitState, createdTaskId: taskId } })),
	finishSubmit: () => set({ submitState: submitInitialState }),
	abortSubmit: () => set({ submitState: submitInitialState }),

	resetUIState: () => set({ ...initialUIState, submitState: submitInitialState, userSelectedHostId: '' }),
}))
