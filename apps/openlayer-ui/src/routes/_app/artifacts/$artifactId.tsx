import { createFileRoute } from '@tanstack/react-router'

import { SharedArtifactRoute } from '@/components/shared-artifact/SharedArtifactRoute'

// The permalink the daemon, GitHub backlinks, and Linear attachments hand out. Unlike a share link it
// needs a session, so a signed-out reader signs in first and then lands on the artifact in its task.
export const Route = createFileRoute('/_app/artifacts/$artifactId')({
	component: ArtifactPermalinkPage,
})

function ArtifactPermalinkPage() {
	const { artifactId } = Route.useParams()
	return <SharedArtifactRoute artifactId={artifactId} />
}
