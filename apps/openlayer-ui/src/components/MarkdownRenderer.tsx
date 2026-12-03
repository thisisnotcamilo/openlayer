import { lazy, memo, Suspense } from 'react'

import { ErrorBoundary } from '@/components/ErrorBoundary'
import { logger } from '@/lib/logger'

import type { MarkdownRendererFullProps } from './MarkdownRendererFull'
import { RawContentFallback } from './RawContentFallback'

export interface MarkdownRendererProps {
	content: string
	preserveSingleLineBreaks?: boolean
	preserveXmlTags?: boolean
	streaming?: boolean
	artifactMentions?: boolean
}

// If the import fails, return a component that throws so the error boundary can
// catch it and fall back to raw text.
const MarkdownRendererFull = lazy<React.ComponentType<MarkdownRendererFullProps>>(() =>
	import('./MarkdownRendererFull').catch((error) => {
		logger.error(error, {
			markdownFallback: 'import-failed',
			component: 'MarkdownRendererFull',
			errorMessage: error.message,
		})

		return {
			default: (_props: MarkdownRendererFullProps): React.ReactNode => {
				throw new Error(`Markdown renderer failed to load: ${error.message}`)
			},
		}
	}),
)

export const MarkdownRenderer = memo(
	({ content, preserveSingleLineBreaks, preserveXmlTags, streaming, artifactMentions }: MarkdownRendererProps) => (
		<ErrorBoundary componentName="MarkdownRenderer" fallback={() => <RawContentFallback content={content} />}>
			<Suspense fallback={<RawContentFallback content={content} />}>
				<MarkdownRendererFull
					content={content}
					preserveSingleLineBreaks={preserveSingleLineBreaks}
					preserveXmlTags={preserveXmlTags}
					streaming={streaming}
					artifactMentions={artifactMentions}
				/>
			</Suspense>
		</ErrorBoundary>
	),
)

MarkdownRenderer.displayName = 'MarkdownRenderer'
