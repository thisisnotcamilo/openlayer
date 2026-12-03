//! The desktop session store. The bearer lives in the OS keychain (the macOS Keychain, the Secret
//! Service on Linux), not in a file: an agent the daemon starts runs as the same user and could
//! read a plain file, while a keychain item is bound to the app.
//!
//! Each server keeps its own item, account `session:<serverId>`. The commands key it by the
//! registry's connected server, never by an id from the UI, so a page cannot read another server's
//! bearer. The registry clears its connected server on a switch, so a page still open on the old
//! server reads as signed out instead of sending the new server's bearer to the old origins.
//! The item from before servers existed (account `session`) is never read: it cannot say which
//! server issued it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::daemon::DaemonManager;
use crate::server_registry::{ServerId, ServerRegistry};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSession {
    session: String,
}

/// Why the UI's session could not be stored. The UI tells the two apart: with no secret storage at
/// all, trying again cannot help until the user installs a keyring service.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionWriteError {
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    NoSecretStorage {
        message: String,
    },
    Failed {
        message: String,
    },
}

impl SessionWriteError {
    fn failed(error: impl std::fmt::Display) -> Self {
        Self::Failed {
            message: error.to_string(),
        }
    }
}

type EntryFactory = Box<dyn Fn(&str) -> keyring::Result<keyring::Entry> + Send + Sync>;

/// Makes sure the secret storage has a default collection, and answers whether it had to create
/// one. keyring writes only to the default collection and never creates it, so a Linux desktop
/// without a login keyring refuses every write until one exists.
type DefaultCollectionCreator = Box<dyn Fn() -> Result<bool, SessionWriteError> + Send + Sync>;

struct ServerSession {
    entry: keyring::Entry,
    /// None until the first read. Every API request reads the session, and a keychain read can be
    /// a D-Bus round trip or an access prompt, so the entry is read once and then kept in step.
    held: Option<Option<StoredSession>>,
}

pub struct SessionKeychain {
    new_entry: EntryFactory,
    /// None where the OS keychain always has somewhere to store an item, as on macOS.
    create_default_collection: Option<DefaultCollectionCreator>,
    servers: Mutex<HashMap<String, ServerSession>>,
}

impl SessionKeychain {
    /// The service is the app identifier, so the release and dev builds keep separate sessions.
    pub fn new(service: &str) -> keyring::Result<Self> {
        let service = service.to_string();
        #[cfg(target_os = "linux")]
        let create_default_collection: Option<DefaultCollectionCreator> =
            Some(Box::new(secret_service::create_default_collection));
        #[cfg(not(target_os = "linux"))]
        let create_default_collection = None;
        Ok(Self::with_entries(
            Box::new(move |account| keyring::Entry::new(&service, account)),
            create_default_collection,
        ))
    }

    fn with_entries(
        new_entry: EntryFactory,
        create_default_collection: Option<DefaultCollectionCreator>,
    ) -> Self {
        Self {
            new_entry,
            create_default_collection,
            servers: Mutex::new(HashMap::new()),
        }
    }

    fn with_server<T, E: From<keyring::Error>>(
        &self,
        server: &ServerId,
        use_session: impl FnOnce(&mut ServerSession) -> Result<T, E>,
    ) -> Result<T, E> {
        let mut servers = self.servers.lock().unwrap_or_else(PoisonError::into_inner);
        let session = match servers.entry(server.as_str().to_string()) {
            std::collections::hash_map::Entry::Occupied(occupied) => occupied.into_mut(),
            std::collections::hash_map::Entry::Vacant(vacant) => {
                let entry = (self.new_entry)(&format!("session:{}", server.as_str()))?;
                vacant.insert(ServerSession { entry, held: None })
            }
        };
        use_session(session)
    }

    pub fn read(&self, server: &ServerId) -> Option<StoredSession> {
        self.with_server(server, |session| {
            if session.held.is_none() {
                session.held = Some(read_entry(&session.entry));
            }
            Ok::<_, keyring::Error>(session.held.clone().flatten())
        })
        .unwrap_or_else(|error| {
            log::warn!("[SessionKeychain] The session entry is unavailable: {error}");
            None
        })
    }

