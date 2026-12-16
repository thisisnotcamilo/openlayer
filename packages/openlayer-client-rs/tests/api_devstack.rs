//! `ApiClient` against a running devstack and its Postgres.
//!
//! Gated: set `OPENLAYER_TUI_DEVSTACK=<stack id>` and
//! `OPENLAYER_TUI_DEVSTACK_API_ORIGIN=http://localhost:<api port>`. The login is the stack's
//! CLI session at `~/.openlayer/openlayer-<stack>/session-local.json`, and rows are read with
//! `docker exec devstk-<stack>-postgres-1 psql`.

use std::path::PathBuf;
use std::process::Command;

use openlayer_client::api::{ApiClient, NewComment};
use openlayer_client::document::{AnchorPoint, AnchorScope, AnchorV2, Utf16Offset};
use openlayer_client::domain::CommentKind;
use openlayer_client::environment::{Credential, Environment};
use openlayer_client::{Error, Result};
use sha2::{Digest, Sha256};
use url::Url;

struct Devstack {
    container: String,
    environment: Environment,
}

impl Devstack {
    fn from_env() -> Option<Self> {
        let Ok(stack) = std::env::var("OPENLAYER_TUI_DEVSTACK") else {
            eprintln!(
                "skipped: set OPENLAYER_TUI_DEVSTACK=<stack id> and \
                 OPENLAYER_TUI_DEVSTACK_API_ORIGIN=http://localhost:<api port> to run against a devstack"
            );
            return None;
        };
        let origin = std::env::var("OPENLAYER_TUI_DEVSTACK_API_ORIGIN")
            .expect("OPENLAYER_TUI_DEVSTACK_API_ORIGIN must be set with OPENLAYER_TUI_DEVSTACK");
        let origin = Url::parse(&origin).expect("OPENLAYER_TUI_DEVSTACK_API_ORIGIN is a URL");
        let home = PathBuf::from(std::env::var("HOME").expect("HOME is set"))
            .join(".openlayer")
            .join(format!("openlayer-{stack}"));
        Some(Self {
            container: format!("devstk-{stack}-postgres-1"),
            environment: Environment {
                name: "local".into(),
                sync_origin: origin.clone(),
                api_origin: origin,
                home,
            },
        })
    }

    /// One row, columns separated by `|`. Only test-generated values are interpolated.
    fn psql(&self, sql: &str) -> String {
        let output = Command::new("docker")
            .args([
                "exec",
                &self.container,
                "psql",
                "-U",
                "postgres",
                "electric",
            ])
            .args(["-v", "ON_ERROR_STOP=1", "-tAc", sql])
            .output()
            .expect("docker runs");
        assert!(
            output.status.success(),
            "psql failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout)
            .expect("utf-8 psql output")
            .trim_end_matches('\n')
            .to_owned()
    }
}

/// Hard-deletes this run's comments even when an assertion fails; the API only soft-deletes.
struct DeleteComments<'a> {
    devstack: &'a Devstack,
    marker: String,
}

impl Drop for DeleteComments<'_> {
    fn drop(&mut self) {
        self.devstack.psql(&format!(
            "delete from artifact_comments where content_text = '{}'",
            self.marker
        ));
    }
}

