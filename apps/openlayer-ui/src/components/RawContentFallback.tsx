import { memo } from 'react'

interface RawContentFallbackProps {
	content: string
}

export const RawContentFallback = memo(({ content }: RawContentFallbackProps) => (
	<pre className="whitespace-pre-wrap">{content}</pre>
))

RawContentFallback.displayName = 'RawContentFallback'
