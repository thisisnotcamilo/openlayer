// Standalone pages render without the app frame or a browser session: shared artifacts open from a
// share link, and connect results land in whatever browser finished a provider's OAuth consent.
const STANDALONE_ROUTE_PREFIXES = ['/shared/artifacts/', '/connect/'] as const

export function isStandaloneRoute(pathname: string): boolean {
	return STANDALONE_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function isPublicBrowserRoute(pathname: string): boolean {
	return (
		pathname === '/auth/signin' ||
		pathname === '/auth/signout' ||
		pathname === '/auth/callback' ||
		isStandaloneRoute(pathname)
	)
}

export function providerModeForPath(pathname: string): 'shared' | 'authenticated' {
	return isStandaloneRoute(pathname) ? 'shared' : 'authenticated'
}

export function authenticatedArtifactDestination(taskId: string, artifactId: string) {
	return {
		to: '/tasks/$taskId' as const,
		params: { taskId },
		search: { artifactId },
		replace: true,
	}
}
