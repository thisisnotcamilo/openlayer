import { APP_ORIGIN } from '@/lib/macros'
import { logger } from '@/logger'

/** Callers drop the link rather than point at a server the daemon doesn't belong to. */
export function getArtifactUrl(artifactId: string): string | undefined {
	if (!APP_ORIGIN) {
		logger.warn('No app origin configured (OPENLAYER_APP_ORIGIN); omitting artifact link')
		return undefined
	}
	return `${APP_ORIGIN}/artifacts/${artifactId}`
}

export function artifactSyncedNote(artifactUrl: string | undefined): string {
	return artifactUrl ? `Artifact synced to cloud. Permalink: ${artifactUrl}` : 'Artifact synced to cloud.'
}

export function artifactLinkLine(fileName: string, artifactUrl: string | undefined): string {
	return artifactUrl ? `- ${fileName}: ${artifactUrl}` : `- ${fileName}`
}
