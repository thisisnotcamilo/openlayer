CREATE TYPE "public"."artifact_public_permission" AS ENUM('off', 'view', 'comment');--> statement-breakpoint
CREATE TYPE "public"."github_account_type" AS ENUM('Organization', 'User');--> statement-breakpoint
CREATE TYPE "public"."github_installation_status" AS ENUM('active', 'unclaimed', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."github_repository_selection" AS ENUM('all', 'selected');--> statement-breakpoint
CREATE TYPE "public"."online_host_distribution" AS ENUM('cli', 'desktop');--> statement-breakpoint
CREATE TYPE "public"."online_host_status" AS ENUM('online', 'offline');--> statement-breakpoint
CREATE TYPE "public"."online_host_update_state" AS ENUM('requested', 'installing', 'failed');--> statement-breakpoint
CREATE TABLE "acl_operations_log" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"acl_type" text NOT NULL,
	"acl_entry_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"target_user_id" text,
	"operation" text NOT NULL,
	"performed_by" text NOT NULL,
	"permission_level_before" text,
	"permission_level_after" text,
	"resource_owner_user_id" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_command_discovery_requests" (
	"host_id" text NOT NULL,
	"user_id" text NOT NULL,
	"agent" text DEFAULT 'claude' NOT NULL,
	"workspace_path" text NOT NULL,
	"requested_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "agent_command_discovery_requests_pk" PRIMARY KEY("host_id","user_id","agent")
);
--> statement-breakpoint
CREATE TABLE "agent_slash_commands" (
	"user_id" text NOT NULL,
	"host_id" text NOT NULL,
	"agent" text DEFAULT 'claude' NOT NULL,
	"workspace_path" text NOT NULL,
	"commands" jsonb NOT NULL,
	"skills" jsonb NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "agent_slash_commands_pk" PRIMARY KEY("user_id","host_id","agent","workspace_path")
);
--> statement-breakpoint
CREATE TABLE "anonymous_artifact_commenters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"artifact_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"secret_digest" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"host_id" uuid NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"task_id" uuid,
	"tool_use_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"approved_by_user_id" text,
	"responded_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"tool_name" text,
	"tool_input" jsonb,
	"agent_id" text,
	"suggestions" jsonb,
	"applied_suggestions" jsonb,
	"comment" text
);
--> statement-breakpoint
CREATE TABLE "artifact_comments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"created_by_user_id" text,
	"anonymous_author_id" uuid,
	"anonymous_guest_name" text,
	"created_via_public_share" boolean DEFAULT false NOT NULL,
	"reply_to_comment_id" uuid,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"content_text" text NOT NULL,
	"content_json" jsonb,
	"artifact_id" uuid NOT NULL,
	"created_at_artifact_version_id" uuid,
	"commented_upon_block_text" text,
	"previous_block_text" text,
	"next_block_text" text,
	"anchor_json" jsonb,
	"kind" text DEFAULT 'comment' NOT NULL,
	"is_resolved" boolean DEFAULT false NOT NULL,
	"resolved_by_user_id" text,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"created_by_agent" boolean DEFAULT false NOT NULL,
	CONSTRAINT "artifact_comments_exactly_one_author_check" CHECK ((("artifact_comments"."created_by_user_id" IS NOT NULL AND "artifact_comments"."anonymous_author_id" IS NULL AND "artifact_comments"."anonymous_guest_name" IS NULL) OR ("artifact_comments"."created_by_user_id" IS NULL AND "artifact_comments"."anonymous_author_id" IS NOT NULL AND "artifact_comments"."anonymous_guest_name" IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "artifact_operations_log" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"artifact_id" uuid NOT NULL,
	"session_id" uuid,
	"task_id" uuid,
	"task_slug" text,
	"resource_owner_user_id" text NOT NULL,
	"created_by" text NOT NULL,
	"operation_type" text NOT NULL,
	"operation_contents" jsonb NOT NULL,
	"version_created" boolean DEFAULT false,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "artifact_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"artifact_id" uuid NOT NULL,
	"task_id" uuid,
	"task_slug" text,
	"resource_owner_user_id" text NOT NULL,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"version_number" integer NOT NULL,
	CONSTRAINT "artifact_versions_artifact_version_unique" UNIQUE("artifact_id","version_number")
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid,
	"task_slug" text,
	"resource_owner_user_id" text NOT NULL,
	"file_name" text NOT NULL,
	"content" text NOT NULL,
	"content_hash" text NOT NULL,
	"frontmatter" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"last_updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"share_key" text,
	"shared_by" text,
	"share_enabled" boolean DEFAULT false NOT NULL,
	"public_permission" "artifact_public_permission" DEFAULT 'off' NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"storage_type" text DEFAULT 'postgres' NOT NULL,
	"s3_key" text,
	"content_type" text,
	"file_size_bytes" bigint,
	CONSTRAINT "artifacts_share_key_unique" UNIQUE("share_key"),
	CONSTRAINT "artifacts_task_file_unique" UNIQUE("task_id","file_name")
);
--> statement-breakpoint
CREATE TABLE "auth_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"event" text NOT NULL,
	"user_id" text,
	"credential_id" uuid,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "codelayer_agent_state" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"task_id" uuid,
	"state" jsonb NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "codelayer_agent_state_session_id_unique" UNIQUE("session_id")
);
--> statement-breakpoint
CREATE TABLE "codelayer_agent_state_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"task_id" uuid,
	"run_index" integer NOT NULL,
	"root_user_event_id" uuid,
	"copied_from_snapshot_id" uuid,
	"state" jsonb,
	"tombstoned_at" bigint,
	"tombstone_reason" text,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commit_watch_watermarks" (
	"user_id" text NOT NULL,
	"host_id" text NOT NULL,
	"repo_directory" text NOT NULL,
	"last_seen_sha" text,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "commit_watch_watermarks_unique" UNIQUE("user_id","host_id","repo_directory")
);
--> statement-breakpoint
CREATE TABLE "commits" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid,
	"task_id" uuid,
	"resource_owner_user_id" text NOT NULL,
	"commit_sha" text NOT NULL,
	"parent_shas" jsonb,
	"branch" text,
	"repo_remote_url" text,
	"repo_full_name" text,
	"repo_directory" text,
	"subject" text NOT NULL,
	"body" text,
	"author_name" text,
	"author_email" text,
	"authored_at" bigint,
	"committed_at" bigint NOT NULL,
	"additions" integer DEFAULT 0 NOT NULL,
	"deletions" integer DEFAULT 0 NOT NULL,
	"files_changed" integer DEFAULT 0 NOT NULL,
	"file_stats" jsonb,
	"co_authored_by_agent" boolean DEFAULT false NOT NULL,
	"coding_agent" text,
	"capture_algorithm_version" integer NOT NULL,
	"change_id" text,
	"is_primary_branch" boolean,
	"author_matches_daemon_user" boolean,
	"attribution_method" text,
	"ai_confidence" double precision,
	"ai_attributed_lines" integer,
	"attribution_algorithm_version" integer,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversation_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"coding_agent_event_id" text,
	"session_id" uuid NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"task_id" uuid,
	"coding_agent_session_id" text,
	"event_type" text NOT NULL,
	"role" text NOT NULL,
	"content" text,
	"tool_call_id" text,
	"tool_name" text,
	"tool_input_json" jsonb,
	"parent_tool_use_id" text,
	"tool_result_for_id" text,
	"tool_result_content" text,
	"approval_status" text,
	"approval_id" uuid,
	"user_id" text,
	"user_name" text,
	"next_step_suggestion" jsonb,
	"input_tokens" integer,
	"output_tokens" integer,
	"run_index" integer,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credentials" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" text NOT NULL,
	"secret_sha256" "bytea" NOT NULL,
	"user_id" text NOT NULL,
	"host_id" text,
	"client_kind" text,
	"name" text,
	"minted_by_credential_id" uuid,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"expires_at" bigint,
	"idle_expires_at" bigint,
	"last_used_at" bigint,
	"consumed_at" bigint,
	"revoked_at" bigint,
	"revoked_reason" text,
	CONSTRAINT "credentials_kind_check" CHECK ("credentials"."kind" IN ('session', 'personal_access_token', 'daemon', 'launch')),
	CONSTRAINT "credentials_session_client_check" CHECK (("credentials"."kind" = 'session') = ("credentials"."client_kind" IS NOT NULL)),
	CONSTRAINT "credentials_daemon_host_check" CHECK (("credentials"."kind" = 'daemon') = ("credentials"."host_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "diff_comments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"task_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"reply_to_comment_id" uuid,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"content_text" text NOT NULL,
	"content_json" jsonb,
	"anchor_json" jsonb,
	"is_resolved" boolean DEFAULT false NOT NULL,
	"resolved_by_user_id" text,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"created_by_agent" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fold_session_events" (
	"session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"event_id" text NOT NULL,
	"ts" bigint NOT NULL,
	"event" jsonb NOT NULL,
	CONSTRAINT "fold_session_events_session_id_seq_pk" PRIMARY KEY("session_id","seq"),
	CONSTRAINT "fold_session_events_session_id_event_id_unique" UNIQUE("session_id","event_id"),
	CONSTRAINT "fold_session_events_relational_envelope_check" CHECK ("fold_session_events"."event" @> jsonb_build_object('seq', "fold_session_events"."seq", 'eventId', "fold_session_events"."event_id", 'ts', "fold_session_events"."ts"))
);
--> statement-breakpoint
CREATE TABLE "github_integration_install_states" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"state_token_hash" text NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"repair_connection_id" uuid,
	"expires_at" bigint NOT NULL,
	"consumed_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "github_integration_install_states_state_token_hash_unique" UNIQUE("state_token_hash")
);
--> statement-breakpoint
CREATE TABLE "github_integration_repositories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"integration_id" uuid NOT NULL,
	"github_repository_id" text NOT NULL,
	"owner_login" text NOT NULL,
	"repository_name" text NOT NULL,
	"full_name" text NOT NULL,
	"private" boolean NOT NULL,
	"default_branch" text NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "github_integrations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"installation_id" text NOT NULL,
	"account_id" text NOT NULL,
	"account_login" text NOT NULL,
	"account_type" "github_account_type" NOT NULL,
	"access_token" text,
	"token_expires_at" bigint,
	"token_generation" bigint DEFAULT 0 NOT NULL,
	"repository_selection" "github_repository_selection" NOT NULL,
	"permissions" jsonb NOT NULL,
	"installation_status" "github_installation_status" NOT NULL,
	"suspended_at" bigint,
	"suspended_by_id" text,
	"suspended_by_login" text,
	"needs_reauth" boolean DEFAULT false NOT NULL,
	"connected_by_user_id" text,
	"last_reconciled_at" bigint NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "github_integrations_claim_fields_check" CHECK (("github_integrations"."installation_status" = 'unclaimed' AND "github_integrations"."connected_by_user_id" IS NULL) OR ("github_integrations"."installation_status" = 'active' AND "github_integrations"."connected_by_user_id" IS NOT NULL) OR ("github_integrations"."installation_status" = 'suspended'))
);
--> statement-breakpoint
CREATE TABLE "host_aliases" (
	"host_id" text NOT NULL,
	"user_id" text NOT NULL,
	"display_name" text NOT NULL,
	CONSTRAINT "host_aliases_unique" UNIQUE("host_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "linear_integration_install_states" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"state_token_hash" text NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"return_client" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"consumed_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "linear_integration_install_states_state_token_hash_unique" UNIQUE("state_token_hash")
);
--> statement-breakpoint
CREATE TABLE "linear_integrations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"linear_organization_id" text,
	"access_token" text NOT NULL,
	"refresh_token" text NOT NULL,
	"token_expires_at" bigint NOT NULL,
	"scopes" text NOT NULL,
	"connected_by" text NOT NULL,
	"needs_reauth" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "linear_integrations_singleton_unique" UNIQUE("singleton"),
	CONSTRAINT "linear_integrations_singleton_check" CHECK ("linear_integrations"."singleton")
);
--> statement-breakpoint
CREATE TABLE "online_hosts" (
	"host_id" text NOT NULL,
	"user_id" text NOT NULL,
	"host_name" text,
	"status" "online_host_status" DEFAULT 'online' NOT NULL,
	"daemon_version" text,
	"reports_repositories" boolean,
	"capabilities" text[],
	"supported_models" jsonb,
	"distribution" "online_host_distribution",
	"can_self_update" boolean,
	"ephemeral" boolean DEFAULT false NOT NULL,
	"update_requested_version" text,
	"update_state" "online_host_update_state",
	"update_error" text,
	"machine" jsonb,
	"stats" jsonb,
	"coding_agent_usage_limits" jsonb,
	"last_seen" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "online_hosts_pk" PRIMARY KEY("host_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "organization_memberships" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"invited_by_user_id" text,
	"invitation_expires_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "organization_memberships_role_check" CHECK ("organization_memberships"."role" IN ('admin', 'member')),
	CONSTRAINT "organization_memberships_status_check" CHECK ("organization_memberships"."status" IN ('invited', 'active', 'inactive')),
	CONSTRAINT "organization_memberships_invitation_check" CHECK (("organization_memberships"."status" = 'invited') = ("organization_memberships"."invitation_expires_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "organization_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"default_task_share_level" text DEFAULT 'read' NOT NULL,
	"experimental_subagents_enabled" boolean DEFAULT true NOT NULL,
	"haiku_research_subagents_enabled" boolean DEFAULT true NOT NULL,
	"linear_integration_enabled" boolean DEFAULT false NOT NULL,
	"slack_integration_enabled" boolean DEFAULT false NOT NULL,
	"github_integration_enabled" boolean DEFAULT false NOT NULL,
	"multiplayer_prompting_enabled" boolean DEFAULT true NOT NULL,
	"enable_creating_publicly_shareable_links" boolean DEFAULT true NOT NULL,
	"commit_tracking_enabled" boolean DEFAULT false NOT NULL,
	"pr_tracking_enabled" boolean DEFAULT false NOT NULL,
	"advanced_metrics_visible_to_all_members" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "organization_settings_singleton_check" CHECK ("organization_settings"."id"),
	CONSTRAINT "organization_settings_default_task_share_level_check" CHECK ("organization_settings"."default_task_share_level" IN ('read', 'edit'))
);
--> statement-breakpoint
CREATE TABLE "project" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"private" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"repositories" jsonb NOT NULL,
	"archived" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_login_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" text NOT NULL,
	"host_id" text NOT NULL,
	"provider" text NOT NULL,
	"method" text DEFAULT 'device' NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"url" text,
	"user_code" text,
	"submitted_code" text,
	"error" text,
	"account_label" text,
	"expires_at" bigint NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "provider_login_requests_provider_check" CHECK ("provider_login_requests"."provider" in ('claude', 'codex', 'xai')),
	CONSTRAINT "provider_login_requests_method_check" CHECK ("provider_login_requests"."method" in ('browser', 'device')),
	CONSTRAINT "provider_login_requests_status_check" CHECK ("provider_login_requests"."status" in ('requested', 'awaiting_approval', 'succeeded', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "public_comment_undo_authorizations" (
	"comment_id" uuid PRIMARY KEY NOT NULL,
	"token_digest" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_request_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"repo_full_name" text NOT NULL,
	"number" integer NOT NULL,
	"session_id" uuid NOT NULL,
	"task_id" uuid,
	"user_id" text,
	"tier" text NOT NULL,
	"linked_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid,
	"session_id" uuid,
	"resource_owner_user_id" text,
	"attribution_method" text,
	"author_github_login" text,
	"author_github_id" text,
	"author_is_bot" boolean DEFAULT false NOT NULL,
	"repo_full_name" text NOT NULL,
	"number" integer NOT NULL,
	"github_node_id" text,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"state" text NOT NULL,
	"is_draft" boolean DEFAULT false NOT NULL,
	"head_ref" text NOT NULL,
	"base_ref" text,
	"head_sha" text,
	"mergeable" boolean,
	"review_decision" text,
	"unresolved_thread_count" integer,
	"resolved_thread_count" integer,
	"changes_requested_reviews" jsonb,
	"merge_state" jsonb,
	"opened_at" bigint,
	"merged_at" bigint,
	"merged_by_github_login" text,
	"closed_at" bigint,
	"source" text DEFAULT 'daemon' NOT NULL,
	"capture_version" integer DEFAULT 1 NOT NULL,
	"last_checked_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "queued_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid NOT NULL,
	"task_id" uuid,
	"resource_owner_user_id" text NOT NULL,
	"user_id" text,
	"author_display_name" text,
	"multiplayer_prompting_active" boolean,
	"content" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"deliver_on_interrupt" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repository_locations_for_user_for_host" (
	"user_id" text NOT NULL,
	"host_id" text NOT NULL,
	"repository_identity" text NOT NULL,
	"source_path" text,
	"source_kind" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "repository_locations_for_user_for_host_pk" PRIMARY KEY("user_id","host_id","repository_identity"),
	CONSTRAINT "repository_locations_source_kind_check" CHECK ("repository_locations_for_user_for_host"."source_kind" in ('filesystem', 'managed_clone')),
	CONSTRAINT "repository_locations_source_path_check" CHECK (("repository_locations_for_user_for_host"."source_kind" = 'filesystem' and "repository_locations_for_user_for_host"."source_path" is not null and length("repository_locations_for_user_for_host"."source_path") > 0) or ("repository_locations_for_user_for_host"."source_kind" = 'managed_clone' and "repository_locations_for_user_for_host"."source_path" is null))
);
--> statement-breakpoint
CREATE TABLE "session_repositories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid NOT NULL,
	"task_id" uuid,
	"host_id" text NOT NULL,
	"local_path" text NOT NULL,
	"remote_url" text,
	"repo_full_name" text,
	"branch" text,
	"is_head" boolean DEFAULT true NOT NULL,
	"first_seen_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"last_seen_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "session_repositories_session_path_branch_key" UNIQUE NULLS NOT DISTINCT("session_id","local_path","branch")
);
--> statement-breakpoint
CREATE TABLE "session_usage_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"session_id" uuid NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"session_creator_user_id" text NOT NULL,
	"task_id" uuid,
	"coding_agent" text NOT NULL,
	"source" text NOT NULL,
	"report_key" text NOT NULL,
	"model" text NOT NULL,
	"tokens" jsonb NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_creation_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision,
	"occurred_at" bigint NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "session_usage_events_report_model_unique" UNIQUE("session_id","report_key","model")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid,
	"forked_from_session_id" uuid,
	"handoff_source_session_id" uuid,
	"created_by" text NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"coding_agent" text DEFAULT 'claude' NOT NULL,
	"coding_agent_session_id" text,
	"host_id" text NOT NULL,
	"working_directory" text NOT NULL,
	"model" text,
	"resolved_model" text,
	"provider" text,
	"effort" text,
	"fast_mode" boolean DEFAULT false NOT NULL,
	"title" text,
	"summary" text,
	"status" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"last_activity_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"num_events" integer DEFAULT 0 NOT NULL,
	"context_window_tokens" integer DEFAULT 0,
	"context_window_limit" integer DEFAULT 168000,
	"is_compacting" boolean DEFAULT false NOT NULL,
	"total_cost_usd" real,
	"model_usage" jsonb,
	"applied_usage_report_keys" jsonb,
	"error_message" text,
	"error_reason" text,
	"permissions_mode" text DEFAULT 'default' NOT NULL,
	"multiplayer_prompting_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"multiplayer_prompting_started_at" bigint,
	"multiplayer_prompting_expires_at" bigint,
	"archived" boolean DEFAULT false NOT NULL,
	"fork_data" jsonb,
	"workflow_type" text,
	"prompt" text,
	"labels" jsonb DEFAULT '[]'::jsonb,
	"next_step_suggestions" jsonb,
	"structured_summary" jsonb
);
--> statement-breakpoint
CREATE TABLE "slack_integration_install_states" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"state_token_hash" text NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"expires_at" bigint NOT NULL,
	"consumed_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "slack_integration_install_states_state_token_hash_unique" UNIQUE("state_token_hash")
);
--> statement-breakpoint
CREATE TABLE "slack_integrations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"bot_access_token" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"scopes" text NOT NULL,
	"slack_team_id" text,
	"slack_team_name" text,
	"app_id" text,
	"connected_by_user_id" text NOT NULL,
	"needs_reauth" boolean DEFAULT false NOT NULL,
	"last_error_code" text,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "slack_integrations_singleton_unique" UNIQUE("singleton"),
	CONSTRAINT "slack_integrations_singleton_check" CHECK ("slack_integrations"."singleton")
);
--> statement-breakpoint
CREATE TABLE "slack_notification_automations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"channel_id" text NOT NULL,
	"channel_name" text,
	"channel_is_private" boolean DEFAULT false NOT NULL,
	"event_types" text[] NOT NULL,
	"owner_user_ids" text[],
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slack_notification_threads" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"automation_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"root_thread_ts" text,
	"root_message_ts" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error_code" text,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "slack_notification_threads_automation_channel_task_unique" UNIQUE("automation_id","channel_id","task_id")
);
--> statement-breakpoint
CREATE TABLE "task_launches" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"first_session_id" uuid NOT NULL,
	"launch_transaction_id" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "task_launches_first_session_id_unique" UNIQUE("first_session_id")
);
--> statement-breakpoint
CREATE TABLE "task_organization_acl" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"permission_level" text NOT NULL,
	"granted_by" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "task_organization_acl_unique" UNIQUE("task_id")
);
--> statement-breakpoint
CREATE TABLE "task_user_acl" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"subject_user_id" text NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"permission_level" text NOT NULL,
	"granted_by" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "task_user_acl_unique" UNIQUE("subject_user_id","task_id")
);
--> statement-breakpoint
CREATE TABLE "task_user_settings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"working_directory" text,
	"host_id" text,
	"workspace_base_directory" text,
	"workspace_materialized_at" bigint,
	"auto_advance_questions_to_research" boolean DEFAULT true NOT NULL,
	"auto_advance_research_to_design" boolean DEFAULT false NOT NULL,
	"auto_advance_plan_to_worktree" boolean DEFAULT false NOT NULL,
	"auto_advance_worktree_to_implementation" boolean DEFAULT false NOT NULL,
	"auto_advance_implementation_to_pr" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "task_user_settings_unique" UNIQUE("user_id","task_id")
);
--> statement-breakpoint
CREATE TABLE "task_workspace_setup_for_host" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"task_id" uuid NOT NULL,
	"host_id" text NOT NULL,
	"status" text DEFAULT 'setup_requested' NOT NULL,
	"resolved_workspace_spec" jsonb,
	"workspace_setup_state" jsonb NOT NULL,
	"error" jsonb,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "task_workspace_setup_for_host_unique" UNIQUE("task_id","host_id"),
	CONSTRAINT "task_workspace_setup_for_host_status_check" CHECK ("task_workspace_setup_for_host"."status" in ('setup_requested', 'preflight', 'worktree', 'copy_globs', 'setup_command', 'done'))
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid,
	"workspace_id" uuid,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"created_by" text NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"name" text NOT NULL,
	"slug" text,
	"default_working_directory" text,
	"external_task_id" text,
	"archived" boolean DEFAULT false NOT NULL,
	"is_draft" boolean DEFAULT false NOT NULL,
	"setup_status" text,
	"setup_details" text,
	"ticket_id" text,
	"ticket_url" text,
	"ticket_description" text,
	"ticket_provider" text,
	"github_connection_id" uuid,
	"ticket_repository_id" text,
	"ticket_repository_full_name" text,
	"workflow_type" text DEFAULT 'rpi' NOT NULL,
	"worktree_timing" text DEFAULT 'later' NOT NULL,
	"workspace_state" jsonb,
	"workspace_spec" jsonb,
	"auto_advance_questions_to_research" boolean DEFAULT false NOT NULL,
	"auto_advance_research_to_design" boolean DEFAULT false NOT NULL,
	"auto_advance_plan_to_worktree" boolean DEFAULT false NOT NULL,
	"auto_advance_worktree_to_implementation" boolean DEFAULT false NOT NULL,
	"auto_advance_implementation_to_pr" boolean DEFAULT false NOT NULL,
	"slack_notifications_muted" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_identities" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"external_login" text NOT NULL,
	"email" text,
	"source" text NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"user_id" text NOT NULL,
	"theme" text DEFAULT 'vercel-dark-vscode' NOT NULL,
	"experimental_subagents_enabled" boolean DEFAULT false NOT NULL,
	"claude_code_effect_runtime_enabled" boolean DEFAULT false NOT NULL,
	"haiku_research_subagents_enabled" boolean DEFAULT false NOT NULL,
	"default_model" text DEFAULT 'opus' NOT NULL,
	"default_agent" text DEFAULT 'claude' NOT NULL,
	"prefer_batch_queue_delivery" boolean DEFAULT true NOT NULL,
	"sidebar_variant" text DEFAULT 'flat' NOT NULL,
	"show_task_phase_labels" boolean DEFAULT false NOT NULL,
	"projects_v2_enabled" boolean DEFAULT false NOT NULL,
	"experiment_flags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"onboarding_dismissed_at" bigint,
	"first_task_completed_at" bigint,
	"first_structured_workflow_completed_at" bigint,
	"first_inbound_comment_received_at" bigint,
	"metrics_advanced_enabled" boolean DEFAULT true NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "user_settings_pk" PRIMARY KEY("user_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"idp_subject" text,
	"email" text NOT NULL,
	"first_name" text,
	"last_name" text,
	"profile_picture_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"last_login_at" bigint,
	CONSTRAINT "users_status_check" CHECK ("users"."status" IN ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "workspace_locations_for_user_for_host" (
	"project_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"host_id" text NOT NULL,
	"file_path" text NOT NULL,
	"setup_generation" bigint DEFAULT 1 NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "workspace_locations_for_user_for_host_pk" PRIMARY KEY("project_id","workspace_id","user_id","host_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_repository_status_for_user_for_host" (
	"project_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"host_id" text NOT NULL,
	"repository_identity" text NOT NULL,
	"repository_remote_url" text NOT NULL,
	"status" text DEFAULT 'setup_requested' NOT NULL,
	"repo_available" boolean DEFAULT false NOT NULL,
	"source_policy" text,
	"source_kind" text,
	"source_path" text,
	"resolved_commit" text,
	"materialization" jsonb,
	"branch_publish_status" text,
	"copy_result" jsonb,
	"setup_command_result" jsonb,
	"accepted_skips" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" jsonb,
	"generation" bigint DEFAULT 1 NOT NULL,
	"current_branch" text,
	"local_head" text,
	"remote_head" text,
	"ahead_count" integer,
	"behind_count" integer,
	"dirty" boolean,
	"git_state_checked_at" bigint,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	CONSTRAINT "workspace_repository_status_for_user_for_host_pk" PRIMARY KEY("project_id","workspace_id","user_id","host_id","repository_identity")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_by" text NOT NULL,
	"resource_owner_user_id" text NOT NULL,
	"repositories" jsonb NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"created_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL,
	"updated_at" bigint DEFAULT (extract(epoch from now()) * 1000)::bigint NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "anonymous_artifact_commenters_artifact_id_id_idx" ON "anonymous_artifact_commenters" USING btree ("artifact_id","id");--> statement-breakpoint
ALTER TABLE "anonymous_artifact_commenters" ADD CONSTRAINT "anonymous_artifact_commenters_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_comments" ADD CONSTRAINT "artifact_comments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_comments" ADD CONSTRAINT "artifact_comments_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_comments" ADD CONSTRAINT "artifact_comments_created_at_artifact_version_id_artifact_versions_id_fk" FOREIGN KEY ("created_at_artifact_version_id") REFERENCES "public"."artifact_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_comments" ADD CONSTRAINT "artifact_comments_anonymous_author_fk" FOREIGN KEY ("artifact_id","anonymous_author_id") REFERENCES "public"."anonymous_artifact_commenters"("artifact_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_operations_log" ADD CONSTRAINT "artifact_operations_log_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_operations_log" ADD CONSTRAINT "artifact_operations_log_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifact_versions" ADD CONSTRAINT "artifact_versions_artifact_id_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codelayer_agent_state" ADD CONSTRAINT "codelayer_agent_state_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codelayer_agent_state" ADD CONSTRAINT "codelayer_agent_state_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codelayer_agent_state_snapshots" ADD CONSTRAINT "codelayer_agent_state_snapshots_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codelayer_agent_state_snapshots" ADD CONSTRAINT "codelayer_agent_state_snapshots_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "codelayer_agent_state_snapshots" ADD CONSTRAINT "codelayer_agent_state_snapshots_root_user_event_id_conversation_events_id_fk" FOREIGN KEY ("root_user_event_id") REFERENCES "public"."conversation_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commits" ADD CONSTRAINT "commits_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commits" ADD CONSTRAINT "commits_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_events" ADD CONSTRAINT "conversation_events_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_events" ADD CONSTRAINT "conversation_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_events" ADD CONSTRAINT "conversation_events_approval_id_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approvals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_minted_by_credential_id_credentials_id_fk" FOREIGN KEY ("minted_by_credential_id") REFERENCES "public"."credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "diff_comments" ADD CONSTRAINT "diff_comments_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fold_session_events" ADD CONSTRAINT "fold_session_events_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_integration_install_states" ADD CONSTRAINT "github_integration_install_states_repair_connection_id_github_integrations_id_fk" FOREIGN KEY ("repair_connection_id") REFERENCES "public"."github_integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_integration_repositories" ADD CONSTRAINT "github_integration_repositories_integration_id_github_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."github_integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "public_comment_undo_authorizations" ADD CONSTRAINT "public_comment_undo_authorizations_comment_id_artifact_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."artifact_comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_sessions" ADD CONSTRAINT "pull_request_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_sessions" ADD CONSTRAINT "pull_request_sessions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queued_messages" ADD CONSTRAINT "queued_messages_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queued_messages" ADD CONSTRAINT "queued_messages_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_repositories" ADD CONSTRAINT "session_repositories_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_repositories" ADD CONSTRAINT "session_repositories_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_usage_events" ADD CONSTRAINT "session_usage_events_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session_usage_events" ADD CONSTRAINT "session_usage_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_forked_from_session_id_sessions_id_fk" FOREIGN KEY ("forked_from_session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_handoff_source_session_id_sessions_id_fk" FOREIGN KEY ("handoff_source_session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_notification_threads" ADD CONSTRAINT "slack_notification_threads_automation_id_slack_notification_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."slack_notification_automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_launches" ADD CONSTRAINT "task_launches_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_launches" ADD CONSTRAINT "task_launches_first_session_id_sessions_id_fk" FOREIGN KEY ("first_session_id") REFERENCES "public"."sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_organization_acl" ADD CONSTRAINT "task_organization_acl_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_user_acl" ADD CONSTRAINT "task_user_acl_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_user_settings" ADD CONSTRAINT "task_user_settings_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_workspace_setup_for_host" ADD CONSTRAINT "task_workspace_setup_for_host_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_locations_for_user_for_host" ADD CONSTRAINT "workspace_locations_for_user_for_host_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_locations_for_user_for_host" ADD CONSTRAINT "workspace_locations_for_user_for_host_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_repository_status_for_user_for_host" ADD CONSTRAINT "workspace_repository_status_for_user_for_host_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_repository_status_for_user_for_host" ADD CONSTRAINT "workspace_repository_status_for_user_for_host_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "acl_operations_log_task_id_idx" ON "acl_operations_log" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "acl_operations_log_performed_by_idx" ON "acl_operations_log" USING btree ("performed_by");--> statement-breakpoint
CREATE INDEX "approvals_owner_idx" ON "approvals" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE INDEX "approvals_task_idx" ON "approvals" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "approvals_session_id_idx" ON "approvals" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "artifact_comments_owner_idx" ON "artifact_comments" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE INDEX "artifact_comments_task_idx" ON "artifact_comments" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "artifact_comments_artifact_id_idx" ON "artifact_comments" USING btree ("artifact_id");--> statement-breakpoint
CREATE INDEX "artifact_operations_log_artifact_id_idx" ON "artifact_operations_log" USING btree ("artifact_id");--> statement-breakpoint
CREATE INDEX "artifacts_owner_idx" ON "artifacts" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE INDEX "auth_events_at_index" ON "auth_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "codelayer_agent_state_snapshots_owner_session_idx" ON "codelayer_agent_state_snapshots" USING btree ("resource_owner_user_id","session_id");--> statement-breakpoint
CREATE INDEX "codelayer_agent_state_snapshots_session_run_idx" ON "codelayer_agent_state_snapshots" USING btree ("session_id","run_index");--> statement-breakpoint
CREATE UNIQUE INDEX "commits_sha_idx" ON "commits" USING btree ("commit_sha");--> statement-breakpoint
CREATE INDEX "commits_owner_committed_idx" ON "commits" USING btree ("resource_owner_user_id","committed_at");--> statement-breakpoint
CREATE INDEX "commits_task_session_idx" ON "commits" USING btree ("task_id","session_id");--> statement-breakpoint
CREATE INDEX "commits_session_id_idx" ON "commits" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "conversation_events_owner_session_idx" ON "conversation_events" USING btree ("resource_owner_user_id","session_id");--> statement-breakpoint
CREATE INDEX "conversation_events_task_session_idx" ON "conversation_events" USING btree ("task_id","session_id");--> statement-breakpoint
CREATE INDEX "conversation_events_session_id_idx" ON "conversation_events" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "conversation_events_tool_correlation_idx" ON "conversation_events" USING btree ("session_id","event_type","tool_result_for_id","tool_call_id","created_at") WHERE ("conversation_events"."event_type" = 'tool_call' AND "conversation_events"."tool_call_id" IS NOT NULL) OR "conversation_events"."tool_result_for_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "credentials_secret_sha256_unique" ON "credentials" USING btree ("secret_sha256");--> statement-breakpoint
CREATE INDEX "credentials_user_index" ON "credentials" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "credentials_minted_by_index" ON "credentials" USING btree ("minted_by_credential_id");--> statement-breakpoint
CREATE INDEX "credentials_active_daemon_host_index" ON "credentials" USING btree ("host_id") WHERE "credentials"."kind" = 'daemon' AND "credentials"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "diff_comments_task_idx" ON "diff_comments" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_repositories_integration_repository_unique" ON "github_integration_repositories" USING btree ("integration_id","github_repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "github_repositories_integration_full_name_unique" ON "github_integration_repositories" USING btree ("integration_id","full_name");--> statement-breakpoint
CREATE INDEX "github_repositories_full_name_lower_idx" ON "github_integration_repositories" USING btree (lower("full_name"));--> statement-breakpoint
CREATE UNIQUE INDEX "github_integrations_installation_id_unique" ON "github_integrations" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "online_hosts_user_idx" ON "online_hosts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "online_hosts_status_last_seen_idx" ON "online_hosts" USING btree ("status","last_seen");--> statement-breakpoint
CREATE INDEX "online_hosts_ephemeral_last_seen_idx" ON "online_hosts" USING btree ("last_seen") WHERE "online_hosts"."ephemeral";--> statement-breakpoint
CREATE UNIQUE INDEX "organization_memberships_user_unique" ON "organization_memberships" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "provider_login_requests_host_idx" ON "provider_login_requests" USING btree ("host_id");--> statement-breakpoint
CREATE INDEX "provider_login_requests_user_idx" ON "provider_login_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "public_comment_undo_authorizations_expires_at_idx" ON "public_comment_undo_authorizations" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pull_request_sessions_repo_number_session_idx" ON "pull_request_sessions" USING btree ("repo_full_name","number","session_id");--> statement-breakpoint
CREATE INDEX "pull_request_sessions_task_session_idx" ON "pull_request_sessions" USING btree ("task_id","session_id");--> statement-breakpoint
CREATE INDEX "pull_request_sessions_session_id_idx" ON "pull_request_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pull_requests_repo_number_idx" ON "pull_requests" USING btree ("repo_full_name","number");--> statement-breakpoint
CREATE INDEX "pull_requests_owner_merged_idx" ON "pull_requests" USING btree ("resource_owner_user_id","merged_at");--> statement-breakpoint
CREATE INDEX "pull_requests_task_session_idx" ON "pull_requests" USING btree ("task_id","session_id");--> statement-breakpoint
CREATE INDEX "pull_requests_session_id_idx" ON "pull_requests" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "pull_requests_repo_lower_head_ref_idx" ON "pull_requests" USING btree (lower("repo_full_name"),"head_ref");--> statement-breakpoint
CREATE INDEX "queued_messages_session_status_created_at_idx" ON "queued_messages" USING btree ("session_id","status","created_at");--> statement-breakpoint
CREATE INDEX "queued_messages_owner_session_idx" ON "queued_messages" USING btree ("resource_owner_user_id","session_id");--> statement-breakpoint
CREATE INDEX "queued_messages_task_session_idx" ON "queued_messages" USING btree ("task_id","session_id");--> statement-breakpoint
CREATE INDEX "session_repositories_repo_branch_idx" ON "session_repositories" USING btree ("repo_full_name","branch");--> statement-breakpoint
CREATE INDEX "session_repositories_task_idx" ON "session_repositories" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "session_repositories_repo_lower_branch_idx" ON "session_repositories" USING btree (lower("repo_full_name"),"branch");--> statement-breakpoint
CREATE INDEX "session_usage_events_occurred_idx" ON "session_usage_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "session_usage_events_creator_occurred_idx" ON "session_usage_events" USING btree ("session_creator_user_id","occurred_at");--> statement-breakpoint
CREATE INDEX "sessions_owner_host_idx" ON "sessions" USING btree ("resource_owner_user_id","host_id");--> statement-breakpoint
CREATE INDEX "sessions_creator_host_idx" ON "sessions" USING btree ("created_by","host_id");--> statement-breakpoint
CREATE INDEX "sessions_task_idx" ON "sessions" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "sessions_lost_candidates_idx" ON "sessions" USING btree ("status","last_activity_at","id") WHERE "sessions"."status" IN ('running', 'launching', 'resuming', 'interrupt_requested');--> statement-breakpoint
CREATE INDEX "task_org_acl_owner_idx" ON "task_organization_acl" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE INDEX "task_user_acl_resource_owner_idx" ON "task_user_acl" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE INDEX "task_workspace_setup_for_host_host_idx" ON "task_workspace_setup_for_host" USING btree ("host_id");--> statement-breakpoint
CREATE INDEX "tasks_resource_owner_idx" ON "tasks" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE INDEX "tasks_project_workspace_idx" ON "tasks" USING btree ("project_id","workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_identities_provider_user_idx" ON "user_identities" USING btree ("provider","user_id");--> statement-breakpoint
CREATE INDEX "user_identities_provider_login_idx" ON "user_identities" USING btree ("provider","external_login");--> statement-breakpoint
CREATE UNIQUE INDEX "users_idp_subject_unique" ON "users" USING btree ("idp_subject");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_unique" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "workspace_repository_status_user_host_idx" ON "workspace_repository_status_for_user_for_host" USING btree ("user_id","host_id","status");--> statement-breakpoint
CREATE INDEX "workspaces_owner_idx" ON "workspaces" USING btree ("resource_owner_user_id");--> statement-breakpoint
CREATE VIEW "public"."authored_commits" AS (select "id", "session_id", "task_id", "resource_owner_user_id", "commit_sha", "parent_shas", "branch", "repo_remote_url", "repo_full_name", "repo_directory", "subject", "body", "author_name", "author_email", "authored_at", "committed_at", "additions", "deletions", "files_changed", "file_stats", "co_authored_by_agent", "coding_agent", "capture_algorithm_version", "change_id", "is_primary_branch", "author_matches_daemon_user", "attribution_method", "ai_confidence", "ai_attributed_lines", "attribution_algorithm_version", "created_at" from "commits" where COALESCE(jsonb_array_length("commits"."parent_shas"), 1) = 1);