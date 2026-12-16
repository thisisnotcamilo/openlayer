//! Sync against a running devstack: real proxy, real Electric, real API writes.
//!
//! Runs only with `OPENLAYER_TUI_DEVSTACK_TEST=1`, plus the stack's `OPENLAYER_HOME`,
//! `OPENLAYER_API_ORIGIN`, and `OPENLAYER_SYNC_ORIGIN` (from `bun --bun run devstack status`).
//! Needs the seeded benchmark task that holds the `long` artifact and a `--local` CLI login.

use std::time::{Duration, Instant};

use openlayer_client::domain::{ArtifactBody, TxId};
use openlayer_client::environment::{Credential, Environment};
use openlayer_client::sync::{SyncClient, SyncStatus, ohash_string};
use serde_json::{Value, json};

const LONG_ARTIFACT: &str = "01a25b9f-4de8-7766-8606-3f913491fc3e";
const LONG_TASK: &str = "01a25b9f-4d2a-7157-a723-97ebc87399a0";
const WAIT: Duration = Duration::from_secs(10);

async fn api_call(environment: &Environment, session: &str, procedure: &str, body: Value) -> Value {
    let url = environment
        .api_origin
        .join(&format!("rpc/api/v1/{procedure}"))
        .unwrap();
    let response = reqwest::Client::new()
        .post(url)
        .bearer_auth(session)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .unwrap();
    let status = response.status();
    let value: Value = serde_json::from_slice(&response.bytes().await.unwrap()).unwrap();
    assert!(
        status.is_success(),
        "{procedure} returned {status}: {value}"
    );
    value
}

fn txid(response: &Value) -> TxId {
    TxId(response["transactionId"].as_str().unwrap().parse().unwrap())
}

#[tokio::test]
async fn devstack_long_artifact_live_edit_and_txid() {
    if std::env::var("OPENLAYER_TUI_DEVSTACK_TEST").as_deref() != Ok("1") {
        eprintln!(
            "skipped: set OPENLAYER_TUI_DEVSTACK_TEST=1 and the devstack's OPENLAYER_* variables to run"
        );
        return;
    }
    let environment = Environment::resolve("local").unwrap();
    let credential = Credential::load(&environment).unwrap();
    // The API facade belongs to another module; the test reads the same session file for its raw writes.
    let session: Value =
        serde_json::from_str(&std::fs::read_to_string(environment.session_path()).unwrap())
            .unwrap();
    let session = session["session"].as_str().unwrap().to_owned();
    let client = SyncClient::new(environment.clone(), credential).unwrap();

    // Given the long artifact's task, then the artifact arrives with bytes that hash to its content_hash
    let started = Instant::now();
    let artifacts = client.artifacts(LONG_TASK.into());
    let mut artifact_rx = artifacts.snapshot();
    let snapshot = tokio::time::timeout(WAIT, artifact_rx.wait_for(|s| s.revision > 0))
        .await
        .unwrap()
        .unwrap()
        .clone();
    let open_ms = started.elapsed().as_secs_f64() * 1000.0;
    let long = snapshot
        .rows
        .iter()
        .find(|a| a.id == LONG_ARTIFACT)
        .expect("long artifact in its task shape");
    let ArtifactBody::Inline(content) = &long.body else {
        panic!("long is stored in Postgres")
    };
    assert_eq!(ohash_string(content), long.content_hash);
    eprintln!(
        "long: {} bytes, content_hash {} matches, first snapshot in {open_ms:.1} ms",
        content.len(),
        long.content_hash
    );

    let comments = client.comments(LONG_TASK.into());
    let mut comment_rx = comments.snapshot();
    tokio::time::timeout(WAIT, comment_rx.wait_for(|s| s.revision > 0))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(*comments.status().borrow(), SyncStatus::Live);

    // When a comment is created through the API, then await_txid resolves and the row is in the snapshot
    let created = api_call(
        &environment,
        &session,
        "comments/create",
        json!({"artifactId": LONG_ARTIFACT, "contentText": "w1 devstack probe"}),
    )
    .await;
    let responded = Instant::now();
    let comment_id = created["commentId"].as_str().unwrap().to_owned();
    let (probe_environment, probe_session, probe_id) =
        (environment.clone(), session.clone(), comment_id.clone());
    let outcome = async move {
        let (environment, session, comment_id) = (probe_environment, probe_session, probe_id);
        comments.await_txid(txid(&created), WAIT).await.unwrap();
        let txid_ms = responded.elapsed().as_secs_f64() * 1000.0;
        assert!(comment_rx.borrow().rows.iter().any(|c| c.id == comment_id));

        // When the comment is edited, then the edit arrives live with the other columns intact
        let marker = format!("w1 live edit {}", std::process::id());
        let edited = api_call(
            &environment,
            &session,
            "comments/edit",
            json!({"commentId": comment_id, "contentText": marker}),
        )
        .await;
        let responded = Instant::now();
        let snapshot = tokio::time::timeout(
            WAIT,
            comment_rx.wait_for(|s| {
                s.rows
                    .iter()
                    .any(|c| c.id == comment_id && c.content_text == marker)
            }),
        )
        .await
        .unwrap()
        .unwrap()
        .clone();
        let live_ms = responded.elapsed().as_secs_f64() * 1000.0;
        let row = snapshot.rows.iter().find(|c| c.id == comment_id).unwrap();
        assert_eq!(row.artifact_id, LONG_ARTIFACT);
        assert!(snapshot.applied_through >= Some(txid(&edited)));
        eprintln!(
            "txid confirmed {txid_ms:.1} ms after the create response; live edit {live_ms:.1} ms after the edit response"
        );
    };
    // The probe comment is deleted even when an assertion fails.
    let result = tokio::spawn(outcome).await;
    api_call(
        &environment,
        &session,
        "comments/delete",
        json!({"commentId": comment_id}),
    )
    .await;
    if let Err(panic) = result {
        std::panic::resume_unwind(panic.into_panic());
    }
}
