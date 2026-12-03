import { useSearch } from '@tanstack/react-router'

import { useSessionDetail } from '@/components/session-detail/session-detail-context'
import { useMountEffect } from '@/hooks/useMountEffect'

// Mounted with `key={sessionId}` because the session detail page is not remounted on param
// changes. DeepLinkArtifactApplier owns the selection when a deep-link artifact is present.
export function SessionArtifactReconciler() {
	const { artifactPanel } = useSessionDetail()
	const { artifactId: deepLinkArtifactId } = useSearch({ from: '/_app/sessions/$sessionId' })

	useMountEffect(() => {
		if (deepLinkArtifactId) return

		const { savedArtifactId, sidebarTab, setSelectedArtifactId } = artifactPanel

		if (sidebarTab === 'artifacts' && savedArtifactId) {
			// Content restoration is independent from the globally persisted panel size.
			setSelectedArtifactId(savedArtifactId, { claimFocus: false })
			return
		}

		setSelectedArtifactId(null)
	})
	return null
}