    pub fn write(&self, server: &ServerId, stored: StoredSession) -> Result<(), SessionWriteError> {
        self.with_server(server, |session| {
            let secret = serde_json::to_string(&stored).map_err(SessionWriteError::failed)?;
            if let Err(error) = session.entry.set_password(&secret) {
                let created = match &self.create_default_collection {
                    Some(create_default_collection) => create_default_collection()?,
                    None => false,
                };
                if !created {
                    return Err(SessionWriteError::failed(error));
                }
                session
                    .entry
                    .set_password(&secret)
                    .map_err(SessionWriteError::failed)?;
            }
            session.held = Some(Some(stored));
            Ok(())
        })
    }

    pub fn clear(&self, server: &ServerId) -> Result<(), String> {
        self.with_server(server, |session| match session.entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {
                session.held = Some(None);
                Ok(())
            }
            Err(error) => Err(error),
        })
        .map_err(|error| error.to_string())
    }
}

impl From<keyring::Error> for SessionWriteError {
    fn from(error: keyring::Error) -> Self {
        Self::failed(error)
    }
}

#[cfg(target_os = "linux")]
mod secret_service {
    use dbus_secret_service::{EncryptionType, Error, SecretService};

    use super::SessionWriteError;

    /// The label GNOME and libsecret give the collection they create at first login.
    const DEFAULT_COLLECTION_LABEL: &str = "Login";

    pub(super) fn create_default_collection() -> Result<bool, SessionWriteError> {
        // Opening a session fails when nothing owns org.freedesktop.secrets or no session bus
        // runs, so a failed connect is the desktop having no secret storage at all.
        let service = SecretService::connect(EncryptionType::Dh).map_err(|error| {
            SessionWriteError::NoSecretStorage {
                message: error.to_string(),
            }
        })?;
        let created = match service.get_default_collection() {
            Ok(_) => false,
            Err(Error::NoResult) => {
                service
                    .create_collection(DEFAULT_COLLECTION_LABEL, "default")
                    .map_err(SessionWriteError::failed)?;
                true
            }
            Err(error) => return Err(SessionWriteError::failed(error)),
        };
        Ok(created)
    }
}

fn read_entry(entry: &keyring::Entry) -> Option<StoredSession> {
    let secret = match entry.get_password() {
        Ok(secret) => secret,
        Err(keyring::Error::NoEntry) => return None,
        Err(error) => {
            log::warn!(
                "[SessionKeychain] The session entry is unreadable: {}",
                error
            );
            return None;
        }
    };
    serde_json::from_str(&secret)
        .map_err(|error| {
            log::warn!(
                "[SessionKeychain] The session entry is malformed: {}",
                error
            )
        })
        .ok()
}

const NO_CONNECTED_SERVER: &str = "No server is connected.";

#[tauri::command]
pub async fn session_keychain_read(
    keychain: tauri::State<'_, Arc<SessionKeychain>>,
    registry: tauri::State<'_, ServerRegistry>,
) -> Result<Option<StoredSession>, String> {
    let Some(server) = registry.current() else {
        return Ok(None);
    };
    let keychain = keychain.inner().clone();
    crate::run_off_main_thread(move || keychain.read(server.profile().id())).await
}

#[tauri::command]
pub async fn session_keychain_write(
    keychain: tauri::State<'_, Arc<SessionKeychain>>,
    registry: tauri::State<'_, ServerRegistry>,
    session: StoredSession,
) -> Result<(), SessionWriteError> {
    let server = registry
        .current()
        .ok_or_else(|| SessionWriteError::failed(NO_CONNECTED_SERVER))?;
    let keychain = keychain.inner().clone();
    crate::run_off_main_thread(move || keychain.write(server.profile().id(), session))
        .await
        .map_err(SessionWriteError::failed)?
}

/// Signing out of a server also stops the daemons this app runs for it, so no UI path can leave a
/// signed-out server's host online. Other servers' daemons keep running.
#[tauri::command]
pub async fn session_keychain_clear(
    keychain: tauri::State<'_, Arc<SessionKeychain>>,
    registry: tauri::State<'_, ServerRegistry>,
    daemon_manager: tauri::State<'_, DaemonManager>,
) -> Result<(), String> {
    let server = registry
        .current()
        .ok_or_else(|| NO_CONNECTED_SERVER.to_string())?;
    let keychain = keychain.inner().clone();
    let daemon_manager = daemon_manager.inner().clone();
    crate::run_off_main_thread(move || {
        let server_id = server.profile().id();
        keychain.clear(server_id)?;
        daemon_manager.stop_server_daemons(server_id.as_str())
    })
    .await?
}