fn point(block_text: &str, offset: usize) -> AnchorPoint {
    AnchorPoint {
        block_type: "paragraph".into(),
        block_text: block_text.into(),
        previous_block_text: None,
        next_block_text: Some("Next paragraph".into()),
        offset: Utf16Offset(offset as u32),
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// The first slugged task the login can see, probing one task per owner, plus a Postgres-stored artifact in it.
async fn visible_task(devstack: &Devstack, client: &ApiClient) -> (String, String, String, String) {
    let candidates = devstack.psql(
        "select distinct on (t.resource_owner_user_id) t.resource_owner_user_id, t.slug, t.id, a.id \
         from tasks t join artifacts a on a.task_id = t.id \
         where t.slug is not null and a.storage_type = 'postgres' and not a.is_deleted and not t.archived \
         order by t.resource_owner_user_id, t.created_at desc",
    );
    for line in candidates.lines() {
        let [owner, slug, task, artifact] = line.split('|').collect::<Vec<_>>()[..] else {
            panic!("unexpected row {line:?}");
        };
        match client.resolve_task(slug).await {
            Ok(found) => {
                assert_eq!(found, task, "resolve_task({slug:?})");
                return (owner.into(), slug.into(), task.into(), artifact.into());
            }
            Err(Error::TaskNotFound(missing)) => assert_eq!(missing, slug),
            Err(error) => panic!("resolve_task({slug:?}): {error}"),
        }
    }
    panic!("the login sees no slugged task with a Postgres-stored artifact");
}

#[tokio::test]
async fn comment_resolve_delete_and_download_round_trip_through_the_devstack() -> Result<()> {
    let Some(devstack) = Devstack::from_env() else {
        return Ok(());
    };
    let client = ApiClient::new(
        devstack.environment.clone(),
        Credential::load(&devstack.environment)?,
    )?;

    // Given a task the login can see, found by slug through the API
    let (owner, slug, _task, artifact) = visible_task(&devstack, &client).await;
    assert!(matches!(
        client.resolve_task(&format!("{slug}-does-not-exist")).await,
        Err(Error::TaskNotFound(_))
    ));

    // When a range comment is created over non-ASCII text with UTF-16 offsets.
    // U+1D518 is outside the BMP: one char, two UTF-16 units, four UTF-8 bytes.
    let block_text = "Größe naïve \u{1D518}nicode café";
    let selected = "\u{1D518}nicode café";
    let start = utf16_len(block_text) - utf16_len(selected);
    let end = utf16_len(block_text);
    assert!(
        block_text.len() > end,
        "the UTF-8 byte length must exceed the UTF-16 length, so byte offsets would be rejected"
    );
    let marker = format!(
        "openlayer-client devstack test {}",
        uuid::Uuid::now_v7().simple()
    );
    let _cleanup = DeleteComments {
        devstack: &devstack,
        marker: marker.clone(),
    };
    let (comment, created_tx) = client
        .create_comment(NewComment {
            artifact_id: artifact.clone(),
            kind: CommentKind::Comment,
            content_text: marker.clone(),
            anchor: AnchorV2 {
                v: 2,
                scope: AnchorScope::Range,
                selected_text: selected.into(),
                start: point(block_text, start),
                end: point(block_text, end),
            },
            parent_id: None,
        })
        .await?;

    // Then the row holds the anchor verbatim, written by the transaction the API reported
    let row = devstack.psql(&format!(
        "select kind, created_by_user_id, anchor_json->>'scope', anchor_json->>'selectedText', \
         anchor_json->'start'->>'offset', anchor_json->'end'->>'offset', anchor_json->'end'->>'blockText', \
         is_resolved, xmin::text from artifact_comments where id = '{comment}'"
    ));
    let expected_xmin = created_tx.0 & u64::from(u32::MAX);
    assert_eq!(
        row,
        format!("comment|{owner}|range|{selected}|{start}|{end}|{block_text}|f|{expected_xmin}")
    );

    // When the thread is resolved
    let resolved_tx = client
        .resolve_comments(&artifact, std::slice::from_ref(&comment))
        .await?;

    // Then the row is resolved by a later transaction, the one the API reported
    assert!(
        resolved_tx > created_tx,
        "{resolved_tx:?} after {created_tx:?}"
    );
    let row = devstack.psql(&format!(
        "select is_resolved, resolved_by_user_id, xmin::text from artifact_comments where id = '{comment}'"
    ));
    assert_eq!(
        row,
        format!("t|{owner}|{}", resolved_tx.0 & u64::from(u32::MAX))
    );

    // And the signed-in user is the login that wrote the comment
    assert_eq!(client.current_user_id().await?, owner);

    // When a second comment of mine is deleted
    let (second, _) = client
        .create_comment(NewComment {
            artifact_id: artifact.clone(),
            kind: CommentKind::Comment,
            content_text: marker.clone(),
            anchor: AnchorV2 {
                v: 2,
                scope: AnchorScope::Block,
                selected_text: block_text.into(),
                start: point(block_text, 0),
                end: point(block_text, end),
            },
            parent_id: None,
        })
        .await?;
    let deleted_tx = client.delete_comment(&second).await?;

    // Then the row is soft-deleted by the transaction the API reported
    let row = devstack.psql(&format!(
        "select is_deleted, xmin::text from artifact_comments where id = '{second}'"
    ));
    assert_eq!(row, format!("t|{}", deleted_tx.0 & u64::from(u32::MAX)));

    // And an S3-stored artifact of the same owner downloads to bytes matching its content hash.
    // The uploader supplies that hash, and a few devstack rows carry 32-character ones, so only sha256 rows are used.
    let s3 = devstack.psql(&format!(
        "select id, content_hash from artifacts where resource_owner_user_id = '{owner}' \
         and storage_type = 's3' and not is_deleted and content_hash ~ '^[0-9a-f]{{64}}$' \
         order by created_at desc limit 1"
    ));
    if let Some((s3_artifact, content_hash)) = s3.split_once('|') {
        let url = client
            .artifact_download_url(&s3_artifact.to_owned())
            .await?;
        let bytes = client.fetch_bytes(&url).await?;
        let digest: String = Sha256::digest(&bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(digest, content_hash, "sha256 of artifact {s3_artifact}");
    } else {
        eprintln!("skipped the download check: {owner} has no S3-stored artifact");
    }
    Ok(())
}

#[tokio::test]
async fn a_rejected_session_means_signed_out() -> Result<()> {
    let Some(devstack) = Devstack::from_env() else {
        return Ok(());
    };
    // Given a saved login the API does not know
    let home = std::env::temp_dir().join(format!("openlayer-client-test-{}", std::process::id()));
    std::fs::create_dir_all(&home).expect("temp home");
    std::fs::write(
        home.join("session-local.json"),
        r#"{"session":"not-a-real-session"}"#,
    )
    .expect("write session");
    let environment = Environment {
        home: home.clone(),
        ..devstack.environment.clone()
    };
    let client = ApiClient::new(environment.clone(), Credential::load(&environment)?)?;

    // When any call is made, then the client reports a sign-out with the login command
    let result = client.resolve_task("any-slug").await;
    std::fs::remove_dir_all(&home).expect("remove temp home");
    match result {
        Err(Error::SignedOut { login_command }) => {
            assert_eq!(login_command, environment.login_command())
        }
        other => panic!("expected SignedOut, got {other:?}"),
    }
    Ok(())
}
