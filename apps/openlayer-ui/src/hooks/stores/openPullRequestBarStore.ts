import { create } from 'zustand'

interface OpenPullRequestBarState {
	dismissed: Record<string, true>
	dismiss: (key: string) => void
}

// Not persisted: a branch kept without a pull request is usually kept so for an afternoon, and a
// dismissal that outlives the app would hide the bar on a branch the reader has forgotten.
export const useOpenPullRequestBarStore = create<OpenPullRequestBarState>((set) => ({
	dismissed: {},
	dismiss: (key) =>
		set((state) => (state.dismissed[key] ? state : { dismissed: { ...state.dismissed, [key]: true } })),
}))
