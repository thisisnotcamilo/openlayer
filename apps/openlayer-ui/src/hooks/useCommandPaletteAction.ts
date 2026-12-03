import { useEffect, useRef } from 'react'

import { type CommandPaletteAction, useCommandPaletteStore } from '@/hooks/stores/commandPaletteStore'

type ActionRegistration = {
	token: symbol
	action: CommandPaletteAction
}

const registrationsById = new Map<string, ActionRegistration[]>()

function syncActiveRegistration(id: string) {
	const registrations = registrationsById.get(id)
	const active = registrations?.[registrations.length - 1]
	const store = useCommandPaletteStore.getState()

	if (active) store.registerAction(active.action)
	else store.unregisterAction(id)
}

function registerOrUpdate(token: symbol, action: CommandPaletteAction) {
	const registrations = registrationsById.get(action.id) ?? []
	const existingIndex = registrations.findIndex((registration) => registration.token === token)
	const registration = { token, action }

	if (existingIndex >= 0) registrations[existingIndex] = registration
	else registrations.push(registration)

	registrationsById.set(action.id, registrations)
	syncActiveRegistration(action.id)
}

function unregister(token: symbol, id: string) {
	const registrations = registrationsById.get(id)
	if (!registrations) return

	const remaining = registrations.filter((registration) => registration.token !== token)
	if (remaining.length > 0) registrationsById.set(id, remaining)
	else registrationsById.delete(id)
	syncActiveRegistration(id)
}

export function useCommandPaletteAction(action: CommandPaletteAction) {
	const tokenRef = useRef(Symbol(action.id))
	const actionRef = useRef(action)
	actionRef.current = action
	const { id, label, icon, shortcut, enabled } = action

	useEffect(() => {
		if (enabled === false) return
		const token = tokenRef.current
		return () => unregister(token, id)
	}, [id, enabled])

	useEffect(() => {
		if (enabled === false) return
		registerOrUpdate(tokenRef.current, {
			id,
			label,
			icon,
			shortcut,
			enabled,
			onSelect: () => actionRef.current.onSelect(),
		})
	}, [id, label, icon, shortcut, enabled])
}

export type { CommandPaletteAction }
