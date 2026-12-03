export function activityMinute(timestamp: bigint | number): number {
	return Math.floor(Number(timestamp) / 60_000)
}

type SessionActivityTimestamps = {
	last_activity_at: bigint | number
	created_at: bigint | number
}

export function compareSessionsByActivityMinute(a: SessionActivityTimestamps, b: SessionActivityTimestamps): number {
	const activityDifference = activityMinute(b.last_activity_at) - activityMinute(a.last_activity_at)
	if (activityDifference !== 0) return activityDifference

	const createdDifference = Number(b.created_at) - Number(a.created_at)
	if (createdDifference !== 0) return createdDifference

	return 0
}

const ACTIVITY_BUCKET_MS = 15_000

/** Rows active within the same 15-second bucket keep creation order, so parallel work does not reshuffle the list. */
export function byRecentActivityBucket<Row extends { created_at: bigint | number | null }>(
	activityOf: (row: Row) => bigint | number | null | undefined,
): (a: Row, b: Row) => number {
	return (a, b) => {
		const bucketA = Math.floor(Number(activityOf(a)) / ACTIVITY_BUCKET_MS)
		const bucketB = Math.floor(Number(activityOf(b)) / ACTIVITY_BUCKET_MS)
		if (bucketB !== bucketA) return bucketB - bucketA
		return Number(b.created_at) - Number(a.created_at)
	}
}
