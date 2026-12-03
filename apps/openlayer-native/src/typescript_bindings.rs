use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use ts_rs::{Config, ExportError, TS};

use crate::{
    claude_diagnostics, daemon, filescan, pty, server_registry, session_keychain, workspace_setup,
};

const WRITE_ENV: &str = "OPENLAYER_WRITE_BINDINGS";

fn committed_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../contracts/openlayer-electron-rpc/src/generated")
}

/// Every type the webview sends to or receives from a command, channel or event. `export_all`
/// writes each type's dependencies too, so only the outermost types are listed.
fn export_bindings(dir: &Path) -> Result<(), ExportError> {
    let cfg = Config::new()
        .with_out_dir(dir)
        .with_large_int("number")
        .with_import_extension(Some("js"));
    crate::WindowState::export_all(&cfg)?;
    filescan::FileMatch::export_all(&cfg)?;
    pty::PtyEvent::export_all(&cfg)?;
    daemon::DaemonLaunchResult::export_all(&cfg)?;
    daemon::DaemonDiedEvent::export_all(&cfg)?;
    session_keychain::StoredSession::export_all(&cfg)?;
    session_keychain::SessionWriteError::export_all(&cfg)?;
    server_registry::ServersFile::export_all(&cfg)?;
    server_registry::ConnectedServer::export_all(&cfg)?;
    server_registry::ActiveServer::export_all(&cfg)?;
    server_registry::RegistryError::export_all(&cfg)?;
    workspace_setup::DiscoveredGitRepository::export_all(&cfg)?;
    workspace_setup::WorkspaceConfigReadResult::export_all(&cfg)?;
    workspace_setup::WorkspaceConfigTarget::export_all(&cfg)?;
    workspace_setup::WorkspacePreflightInput::export_all(&cfg)?;
    workspace_setup::WorkspacePreflightResult::export_all(&cfg)?;
    workspace_setup::WorkspaceCreateInput::export_all(&cfg)?;
    workspace_setup::WorkspaceCreateResult::export_all(&cfg)?;
    workspace_setup::WorkspaceCopyGlobsInput::export_all(&cfg)?;
    workspace_setup::WorkspaceCopyGlobsResult::export_all(&cfg)?;
    workspace_setup::WorkspaceRunSetupInput::export_all(&cfg)?;
    workspace_setup::WorkspaceRunSetupResult::export_all(&cfg)?;
    workspace_setup::WorkspaceRemoveAllInput::export_all(&cfg)?;
    workspace_setup::WorkspaceRemoveAllResult::export_all(&cfg)?;
    claude_diagnostics::ClaudeCheckResult::export_all(&cfg)?;
    claude_diagnostics::ProbeCodingAgentInput::export_all(&cfg)?;
    claude_diagnostics::AgentProbeResult::export_all(&cfg)?;
    Ok(())
}

fn read_files(dir: &Path) -> BTreeMap<String, String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return BTreeMap::new();
    };
    entries
        .map(|entry| entry.unwrap().path())
        .map(|path| {
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            (name, fs::read_to_string(&path).unwrap())
        })
        .collect()
}

#[test]
fn committed_typescript_bindings_match_the_rust_types() {
    let committed = committed_dir();
    if std::env::var(WRITE_ENV).as_deref() == Ok("1") {
        let _ = fs::remove_dir_all(&committed);
        export_bindings(&committed).unwrap();
        return;
    }

    let fresh = std::env::temp_dir().join(format!("openlayer-bindings-{}", uuid::Uuid::new_v4()));
    export_bindings(&fresh).unwrap();
    let expected = read_files(&fresh);
    fs::remove_dir_all(&fresh).unwrap();

    let actual = read_files(&committed);
    let stale: BTreeSet<&String> = expected
        .keys()
        .chain(actual.keys())
        .filter(|name| expected.get(*name) != actual.get(*name))
        .collect();
    assert!(
        stale.is_empty(),
        "{} is out of date for {stale:?}. Run `{WRITE_ENV}=1 cargo test --lib typescript_bindings` in apps/openlayer-native and commit the result.",
        committed.display()
    );
}
