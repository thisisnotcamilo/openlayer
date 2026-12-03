import { ArtifactViewer } from '@openlayer/ui/components/artifact-viewer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useHtmlArtifactFrame } from './useHtmlArtifactDocument'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const page = '<!doctype html><script>document.title = "ran"</script>'

function Preview() {
	return <ArtifactViewer content={page} fileName="report.html" htmlFrame={useHtmlArtifactFrame(page)} />
}

function renderPreview() {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Preview />
		</QueryClientProvider>,
	)
}

afterEach(() => {
	cleanup()
	invoke.mockReset()
	delete (window as { __TAURI__?: unknown }).__TAURI__
})

describe('HTML artifact preview', () => {
	it('renders the page as a srcdoc frame in the browser', () => {
		// Given the browser build, when an HTML artifact page renders, then it is a srcdoc frame.
		renderPreview()
		const frame = screen.getByTitle('report.html')
		expect(frame.getAttribute('srcdoc')).toBe(page)
		expect(frame.hasAttribute('src')).toBe(false)
		expect(invoke).not.toHaveBeenCalled()
	})

	it('loads the page from its own URL on the desktop app', async () => {
		// Given the desktop app, whose srcdoc frames would inherit the app's CSP, when the page
		// renders, then the frame loads the URL the app serves it from, sandboxed without the
		// same-origin flag.
		Object.assign(window, { __TAURI__: {} })
		invoke.mockResolvedValue('openlayer-artifact://localhost/abc')
		renderPreview()
		const frame = await screen.findByTitle('report.html')
		expect(frame.getAttribute('src')).toBe('openlayer-artifact://localhost/abc')
		expect(frame.hasAttribute('srcdoc')).toBe(false)
		expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
		expect(invoke).toHaveBeenCalledWith('artifact_frame_url', { html: page })
	})

	it('says the page could not load when the desktop app cannot serve it', async () => {
		// Given the desktop app refuses to hand out a frame URL, when the page renders, then the
		// panel says so instead of staying blank.
		Object.assign(window, { __TAURI__: {} })
		invoke.mockRejectedValue(new Error('command artifact_frame_url not found'))
		renderPreview()
		expect(await screen.findByText('Could not load this page. Reload the page to try again.')).toBeTruthy()
		expect(screen.queryByTitle('report.html')).toBeNull()
	})
})
