'use client'

import { useHotkeys } from '@humanlayer/react-hotkeys-hook'
import type { ConversationEvent } from '@openlayer/ui/components/conversation-stream'
import { ToolResultModal } from '@openlayer/ui/components/conversation-stream'
import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef } from 'react'

import { HOTKEY_SCOPES } from '@/hooks/hotkeys/scopes'

import { HotkeyScopeBoundary } from './HotkeyScopeBoundary'

export interface WiredToolResultModalProps {
	toolCall: ConversationEvent | null
	toolResult: ConversationEvent | null
	workingDir?: string
	onClose: () => void
	renderFileLink?: (filePath: string, workingDir?: string) => ReactNode
	onOpenFile?: (filePath: string) => void
}

export function WiredToolResultModal({
	toolCall,
	toolResult,
	workingDir,
	onClose,
	renderFileLink,
	onOpenFile,
}: WiredToolResultModalProps) {
	const isOpen = !!(toolResult || toolCall)

	const previousFocusRef = useRef<HTMLElement | null>(null)

	useEffect(() => {
		if (isOpen) {
			previousFocusRef.current = document.activeElement as HTMLElement
		}
	}, [isOpen])

	const handleClose = useCallback(() => {
		onClose()
		// Restore focus after a microtask to avoid race conditions
		setTimeout(() => {
			if (previousFocusRef.current?.focus) {
				previousFocusRef.current.focus()
			}
		}, 0)
	}, [onClose])

	useHotkeys(
		'j,down',
		(e) => {
			e.preventDefault()
			e.stopPropagation()
			const viewport = document.querySelector('[data-slot="scroll-area-viewport"]') as HTMLElement
			if (viewport) {
				viewport.scrollTop += 100
			}
		},
		{
			enabled: isOpen,
			enableOnFormTags: true,
			preventDefault: true,
			scopes: [HOTKEY_SCOPES.TOOL_RESULT_MODAL],
		},
	)

	useHotkeys(
		'k,up',
		(e) => {
			e.preventDefault()
			e.stopPropagation()
			const viewport = document.querySelector('[data-slot="scroll-area-viewport"]') as HTMLElement
			if (viewport) {
				viewport.scrollTop -= 100
			}
		},
		{
			enabled: isOpen,
			enableOnFormTags: true,
			preventDefault: true,
			scopes: [HOTKEY_SCOPES.TOOL_RESULT_MODAL],
		},
	)

	useHotkeys(
		'escape,i',
		(e) => {
			e.preventDefault()
			e.stopPropagation()
			e.stopImmediatePropagation()
			handleClose()
		},
		{
			enabled: isOpen,
			scopes: [HOTKEY_SCOPES.TOOL_RESULT_MODAL],
			preventDefault: true,
		},
	)

	if (!isOpen) return null

	const footer = (
		<>
			<span className="text-xs text-muted-foreground">
				<kbd className="px-1 py-0.5 text-xs bg-muted/50 rounded">j/k</kbd> or{' '}
				<kbd className="px-1 py-0.5 text-xs bg-muted/50 rounded">↓/↑</kbd> to scroll
			</span>
			<span className="text-xs text-muted-foreground">
				<kbd className="px-1 py-0.5 text-xs bg-muted/50 rounded">i</kbd> or{' '}
				<kbd className="px-1 py-0.5 text-xs bg-muted/50 rounded">ESC</kbd> to close
			</span>
		</>
	)

	return (
		<HotkeyScopeBoundary
			scope={HOTKEY_SCOPES.TOOL_RESULT_MODAL}
			isActive={isOpen}
			rootScopeDisabled={true}
			componentName="WiredToolResultModal"
		>
			<ToolResultModal
				toolCall={toolCall}
				toolResult={toolResult}
				workingDir={workingDir}
				onClose={handleClose}
				renderFileLink={renderFileLink}
				onOpenFile={onOpenFile}
				footer={footer}
			/>
		</HotkeyScopeBoundary>
	)
}
