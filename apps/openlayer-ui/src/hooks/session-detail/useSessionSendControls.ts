import type { RichTextEditorRef } from '@openlayer/ui/components/rich-text-editor'
import { isDefinedError } from '@orpc/client'
import { useMutation } from '@tanstack/react-query'
import { type Dispatch, type RefObject, type SetStateAction, useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { uuidv7 } from 'uuidv7'

import { requestResponseContinuation } from '@/actions/sessions'
import type { RunningSubAgent } from '@/components/InterruptConfirmDialog'
import { useSyncInternal } from '@/components/providers/SyncProvider'
import { useDraftsStore } from '@/hooks/stores/draftsStore'
import { type ModelType, useSettingsStore } from '@/hooks/stores/settingsStore'
import { getResponseEditorContentPort, type ResponseEditorSubmission } from '@/hooks/use-response-editor-content-port'
import { useOptimisticMutation } from '@/hooks/useOptimisticMutation'
import type { useSessionActions } from '@/hooks/useSessionActions'
import { logger } from '@/lib/logger'
import { recordSendScrollDiagnostic, startSendScrollDiagnostic } from '@/lib/send-scroll-diagnostics'
import { useOpenlayerApi } from '@/orpc/client'
import type { OpenlayerApiClient } from '@/orpc/client'

import type { SessionDetailSession } from './useSessionDetailData'

/** Whether the composer keeps its text after an interrupt request. */
export type InterruptComposerOutcome = 'keep-composer' | 'clear-composer'

export type PendingInterruptIntent =
	| { kind: 'editor_interrupt_and_send' }
	| { kind: 'queued_send_now'; queuedMessageId: string }

async function requestInterruptAndSendAndAwaitSync({
	sessionId,
	text,
	sharedSubmission,
	request,
	confirmTx,
}: {
	sessionId: string
	text: string
	sharedSubmission?: ResponseEditorSubmission
	request: OpenlayerApiClient['sessions']['v2']['continue']
	confirmTx: (transactionId: string) => Promise<void>
}) {
	const response = await requestResponseContinuation({
		input: { sessionId, text, intent: 'interrupt_and_send' },
		request,
		sharedSubmission,
	})
	if (response.kind === 'queued' && !sharedSubmission) throw new Error('interrupt and send unexpectedly queued')
	await confirmTx(response.transactionId)
	return response
}

function clearLocalInterruptResponse(sessionId: string, editor: import('@tiptap/core').Editor | null | undefined) {
	const mode = getResponseEditorContentPort(editor)?.mode
	if (!mode || mode === 'local') editor?.commands.clearContent()
	useDraftsStore.getState().clearDraft(sessionId)
}

/**
 * `pendingInterruptIntent` state is owned by the page because it feeds
 * `isModalOpen`, which other hooks need before this one can run.
 */
export function useSessionSendControls({
	sessionId,
	session,
	sessionActions,
	continueEditorRef,
	jumpToBottom,
	runningSubAgents,
	pendingInterruptIntent,
	setPendingInterruptIntent,
}: {
	sessionId: string
	session: SessionDetailSession | undefined
	sessionActions: ReturnType<typeof useSessionActions>
	continueEditorRef: RefObject<RichTextEditorRef | null>
	jumpToBottom: () => void
	runningSubAgents: RunningSubAgent[]
	pendingInterruptIntent: PendingInterruptIntent | null
	setPendingInterruptIntent: Dispatch<SetStateAction<PendingInterruptIntent | null>>
}) {
	const { client } = useOpenlayerApi()
	const { confirmTx } = useSyncInternal()
	const confirmBeforeInterruptingSubAgents = useSettingsStore((s) => s.confirmBeforeInterruptingSubAgents)

	const [isSubmittingContinue, setIsSubmittingContinue] = useState(false)

	const handleSendQueuedMessageNowError = useCallback(
		(err: unknown) => {
			if (isDefinedError(err) && (err as { code?: string }).code === 'QUEUED_MESSAGE_SEND_FAILED') {
				toast.error('That message was already delivered')
			} else {
				toast.error('Could not send queued message')
			}
			logger.error(err instanceof Error ? err : new Error(String(err)), {
				error_type: 'send_queued_now_failed',
				sessionId,
			})
		},
		[sessionId],
	)
	const { mutate: sendQueuedMessageNow } = useOptimisticMutation(sessionActions.sendQueuedMessageNow, {
		onError: handleSendQueuedMessageNowError,
	})

	const requestInterruptAndSend = useCallback(
		({ text, sharedSubmission }: { text: string; sharedSubmission?: ResponseEditorSubmission }) =>
			requestInterruptAndSendAndAwaitSync({
				sessionId,
				text,
				request: client.sessions.v2.continue,
				sharedSubmission,
				confirmTx: confirmTx.sessions,
			}),
		[client.sessions.v2, confirmTx.sessions, sessionId],
	)
	const handleInterruptAndSendSuccess = useCallback(
		(_response: unknown, variables: { sharedSubmission?: ResponseEditorSubmission }) => {
			if (variables.sharedSubmission) return
			clearLocalInterruptResponse(sessionId, continueEditorRef.current?.editor)
		},
		[sessionId, continueEditorRef],
	)
	const handleInterruptAndSendError = useCallback(
		(err: unknown) => {
			toast.error('Could not interrupt and send')
			logger.error(err instanceof Error ? err : new Error(String(err)), {
				error_type: 'interrupt_and_send_failed',
				sessionId,
			})
		},
		[sessionId],
	)
	const { mutate: interruptAndSendMessage } = useMutation({
		mutationFn: requestInterruptAndSend,
		onSuccess: handleInterruptAndSendSuccess,
		onError: handleInterruptAndSendError,
	})

	const handleContinueSubmit = useCallback(
		async (params: {
			text: string
			sharedSubmission?: ResponseEditorSubmission
			model: ModelType
			permissionsMode: 'default' | 'accept_edits' | 'bypass' | 'auto'
		}) => {
			if (!session) return

			startSendScrollDiagnostic(session.id)
			setIsSubmittingContinue(true)
			const messageId = uuidv7()
			const eventId = uuidv7()
			recordSendScrollDiagnostic('before_optimistic_mutation')
			const transaction = sessionActions.continueV2({
				sessionId: session.id,
				messageId,
				eventId,
				text: params.text,
				intent: 'send',
				sharedSubmission: params.sharedSubmission,
			})
			recordSendScrollDiagnostic('after_optimistic_mutation')

			// Snap to the optimistically-inserted user message at the new tail. The optimistic row
			// is already in rootEvents (synchronous onMutate), so jumpToBottom's rAF retries land
			// on the just-inserted row.
			jumpToBottom()
			recordSendScrollDiagnostic('direct_jump_returned')

			void transaction.isPersisted.promise.finally(() => {
				recordSendScrollDiagnostic('optimistic_transaction_settled')
				setIsSubmittingContinue(false)
			})
		},
		[session, sessionActions, jumpToBottom],
	)

	const handleInterrupt = useCallback(async () => {
		if (!session) return

		const transaction = sessionActions.interruptSession({ sessionId: session.id })

		// No success toast: the optimistic update already shows the change.
		transaction.isPersisted.promise.catch((error) => {
			toast.error('Could not interrupt session')
			logger.error('Interrupt session error:', error)
		})
	}, [session, sessionActions])

	// Refs keep handleInterruptWithConfirmation stable; otherwise every agentGroups
	// change would recreate it and re-render ContinueSessionInput on every event.
	const runningSubAgentsRef = useRef(runningSubAgents)
	runningSubAgentsRef.current = runningSubAgents
	const confirmBeforeInterruptingSubAgentsRef = useRef(confirmBeforeInterruptingSubAgents)
	confirmBeforeInterruptingSubAgentsRef.current = confirmBeforeInterruptingSubAgents

	const handleInterruptWithConfirmation = useCallback(
		(message?: string): InterruptComposerOutcome => {
			if (message && runningSubAgentsRef.current.length > 0 && confirmBeforeInterruptingSubAgentsRef.current) {
				setPendingInterruptIntent({ kind: 'editor_interrupt_and_send' })
				return 'keep-composer'
			}
			if (message) {
				const port = getResponseEditorContentPort(continueEditorRef.current?.editor)
				interruptAndSendMessage({
					text: message,
					sharedSubmission: port?.mode === 'shared' ? port.beginSubmission() : undefined,
				})
				jumpToBottom()
				return 'keep-composer'
			}
			void handleInterrupt()
			return 'clear-composer'
		},
		[handleInterrupt, interruptAndSendMessage, jumpToBottom, setPendingInterruptIntent, continueEditorRef],
	)

	const handleSendNow = useCallback(
		(messageId: string) => {
			if (runningSubAgentsRef.current.length > 0 && confirmBeforeInterruptingSubAgentsRef.current) {
				setPendingInterruptIntent({ kind: 'queued_send_now', queuedMessageId: messageId })
				return
			}

			sendQueuedMessageNow({ sessionId, queuedMessageId: messageId })
		},
		[sendQueuedMessageNow, sessionId, setPendingInterruptIntent],
	)

	const handleInterruptConfirm = useCallback(() => {
		const intent = pendingInterruptIntent
		setPendingInterruptIntent(null)
		if (!intent) return

		if (intent.kind === 'queued_send_now') {
			sendQueuedMessageNow({ sessionId, queuedMessageId: intent.queuedMessageId })
			return
		}

		const editor = continueEditorRef.current?.editor
		const port = getResponseEditorContentPort(editor)
		if (port && (port.mode === 'denial' || port.mode === 'fork' || !editor?.isEditable)) return
		const message = port?.mode === 'shared' ? port.serialize() : editor?.getText().trim()
		if (!message) return
		interruptAndSendMessage({
			text: message,
			sharedSubmission: port?.mode === 'shared' ? port.beginSubmission() : undefined,
		})
		jumpToBottom()
	}, [
		interruptAndSendMessage,
		jumpToBottom,
		pendingInterruptIntent,
		sendQueuedMessageNow,
		sessionId,
		setPendingInterruptIntent,
		continueEditorRef,
	])

	const handleInterruptCancel = useCallback(() => {
		setPendingInterruptIntent(null)
	}, [setPendingInterruptIntent])

	return {
		isSubmittingContinue,
		handleContinueSubmit,
		handleInterrupt,
		handleInterruptWithConfirmation,
		handleInterruptConfirm,
		handleInterruptCancel,
		handleSendNow,
	}
}
