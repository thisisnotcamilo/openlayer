#!/usr/bin/env bash
# Captures every session in the local dev DB as a transcript parity fixture: its events, its
# approvals, and its task's artifacts. Real task data, so it stays out of git (ADR-12).
# Usage: capture-sessions.sh [OUT_DIR]
# Default OUT_DIR: ${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}/transcripts.
# Set OPENLAYER_TUI_PG_CONTAINER to read a devstack's Postgres container instead of this
# checkout's compose service.
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../../.." && pwd)"
out="${1:-${OPENLAYER_TUI_CORPUS:-$HOME/.openlayer/tui-corpus}/transcripts}/fixtures"

psql() {
	if [[ -n "${OPENLAYER_TUI_PG_CONTAINER:-}" ]]; then
		docker exec "$OPENLAYER_TUI_PG_CONTAINER" psql -U postgres electric -Atq "$@"
	else
		(cd "$repo_root" && docker compose exec -T postgres psql -U postgres electric -Atq "$@")
	fi
}

umask 077
mkdir -p "$out"
count=0
while read -r id; do
	[[ "$id" =~ ^[0-9a-f-]{36}$ ]] || { echo "unexpected session id: $id" >&2; exit 1; }
	# Events in id order: UUIDv7 ids follow insertion, the order a shape delivers rows in.
	psql -c "select json_build_object(
		'events', coalesce((select json_agg(json_build_object(
			'id', e.id, 'session_id', e.session_id, 'event_type', e.event_type, 'role', e.role,
			'content', e.content, 'tool_call_id', e.tool_call_id, 'tool_name', e.tool_name,
			'tool_input_json', e.tool_input_json, 'parent_tool_use_id', e.parent_tool_use_id,
			'tool_result_for_id', e.tool_result_for_id, 'tool_result_content', e.tool_result_content,
			'approval_id', e.approval_id, 'user_id', e.user_id, 'user_name', e.user_name,
			'created_at', e.created_at) order by e.id)
			from conversation_events e where e.session_id = '$id'), '[]'),
		'approvals', coalesce((select json_agg(json_build_object(
			'id', a.id, 'tool_use_id', a.tool_use_id, 'status', a.status, 'created_at', a.created_at)
			order by a.id) from approvals a where a.session_id = '$id'), '[]'),
		'artifacts', coalesce((select json_agg(json_build_object(
			'id', r.id, 'file_name', r.file_name, 'is_deleted', r.is_deleted,
			'last_updated_at', r.last_updated_at) order by r.id)
			from artifacts r join sessions s on s.task_id = r.task_id where s.id = '$id'), '[]'))" \
		>"$out/$id.json" </dev/null
	count=$((count + 1))
done < <(psql -c "select id from sessions order by id")
echo "captured $count sessions into $out"
