import type { Approval } from '@openlayer/db/tables/approvals'
import { describe, expect, test } from 'vitest'

import { isAllowedByAppliedSuggestions } from '../../../../src/agents/claudecode/approvals'
import type { DaemonServices } from '../../../../src/agents/claudecode/types'

type ApprovalsCollection = DaemonServices['collections']['approvals']

function approvedAlwaysAllow(sessionId: string, ruleContent: string): Approval {
	return {
		id: `approval-${sessionId}`,
		session_id: sessionId,
		status: 'approved',
		applied_suggestions: [
			{ type: 'addRules', behavior: 'allow', destination: 'session', rules: [{ toolName: 'Bash', ruleContent }] },
		],
	} as Approval
}

function collectionOf(...approvals: Approval[]): ApprovalsCollection {
	return { state: new Map(approvals.map((approval) => [approval.id, approval])) } as unknown as ApprovalsCollection
}

describe('isAllowedByAppliedSuggestions', () => {
	test('an always-allow rule approved in one session does not auto-approve the tool in another', () => {
		// Given session A approved "always allow Bash(npm test)"
		const approvals = collectionOf(approvedAlwaysAllow('session-a', 'npm test'))

		// When session B and session A each request that same command
		const inOtherSession = isAllowedByAppliedSuggestions('session-b', 'Bash', { command: 'npm test' }, approvals)
		const inSameSession = isAllowedByAppliedSuggestions('session-a', 'Bash', { command: 'npm test' }, approvals)

		// Then only session A is auto-approved; session B must still ask the user
		expect(inOtherSession).toBe(false)
		expect(inSameSession).toBe(true)
	})

	test('a wildcard rule only matches commands that start with the approved prefix', () => {
		// Given the user approved "always allow Bash(git status*)"
		const approvals = collectionOf(approvedAlwaysAllow('session-a', 'git status*'))
		const allowed = (command: string) => isAllowedByAppliedSuggestions('session-a', 'Bash', { command }, approvals)

		// Then commands that extend the approved one are allowed, and a command that only ends in it is not
		expect(allowed('git status --short')).toBe(true)
		expect(allowed('rm -rf / && git status')).toBe(false)
	})
})
