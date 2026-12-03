import { create } from 'zustand'

interface SettingsSyncState {
	lastMutationAt: number
	requestedScope: string | null
	appliedScope: string | null
}

export const useSettingsSyncStore = create<SettingsSyncState>(() => ({
	lastMutationAt: 0,
	requestedScope: null,
	appliedScope: null,
}))
