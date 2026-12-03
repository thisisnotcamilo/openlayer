import { useArtifactSharingDialogStore } from '@/hooks/stores/artifactSharingDialogStore'

export function useArtifactSharingDialog() {
	const openSharingDialog = useArtifactSharingDialogStore((state) => state.openDialog)
	return { openSharingDialog }
}
