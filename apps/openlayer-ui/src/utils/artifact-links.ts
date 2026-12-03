import { activeServer } from '@/lib/active-server'

/** Uses the openlayer UI browser origin, which owns the shared-artifact route. */
function getArtifactShareUrl(artifactId: string, shareKey: string): string {
	const baseUrl = activeServer().appOrigin || window.location.origin
	return `${baseUrl}/shared/artifacts/${artifactId}?key=${shareKey}`
}

function getAuthenticatedArtifactUrl(taskId: string, artifactId: string): string {
	const baseUrl = activeServer().appOrigin || window.location.origin
	const search = new URLSearchParams({ artifactId })
	return `${baseUrl}/tasks/${taskId}?${search.toString()}`
}

export function getArtifactSharingUrl(
	taskId: string,
	artifactId: string,
	permission: 'off' | 'view' | 'comment',
	shareKey: string | null,
): string | null {
	if (permission === 'off') return getAuthenticatedArtifactUrl(taskId, artifactId)
	return shareKey ? getArtifactShareUrl(artifactId, shareKey) : null
}

export function getInstanceSettingsUrl(): string {
	return `${activeServer().appOrigin || window.location.origin}/settings/instance`
}
