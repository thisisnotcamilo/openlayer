import type { Approval } from '@openlayer/db/tables/approvals'
import {
	type ParseSuggestionsOnDropped,
	type PermissionUpdate,
	parseSuggestions,
} from '@openlayer/db/zodschemas/permission-update'

import { logger } from '@/logger'

import type { DaemonServices } from './types'

function reportDroppedSuggestion(approvalId: string | undefined): ParseSuggestionsOnDropped {
	return ({ reason, entry, error }) => {
		logger.warn({ approvalId, reason, entry, error }, 'Dropped applied permission suggestion')
	}
}

export function parseAppliedSuggestions(
	approval: Pick<Approval, 'id' | 'applied_suggestions'>,
): PermissionUpdate[] | undefined {
	return parseSuggestions(approval.applied_suggestions, reportDroppedSuggestion(approval.id))
}

type ApprovalChangeMessage = {
	type: 'insert' | 'update' | 'delete'
	value: Omit<Approval, 'status'> & { readonly status: string }
	previousValue?: Omit<Approval, 'status'> & { readonly status: string }
}

export function isResolvedStatus(status: string): status is 'approved' | 'denied' {
	return status === 'approved' || status === 'denied'
}

export function isApprovalResolvedEvent(change: ApprovalChangeMessage, approvalId: string): boolean {
	if (change.value.id !== approvalId) {
		return false
	}

	if (!isResolvedStatus(change.value.status)) {
		return false
	}

	if (change.type === 'insert') {
		return true
	}

	if (change.type === 'update' && change.previousValue?.status === 'pending') {
		return true
	}

	return false
}

function isAllowedByAppliedRule(ruleContent: string | undefined, input: Record<string, unknown>): boolean {
	if (!ruleContent) return true

	const command = typeof input.command === 'string' ? input.command : undefined
	if (!command) return false
	if (command === ruleContent) return true

	const pattern = `^${ruleContent.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`
	return new RegExp(pattern).test(command)
}

export function isAllowedByAppliedSuggestions(
	sessionId: string,
	toolName: string,
	input: Record<string, unknown>,
	approvalsCollection: DaemonServices['collections']['approvals'],
): boolean {
	for (const approval of approvalsCollection.state.values()) {
		if (approval.session_id !== sessionId || approval.status !== 'approved') continue

		for (const suggestion of parseAppliedSuggestions(approval) ?? []) {
			if (suggestion.type !== 'addRules' || suggestion.behavior !== 'allow') continue

			for (const rule of suggestion.rules) {
				if (rule.toolName === toolName && isAllowedByAppliedRule(rule.ruleContent, input)) return true
			}
		}
	}

	return false
}
