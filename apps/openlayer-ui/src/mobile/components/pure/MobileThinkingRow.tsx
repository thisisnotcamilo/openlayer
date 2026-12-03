import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { MarkdownRenderer } from '@openlayer/ui/components/markdown-renderer'
import { cn } from '@openlayer/ui/lib/utils'
import { ChevronDown } from 'lucide-react'
import type { FC } from 'react'

function getThinkingText(event: ConversationEvent): string {
	const content = event.content ?? ''
	if (content.startsWith('<thinking>')) {
		const end = content.indexOf('</thinking>')
		const body = end === -1 ? content.slice('<thinking>'.length) : content.slice('<thinking>'.length, end)
		return body.trim()
	}
	return content.trim()
}

export interface MobileThinkingRowProps {
	event: ConversationEvent
	durationSeconds: number | null
	isStreaming: boolean
	isExpanded: boolean
	onToggleExpand: () => void
}

export const MobileThinkingRow: FC<MobileThinkingRowProps> = ({
	event,
	durationSeconds,
	isStreaming,
	isExpanded,
	onToggleExpand,
}) => {
	const label =
		durationSeconds != null && durationSeconds > 0
			? `Thinking for ${durationSeconds} second${durationSeconds === 1 ? '' : 's'}`
			: isStreaming
				? 'Thinking…'
				: 'Thinking'
	const text = getThinkingText(event)

	return (
		<div className="bg-background">
			<button
				type="button"
				onClick={onToggleExpand}
				className={cn(
					'flex min-h-[44px] w-full items-center gap-2 border-0 bg-transparent px-4 text-left text-inherit cursor-pointer',
					'hover:bg-accent/5 active:bg-accent/10 transition-colors',
				)}
			>
				<ChevronDown
					className={cn(
						'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
						!isExpanded && '-rotate-90',
					)}
				/>
				<span className="text-xs font-medium text-muted-foreground truncate">{label}</span>
			</button>

			{isExpanded && text && (
				<div className="pl-[2.1rem] pr-4 pb-3 text-xs italic text-muted-foreground/80 [&_p]:mb-1 [&_pre]:mb-1">
					<MarkdownRenderer content={text} />
				</div>
			)}
		</div>
	)
}
