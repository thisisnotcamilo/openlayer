-- Custom SQL migration file, put your code below! --
-- 0001_baseline_carried_over_state kept approvals.user_id nullable to match the servers; the snapshot already
-- declares it not null, so drizzle-kit sees no diff to generate. Rows written before the column was required
-- take the session's creator, or the resource owner when the session is gone.
UPDATE "approvals" AS a
SET "user_id" = COALESCE((SELECT s."created_by" FROM "sessions" AS s WHERE s."id" = a."session_id"), a."resource_owner_user_id")
WHERE a."user_id" IS NULL;--> statement-breakpoint
ALTER TABLE "approvals" ALTER COLUMN "user_id" SET NOT NULL;
