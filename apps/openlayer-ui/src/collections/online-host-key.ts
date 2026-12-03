import type { OnlineHost } from '@openlayer/db/tables/online-hosts'

export function getOnlineHostKey(host: Pick<OnlineHost, 'host_id' | 'user_id'>): string {
	return JSON.stringify([host.host_id, host.user_id])
}
