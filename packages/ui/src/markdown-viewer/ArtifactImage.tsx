import { Image } from '@tiptap/extension-image'
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react'

import type { CustomLanguageRenderers } from './CodeBlock'

const BROWSER_LOADABLE_URL = /^(https?:|blob:|data:image\/|\/\/)/i

/**
 * A markdown image whose source is a file path, such as `.openlayer/tasks/<slug>/x.png`, is not a
 * URL the browser can load: it would fetch the app's own page. It goes to the same `task-artifact`
 * renderer as a fenced artifact block, which resolves it. The node keeps its `src`, so the markdown
 * the editor serializes still names the path.
 */
export function createArtifactImageExtension(customRenderers: CustomLanguageRenderers = {}) {
	const ArtifactRenderer = customRenderers['task-artifact']
	function ArtifactImage({ node }: ReactNodeViewProps<HTMLElement>) {
		const src = String(node.attrs.src ?? '')
		const alt = String(node.attrs.alt ?? '')
		return (
			<NodeViewWrapper>
				{ArtifactRenderer && !BROWSER_LOADABLE_URL.test(src.trim()) ? (
					<ArtifactRenderer code={src} alt={alt} />
				) : (
					<img src={src} alt={alt} title={node.attrs.title ?? undefined} />
				)}
			</NodeViewWrapper>
		)
	}
	return Image.extend({
		addNodeView() {
			return ReactNodeViewRenderer(ArtifactImage)
		},
	})
}