#[cfg(test)]
pub(crate) mod stub_servers {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    use crate::server_registry::{connect, ConnectedServer, ServerProfile, APP_CONTRACT_HASH};

    /// Serves this app's discovery document on a loopback port and returns the base URL. Each
    /// origin gets its own port, so a test can tell them apart.
    pub(crate) fn discovery() -> String {
        discovery_with_contract(APP_CONTRACT_HASH)
    }

    pub(crate) fn discovery_with_contract(contract_hash: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let body = serde_json::json!({
            "apiOrigin": "http://127.0.0.1:8445",
            "syncOrigin": "http://127.0.0.1:8446",
            "appOrigin": "http://127.0.0.1:8447",
            "contractHash": contract_hash,
        })
        .to_string();
        let response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        base_url
    }

    pub(crate) fn connected() -> ConnectedServer {
        let profile = ServerProfile::new(&discovery(), "").unwrap();
        tauri::async_runtime::block_on(connect(profile)).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::test_daemons;
    use keyring::credential::CredentialApi;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Stands in for the OS keychain: one item per account, shared by every entry the app opens,
    /// so a restart (a new `SessionKeychain`) sees what the previous run stored.
    #[derive(Clone, Default)]
    struct FakeKeychain {
        items: Arc<Mutex<HashMap<String, Vec<u8>>>>,
        failing: Arc<AtomicBool>,
        /// A Secret Service with no default collection, where keyring refuses every write.
        no_default_collection: Arc<AtomicBool>,
    }

    #[derive(Debug)]
    struct FakeItem {
        items: Arc<Mutex<HashMap<String, Vec<u8>>>>,
        failing: Arc<AtomicBool>,
        no_default_collection: Arc<AtomicBool>,
        account: String,
    }

    impl FakeItem {
        fn refuse_when_failing(&self) -> keyring::Result<()> {
            if self.failing.load(Ordering::SeqCst) {
                return Err(keyring::Error::PlatformFailure(
                    "keychain locked".to_string().into(),
                ));
            }
            Ok(())
        }
    }

    impl CredentialApi for FakeItem {
        fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
            self.refuse_when_failing()?;
            if self.no_default_collection.load(Ordering::SeqCst) {
                return Err(keyring::Error::NoStorageAccess(
                    "Secret Service: no result found".to_string().into(),
                ));
            }
            let mut items = self.items.lock().unwrap();
            items.insert(self.account.clone(), secret.to_vec());
            Ok(())
        }

        fn get_secret(&self) -> keyring::Result<Vec<u8>> {
            self.refuse_when_failing()?;
            let items = self.items.lock().unwrap();
            items
                .get(&self.account)
                .cloned()
                .ok_or(keyring::Error::NoEntry)
        }

        fn delete_credential(&self) -> keyring::Result<()> {
            self.refuse_when_failing()?;
            let mut items = self.items.lock().unwrap();
            items
                .remove(&self.account)
                .map(|_| ())
                .ok_or(keyring::Error::NoEntry)
        }

        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    impl FakeKeychain {
        fn open(&self) -> SessionKeychain {
            self.open_with(None)
        }

        /// Opens the keychain the way Linux does, where a failed write asks the Secret Service
        /// for a default collection.
        fn open_on_linux(
            &self,
            create_default_collection: impl Fn(&FakeKeychain) -> Result<bool, SessionWriteError>
                + Send
                + Sync
                + 'static,
        ) -> SessionKeychain {
            let fake = self.clone();
            self.open_with(Some(Box::new(move || create_default_collection(&fake))))
        }

        fn open_with(
            &self,
            create_default_collection: Option<DefaultCollectionCreator>,
        ) -> SessionKeychain {
            let fake = self.clone();
            SessionKeychain::with_entries(
                Box::new(move |account| {
                    Ok(keyring::Entry::new_with_credential(Box::new(FakeItem {
                        items: fake.items.clone(),
                        failing: fake.failing.clone(),
                        no_default_collection: fake.no_default_collection.clone(),
                        account: account.to_string(),
                    })))
                }),
                create_default_collection,
            )
        }

        fn item(&self, account: &str) -> Option<String> {
            let items = self.items.lock().unwrap();
            items
                .get(account)
                .map(|secret| String::from_utf8(secret.clone()).unwrap())
        }

        fn store(&self, account: &str, secret: &str) {
            let mut items = self.items.lock().unwrap();
            items.insert(account.to_string(), secret.as_bytes().to_vec());
        }

        fn accounts(&self) -> Vec<String> {
            let mut accounts: Vec<String> = self.items.lock().unwrap().keys().cloned().collect();
            accounts.sort();
            accounts
        }
    }

    fn session(token: &str) -> StoredSession {
        StoredSession {
            session: token.to_string(),
        }
    }

    fn server(id: &str) -> ServerId {
        ServerId::try_from(id.to_string()).unwrap()
    }

    #[test]
    fn a_written_session_reads_back_and_a_cleared_one_reads_as_signed_out() {
        // Given an empty keychain
        let fake = FakeKeychain::default();
        let keychain = fake.open();
        let acme = server("1111111111111111");
        assert_eq!(keychain.read(&acme), None);

        // When a sign-in writes a session and a second sign-in rewrites it
        keychain.write(&acme, session("ols_one")).unwrap();
        keychain.write(&acme, session("ols_two")).unwrap();

        // Then the server's item holds the auth-client JSON and reads back the latest value
        assert_eq!(
            fake.item("session:1111111111111111").as_deref(),
            Some(r#"{"session":"ols_two"}"#)
        );
        assert_eq!(keychain.read(&acme), Some(session("ols_two")));

        // When the user signs out, twice
        keychain.clear(&acme).unwrap();
        keychain.clear(&acme).unwrap();

        // Then the item is gone and the session reads as signed out
        assert_eq!(fake.accounts(), Vec::<String>::new());
        assert_eq!(keychain.read(&acme), None);
    }

    #[test]
    fn two_servers_keep_their_own_items_and_sign_out_independently() {
        // Given a user signed in to two servers
        let fake = FakeKeychain::default();
        let keychain = fake.open();
        let acme = server("1111111111111111");
        let globex = server("2222222222222222");
        keychain.write(&acme, session("ols_acme")).unwrap();
        keychain.write(&globex, session("ols_globex")).unwrap();

        // Then each server reads only its own session, from its own item
        assert_eq!(
            fake.accounts(),
            vec!["session:1111111111111111", "session:2222222222222222"]
        );
        assert_eq!(keychain.read(&acme), Some(session("ols_acme")));
        assert_eq!(keychain.read(&globex), Some(session("ols_globex")));

        // When the user signs out of Globex
        keychain.clear(&globex).unwrap();

        // Then Globex reads as signed out and Acme is still signed in, also after a restart
        assert_eq!(keychain.read(&globex), None);
        assert_eq!(keychain.read(&acme), Some(session("ols_acme")));
        let restarted = fake.open();
        assert_eq!(restarted.read(&globex), None);
        assert_eq!(restarted.read(&acme), Some(session("ols_acme")));
        assert_eq!(fake.accounts(), vec!["session:1111111111111111"]);
    }

    #[test]
    fn a_session_stored_with_an_organization_by_an_earlier_build_still_reads_as_signed_in() {
        // Given a server's item written when sessions still carried an organization
        let fake = FakeKeychain::default();
        fake.store(
            "session:1111111111111111",
            r#"{"session":"ols_earlier","organizationId":"org_1"}"#,
        );

        // Then the app reads the bearer, so the upgrade does not sign the user out
        let acme = server("1111111111111111");
        assert_eq!(fake.open().read(&acme), Some(session("ols_earlier")));
    }

    #[test]
    fn the_item_from_before_servers_existed_is_never_read_or_removed() {
        // Given the single `session` item an earlier build stored, which names no server
        let fake = FakeKeychain::default();
        let legacy = r#"{"session":"ols_legacy"}"#;
        fake.store("session", legacy);

        // When the app reads and clears a server's session
        let keychain = fake.open();
        let acme = server("1111111111111111");
        assert_eq!(keychain.read(&acme), None);
        keychain.clear(&acme).unwrap();

        // Then the legacy bearer reached no server and the item is untouched
        assert_eq!(fake.item("session").as_deref(), Some(legacy));
    }

    #[test]
    fn an_unreadable_or_malformed_entry_reads_as_signed_out() {
        // Given a keychain that refuses access
        let fake = FakeKeychain::default();
        fake.failing.store(true, Ordering::SeqCst);
        let acme = server("1111111111111111");

        // Then the session reads as signed out
        assert_eq!(fake.open().read(&acme), None);

        // Given an item that does not hold a session
        fake.failing.store(false, Ordering::SeqCst);
        fake.store("session:1111111111111111", "not json");

        // Then it reads as signed out too
        assert_eq!(fake.open().read(&acme), None);
    }

    #[test]
    fn a_failed_write_keeps_the_previous_session() {
        // Given a signed-in keychain
        let fake = FakeKeychain::default();
        let keychain = fake.open();
        let acme = server("1111111111111111");
        keychain.write(&acme, session("ols_one")).unwrap();

        // When the next write fails
        fake.failing.store(true, Ordering::SeqCst);
        let failed = keychain.write(&acme, session("ols_two"));

        // Then the caller sees the failure and the stored session is unchanged
        assert!(failed.is_err());
        assert_eq!(keychain.read(&acme), Some(session("ols_one")));
    }

    #[test]
    fn a_secret_service_without_a_default_collection_gets_one_and_keeps_the_session() {
        // Given a Linux desktop whose Secret Service has no default collection
        let fake = FakeKeychain::default();
        fake.no_default_collection.store(true, Ordering::SeqCst);
        let keychain =
            fake.open_on_linux(|fake| Ok(fake.no_default_collection.swap(false, Ordering::SeqCst)));
        let acme = server("1111111111111111");

        // When a sign-in writes a session
        keychain.write(&acme, session("ols_one")).unwrap();

        // Then the session is stored and survives a restart
        assert_eq!(
            fake.item("session:1111111111111111").as_deref(),
            Some(r#"{"session":"ols_one"}"#)
        );
        assert_eq!(fake.open().read(&acme), Some(session("ols_one")));
    }

    #[test]
    fn a_refused_write_with_a_default_collection_present_reports_the_failure() {
        // Given a Secret Service that has a default collection but refuses the write
        let fake = FakeKeychain::default();
        fake.failing.store(true, Ordering::SeqCst);
        let keychain = fake.open_on_linux(|_| Ok(false));
        let acme = server("1111111111111111");

        // When a sign-in writes a session
        let failed = keychain.write(&acme, session("ols_one"));

        // Then the write fails as a retryable failure and nothing is stored
        assert!(matches!(failed, Err(SessionWriteError::Failed { .. })));
        assert_eq!(fake.accounts(), Vec::<String>::new());
    }

    #[test]
    fn a_dismissed_keyring_creation_fails_the_write_without_storing_it() {
        // Given a Secret Service with no default collection, whose creation prompt the user dismisses
        let fake = FakeKeychain::default();
        fake.no_default_collection.store(true, Ordering::SeqCst);
        let keychain = fake.open_on_linux(|_| {
            Err(SessionWriteError::Failed {
                message: "Secret Service: unlock prompt was dismissed".to_string(),
            })
        });
        let acme = server("1111111111111111");

        // When a sign-in writes a session
        let failed = keychain.write(&acme, session("ols_one"));

        // Then the write fails as a retryable failure and nothing is stored
        assert!(matches!(failed, Err(SessionWriteError::Failed { .. })));
        assert_eq!(fake.accounts(), Vec::<String>::new());
        assert_eq!(keychain.read(&acme), None);
    }

    #[test]
    fn a_desktop_without_a_secret_service_reports_no_secret_storage_to_the_ui() {
        // Given a Linux desktop where nothing provides the Secret Service
        let fake = FakeKeychain::default();
        fake.no_default_collection.store(true, Ordering::SeqCst);
        let keychain = fake.open_on_linux(|_| {
            Err(SessionWriteError::NoSecretStorage {
                message: "The name org.freedesktop.secrets was not provided".to_string(),
            })
        });
        let acme = server("1111111111111111");

        // When a sign-in writes a session
        let failed = keychain.write(&acme, session("ols_one")).unwrap_err();

        // Then the UI receives the kind it shows the install-a-keyring message for
        assert_eq!(
            serde_json::to_value(&failed).unwrap()["kind"],
            serde_json::json!("noSecretStorage")
        );
        assert_eq!(fake.accounts(), Vec::<String>::new());
    }

    #[test]
    fn the_ui_commands_reach_only_the_connected_servers_session_and_daemons() {
        // Given the app with two added servers, registered with the commands the UI invokes
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![
                session_keychain_read,
                session_keychain_write,
                session_keychain_clear,
                crate::server_registry::servers_add,
                crate::server_registry::servers_activate,
                crate::server_registry::servers_active,
            ])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let fake = FakeKeychain::default();
        tauri::Manager::manage(&app, Arc::new(fake.open()));
        let registry_path = std::env::temp_dir()
            .join(format!("session-keychain-{}", uuid::Uuid::new_v4()))
            .join("servers.json");
        tauri::Manager::manage(&app, ServerRegistry::new(registry_path));
        tauri::Manager::manage(&app, crate::daemon::DaemonManager::new());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let invoke = |command: &str, body: serde_json::Value| {
            crate::invoke_command_for_test(&window, command, body)
                .map(|response| response.deserialize::<serde_json::Value>().unwrap())
        };
        let add = |base_url: String| -> String {
            invoke(
                "servers_add",
                serde_json::json!({ "baseUrl": base_url, "label": "" }),
            )
            .unwrap()["profile"]["id"]
                .as_str()
                .unwrap()
                .to_string()
        };
        let connect_to = |id: &str| {
            invoke("servers_activate", serde_json::json!({ "id": id })).unwrap();
            invoke("servers_active", serde_json::json!({})).unwrap();
        };
        let read = || invoke("session_keychain_read", serde_json::json!({})).unwrap();
        let write = |token: &str| {
            invoke(
                "session_keychain_write",
                serde_json::json!({ "session": { "session": token } }),
            )
        };
        let first = add(stub_servers::discovery());
        let second = add(stub_servers::discovery());

        // When no server is connected yet
        // Then the UI reads as signed out and cannot store a session
        assert_eq!(read(), serde_json::Value::Null);
        assert!(write("ols_nowhere").is_err());

        // When the UI signs in on the first server, then switches to the second and signs in
        let daemons = tauri::Manager::state::<crate::daemon::DaemonManager>(&app);
        let connected = || {
            tauri::Manager::state::<ServerRegistry>(&app)
                .current()
                .unwrap()
        };
        connect_to(&first);
        write("ols_first").unwrap();
        let first_server = connected();
        test_daemons::run(&daemons, &first_server, "user-1");
        invoke("servers_activate", serde_json::json!({ "id": second })).unwrap();

        // Then a page still open after the switch reads as signed out
        assert_eq!(read(), serde_json::Value::Null);

        connect_to(&second);
        assert_eq!(read(), serde_json::Value::Null);
        write("ols_second").unwrap();
        let second_server = connected();
        test_daemons::run(&daemons, &second_server, "user-1");
        test_daemons::run(&daemons, &second_server, "user-2");

        // When the user signs out of the second server and switches back
        invoke("session_keychain_clear", serde_json::json!({})).unwrap();
        assert_eq!(read(), serde_json::Value::Null);
        connect_to(&first);

        // Then the second server's daemons stopped and the first server's daemon still runs
        assert!(!test_daemons::is_running(
            &daemons,
            &second_server,
            "user-1"
        ));
        assert!(!test_daemons::is_running(
            &daemons,
            &second_server,
            "user-2"
        ));
        assert!(test_daemons::is_running(&daemons, &first_server, "user-1"));
        daemons.stop_all_daemons();

        // And the first server is still signed in, and only its item remains
        assert_eq!(read(), serde_json::json!({ "session": "ols_first" }));
        assert_eq!(fake.accounts(), vec![format!("session:{first}")]);
    }
}
