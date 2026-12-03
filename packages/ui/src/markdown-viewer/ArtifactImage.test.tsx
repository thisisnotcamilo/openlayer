import { render, screen, waitFor } from '@testing-library/react'
import { EditorContent, type Editor } from '@tiptap/react'
import { describe, expect, test } from 'vitest'

import { useMarkdownViewerV2Editor } from '../artifact-viewer-v2/viewer/useMarkdownViewerV2Editor'
import type { CustomLanguageRendererProps, CustomLanguageRenderers } from './CodeBlock'

const PATH = '/Users/someone/src/app/.openlayer/tasks/vpn-redesign/02-concentrator-list.png'

function ResolvedArtifact({ code, alt }: CustomLanguageRendererProps) {
	return <img alt={alt} src={`https://bucket.test/signed?key=${encodeURIComponent(code)}`} />
}
const renderers: CustomLanguageRenderers = { 'task-artifact': ResolvedArtifact }

function renderViewer(content: string, customLanguageRenderers?: CustomLanguageRenderers) {
	const view: { editor: Editor | null } = { editor: null }
	function Viewer() {
		view.editor = useMarkdownViewerV2Editor({ content, customLanguageRenderers })
		return <EditorContent editor={view.editor} />
	}
	render(<Viewer />)
	return view
}

describe('images in the artifact viewer', () => {
	test('an image named by a task file path loads through the app, and the document keeps the path', async () => {
		// Given an artifact document that embeds a task artifact image by its file path
		const markdown = `# Research\n\n![Concentrator list](${PATH})\n`

		// When the viewer renders it in an app that resolves task artifacts
		const view = renderViewer(markdown, renderers)

		// Then the browser loads the resolved URL with the author's alt text, never the path from the app's origin
		const image = await screen.findByRole('img', { name: 'Concentrator list' })
		expect(image.getAttribute('src')).toBe(`https://bucket.test/signed?key=${encodeURIComponent(PATH)}`)
		// And the document still holds the original path, so nothing derived from it changes the stored text
		await waitFor(() => expect(view.editor?.getMarkdown().trim()).toBe(markdown.trim()))
	})

	test('a web image keeps its own URL', async () => {
		// Given a document with an image on the web
		// When the viewer renders it in an app that resolves task artifacts
		renderViewer('![Logo](https://example.test/logo.png)\n', renderers)

		// Then it loads from that URL
		const image = await screen.findByRole('img', { name: 'Logo' })
		expect(image.getAttribute('src')).toBe('https://example.test/logo.png')
	})
})
