import type { Editor } from '@openlayer/openlayer-electron-rpc'
import { invoke } from '@tauri-apps/api/core'

import { isTauri } from '@/lib/utils'

export interface OpenInEditorInput {
	readonly path: string
	readonly editor: Editor | null
}

export async function openInEditor(input: OpenInEditorInput): Promise<boolean> {
	if (isTauri()) {
		await invoke('open_in_editor', { path: input.path, editor: input.editor })
		return true
	}
	return false
}
