import { create } from 'zustand'

interface BypassNudgeState {
	dismissedSessionIds: Set<string>
	dismissNudgeForSession: (sessionId: string) => void
	isNudgeDismissedForSession: (sessionId: string) => boolean
}

export const useBypassNudgeStore = create<BypassNudgeState>((set, get) => ({
	dismissedSessionIds: new Set(),
	dismissNudgeForSession: (sessionId) =>
		set((state) => ({
			dismissedSessionIds: new Set(state.dismissedSessionIds).add(sessionId),
		})),
	isNudgeDismissedForSession: (sessionId) => get().dismissedSessionIds.has(sessionId),
}))
