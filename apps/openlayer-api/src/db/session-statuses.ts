import { DAEMON_ACTIVE_SESSION_STATUSES, type SessionStatus } from '@openlayer/db/tables/sessions'

export const ACTIVE_SESSION_STATUSES: SessionStatus[] = [...DAEMON_ACTIVE_SESSION_STATUSES]

const ACTIVE_SESSION_STATUS_SET = new Set<string>(ACTIVE_SESSION_STATUSES)

export const isSessionActive = (status: SessionStatus): boolean => ACTIVE_SESSION_STATUS_SET.has(status)
