import { normalizeSubpath } from './normalize-subpath'

export function buildS3Key(taskId: string, subpath: string): string {
	return `${taskId}/${normalizeSubpath(subpath)}`
}
