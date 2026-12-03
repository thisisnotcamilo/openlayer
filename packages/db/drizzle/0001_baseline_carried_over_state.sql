-- Custom SQL migration file, put your code below! --
-- The state 0000_baseline cannot express, carried over from the squashed history so a fresh database
-- matches the servers that ran it.
-- A server that never stored settings read them as these values; the column defaults differ, so they are named.
INSERT INTO organization_settings (experimental_subagents_enabled, haiku_research_subagents_enabled, multiplayer_prompting_enabled)
VALUES (false, false, false)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The schema declares approvals.user_id not null, but the squashed history never added the constraint.
ALTER TABLE "approvals" ALTER COLUMN "user_id" DROP NOT NULL;
--> statement-breakpoint
-- Postgres kept these not-null constraint names when the squashed history renamed their columns.
ALTER TABLE "online_hosts" RENAME CONSTRAINT "online_hosts_host_id_not_null" TO "online_hosts_host_key_not_null";
--> statement-breakpoint
ALTER TABLE "sessions" RENAME CONSTRAINT "sessions_host_id_not_null" TO "sessions_host_not_null";
