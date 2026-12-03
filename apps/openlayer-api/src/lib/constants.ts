// Text artifacts live in Postgres next to operational queries, so the cap stays below the 50 MB binary limit.
export const MAX_TEXT_CONTENT_BYTES = 10 * 1024 * 1024

export const MAX_CODELAYER_STATE_BYTES = 50 * 1024 * 1024
