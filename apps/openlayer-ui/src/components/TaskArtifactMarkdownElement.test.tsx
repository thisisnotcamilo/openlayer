import { render, screen } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'

import { SyncContext } from '@/components/providers/SyncContext'
import type { SyncContextValue } from '@/components/providers/SyncProvider'
import { useTaskArtifactUrl } from '@/hooks/useTaskArtifactUrl'

import { TaskArtifactMarkdownElement } from './TaskArtifactInline'
import { TaskArtifactViewer } from './TaskArtifactViewer'

vi.mock('@/hooks/useTaskArtifactUrl', () => ({ useTaskArtifactUrl: vi.fn() }))

beforeEach(() => {
	vi.mocked(useTaskArtifactUrl).mockReset()
	vi.mocked(useTaskArtifactUrl).mockReturnValue({
		artifact: undefined,
		url: undefined,
		error: null,
		isLoading: false,
	})
})

test.each(['preview.html', 'image.png'])('shared inline references display %s without authenticated lookup', (file) => {
	const path = `.openlayer/tasks/shared-demo/${file}`
	render(<TaskArtifactMarkdownElement path={path} />)

	expect(screen.getByText(path).tagName).toBe('CODE')
	expect(useTaskArtifactUrl).not.toHaveBeenCalled()
})

test.each(['code', 'filePath'] as const)(
	'shared artifact blocks display the %s path without authenticated lookup',
	(prop) => {
		const path = '.openlayer/tasks/shared-demo/preview.html'
		render(<TaskArtifactViewer {...{ [prop]: path }} />)

		expect(screen.getByText(path).tagName).toBe('CODE')
		expect(useTaskArtifactUrl).not.toHaveBeenCalled()
	},
)

test('authenticated markdown references still resolve task artifacts', () => {
	const sync = {} as SyncContextValue
	render(
		<SyncContext value={sync}>
			<TaskArtifactMarkdownElement path=".openlayer/tasks/shared-demo/preview.html" />
			<TaskArtifactViewer code=".openlayer/tasks/shared-demo/image.png" />
		</SyncContext>,
	)

	expect(useTaskArtifactUrl).toHaveBeenCalledWith({ taskSlug: 'shared-demo', fileName: 'preview.html' })
	expect(useTaskArtifactUrl).toHaveBeenCalledWith({ taskSlug: 'shared-demo', fileName: 'image.png' })
})

test('a markdown image in an artifact document shows like the same image in chat', () => {
	// Given an artifact document with one image from the task's artifacts and one from elsewhere on the host
	const sync = {} as SyncContextValue

	// When the artifact viewer hands both images to the task-artifact renderer
	render(
		<SyncContext value={sync}>
			<TaskArtifactViewer code=".openlayer/tasks/shared-demo/image.png" alt="Concentrator list" />
			<TaskArtifactViewer code="/tmp/screenshot.png" alt="Scratch" />
		</SyncContext>,
	)

	// Then the task image is looked up as an artifact, and the host file shows the host chip
	expect(useTaskArtifactUrl).toHaveBeenCalledWith({ taskSlug: 'shared-demo', fileName: 'image.png' })
	expect(screen.getByTestId('host-image-chip').textContent).toContain('screenshot.png')
})
