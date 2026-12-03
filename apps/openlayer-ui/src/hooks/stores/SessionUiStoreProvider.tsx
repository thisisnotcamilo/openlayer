import { type ReactNode, useState } from 'react'

import { createSessionUiStore, SessionUiStoreContext } from './sessionUiStore'

export function SessionUiStoreProvider({ children }: { children: ReactNode }) {
	const [store] = useState(createSessionUiStore)
	return <SessionUiStoreContext.Provider value={store}>{children}</SessionUiStoreContext.Provider>
}
