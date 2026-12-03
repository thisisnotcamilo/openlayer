export function canReassignTaskOwner(isOwner: boolean, administers: boolean): boolean {
	return isOwner || administers
}
