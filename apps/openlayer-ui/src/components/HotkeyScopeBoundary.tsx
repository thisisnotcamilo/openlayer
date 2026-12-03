import { useHotkeysScopeContext } from '@humanlayer/react-hotkeys-hook'
import type React from 'react'
import { useEffect, useRef } from 'react'

import { scopeManager } from '../hooks/hotkeys/scopeManager'
import { HOTKEY_SCOPES, type HotkeyScope } from '../hooks/hotkeys/scopes'

interface HotkeyScopeBoundaryProps {
	scope: HotkeyScope
	isActive?: boolean // For modals/conditionally visible components
	rootScopeDisabled?: boolean
	/** Stable list of enclosing scopes to disable even when a sibling's activation is not in the provider snapshot yet. */
	shadowScopes?: readonly HotkeyScope[]
	componentName?: string // For debugging
	children: React.ReactNode
}

export function HotkeyScopeBoundary({
	scope,
	isActive = true,
	rootScopeDisabled = false,
	shadowScopes,
	componentName,
	children,
}: HotkeyScopeBoundaryProps) {
	const { enableScope, disableScope, activeScopes } = useHotkeysScopeContext()
	const entryIdRef = useRef<string | undefined>(undefined)
	const previousScopesRef = useRef<string[]>([])
	const hasCleanedUpRef = useRef(false)

	useEffect(() => {
		if (!isActive) {
			return
		}

		hasCleanedUpRef.current = false

		const mountId = crypto.randomUUID()
		entryIdRef.current = mountId

		scopeManager.push({
			id: mountId,
			scope,
			rootDisabled: rootScopeDisabled,
			shadowScopes,
			timestamp: Date.now(),
			component: componentName,
		})

		const currentActive = [...activeScopes]
		previousScopesRef.current = currentActive

		currentActive.forEach((s) => {
			if (s === '*') {
				return
			}
			if (s === HOTKEY_SCOPES.ROOT && !rootScopeDisabled) {
				return
			}
			disableScope(s)
		})

		shadowScopes?.forEach(disableScope)
		enableScope(scope)

		if (!rootScopeDisabled) {
			enableScope(HOTKEY_SCOPES.ROOT)
		}

		return () => {
			// Prevent double cleanup in StrictMode
			if (hasCleanedUpRef.current) {
				return
			}
			hasCleanedUpRef.current = true

			const cleanupId = entryIdRef.current

			// Use setTimeout to handle React's unmount order
			setTimeout(() => {
				if (cleanupId) {
					scopeManager.remove(cleanupId)
				}

				disableScope(scope)

				const stack = scopeManager.getStack()

				const newTop = stack.at(-1)

				if (newTop !== undefined) {
					// Deferred cleanup must respect the surviving boundary's explicit shadows too.
					newTop.shadowScopes?.forEach(disableScope)
					enableScope(newTop.scope)

					if (!newTop.rootDisabled) {
						enableScope(HOTKEY_SCOPES.ROOT)
					}
				} else {
					enableScope(HOTKEY_SCOPES.ROOT)
				}
			}, 0)
		}
	}, [isActive, scope, rootScopeDisabled, shadowScopes, componentName, enableScope, disableScope])
	// Note: activeScopes intentionally captured at mount time only

	return children
}
