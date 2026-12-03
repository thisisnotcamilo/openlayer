# Collaboration milestone backfill runbook

This command recovers `user_settings.first_inbound_comment_received_at` from persisted cross-user comments on design discussions, PRDs, TDDs, and structure outlines. It includes comments and artifacts that were later resolved, deleted, or soft-deleted. Hard-deleted comments or artifacts cannot be reconstructed.

## Release hold

Run and verify this backfill in every target environment before releasing Phase 2's collaboration onboarding UI. Do not use the email-campaign flag as a UI rollout gate.

## Preview

Preview is the default and does not change rows:

```bash
bun --bun apps/openlayer-api/scripts/backfill-collaboration-milestones.ts
```

Review `ownersChecked`, `ownersWithQualifyingFeedback`, `settingsRowsChanged` (always zero in preview), and `failed` without exposing comment bodies or credentials.

## Apply and verify

```bash
bun --bun apps/openlayer-api/scripts/backfill-collaboration-milestones.ts --apply
```

Apply performs null-only writes using each owner's earliest qualifying persisted comment timestamp, then scans again. The command exits nonzero if any recoverable owner still lacks the timestamp. Existing timestamps and unrelated settings remain unchanged.

## Rerun and failure recovery

The operation pages owners in a stable order, is safe to interrupt, and is safe to rerun. A successful rerun after apply reports zero changed rows. If a page fails, correct the database or stored metadata problem and rerun; already completed owners remain unchanged. A concurrent live comment writer wins its null-guarded race and its timestamp is preserved.

Do not run against shared or production data without explicit authorization. Record the preview summary, apply summary, rerun summary, and successful completeness verification as release evidence.
