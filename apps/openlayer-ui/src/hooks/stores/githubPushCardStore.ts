import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'

export const GITHUB_PUSH_CARD_STORAGE_KEY = 'openlayer-github-push-card'

interface GitHubPushCardState {
	dismissed: Record<string, true>
	seen: Record<string, true>
	taken: Record<string, true>
	dismiss: (sessionId: string) => void
	markSeen: (toolCallId: string) => void
	take: (toolCallId: string) => void
}

const noopStorage: StateStorage = {
	getItem: () => null,
	setItem: () => {},
	removeItem: () => {},
}

// Persisted because a card answered in a session's history must stay answered on the next visit.
export const useGitHubPushCardStore = create<GitHubPushCardState>()(
	persist(
		(set) => ({
			dismissed: {},
			seen: {},
			taken: {},
			dismiss: (sessionId) =>
				set((state) =>
					state.dismissed[sessionId] ? state : { dismissed: { ...state.dismissed, [sessionId]: true } },
				),
			markSeen: (toolCallId) =>
				set((state) => (state.seen[toolCallId] ? state : { seen: { ...state.seen, [toolCallId]: true } })),
			take: (toolCallId) =>
				set((state) => (state.taken[toolCallId] ? state : { taken: { ...state.taken, [toolCallId]: true } })),
		}),
		{
			name: GITHUB_PUSH_CARD_STORAGE_KEY,
			storage: createJSONStorage(() => (typeof localStorage === 'undefined' ? noopStorage : localStorage)),
			partialize: (state) => ({ dismissed: state.dismissed, seen: state.seen, taken: state.taken }),
		},
	),
)
