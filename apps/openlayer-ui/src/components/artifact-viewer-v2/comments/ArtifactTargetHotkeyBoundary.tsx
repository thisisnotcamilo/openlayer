import type { ReactNode } from 'react'

import { HotkeyScopeBoundary } from '@/components/HotkeyScopeBoundary'
import { HOTKEY_SCOPES, type HotkeyScope } from '@/hooks/hotkeys/scopes'

// Stable identity: changing presentation must not cause an effect loop. Both
// hosts are shadowed because sibling effects capture the pre-transition scopes.
const ARTIFACT_HOST_SCOPES = [HOTKEY_SCOPES.ARTIFACT_PANEL, HOTKEY_SCOPES.ARTIFACT_FULLSCREEN] as const

export interface ArtifactTargetHotkeyBoundaryProps {
	active: boolean
	scope: HotkeyScope
	children: ReactNode
}

export function ArtifactTargetHotkeyBoundary({ active, scope, children }: ArtifactTargetHotkeyBoundaryProps) {
	return (
		<HotkeyScopeBoundary
			scope={scope}
			isActive={active}
			shadowScopes={ARTIFACT_HOST_SCOPES}
			componentName={`ArtifactViewerV2Review:${scope}`}
		>
			{children}
		</HotkeyScopeBoundary>
	)
}
