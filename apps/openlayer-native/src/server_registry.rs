//! The openlayer servers this app can use. `servers.json` in the app data directory is the only
//! store and stays hand-editable, so every command reads it fresh and replaces it whole.
//! A hand edit takes effect at the next `servers_active`, which reconnects to the active server.
//! A server's origins exist only inside a `ConnectedServer`. Its fields are private and only
//! `connect` builds one, after the server's contract hash matched the app's and every discovered
//! origin passed `discovered_origin`, so no sign-in or sync can reach an incompatible server.

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use reqwest::{redirect, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::State;

pub const APP_CONTRACT_HASH: &str = env!("OPENLAYER_CONTRACT_HASH");

/// Covers DNS, TLS and the whole response, so a server that stalls reads as unreachable instead of
/// holding the add-server screen open.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// A discovery document is a few hundred bytes. The cap keeps a hostile server from filling memory.
const MAX_DISCOVERY_BYTES: usize = 64 * 1024;
const STORE_VERSION: u32 = 1;

/// The first 16 hex digits of the SHA-256 of the normalized base URL. It keys a server's local
/// storage, Keychain entry and state directory, so it must be stable and filesystem-safe, which is
/// why an id arriving over IPC or from a hand-edit must be exactly 16 lowercase hex digits.
#[cfg_attr(test, derive(ts_rs::TS), ts(type = "string"))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ServerId(String);

impl ServerId {
    fn of(base_url: &str) -> Self {
        let digest = Sha256::digest(base_url.as_bytes());
        Self(
            digest[..8]
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
        )
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for ServerId {
    type Error = String;

    fn try_from(value: String) -> Result<Self, String> {
        if value.len() == 16
            && value
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        {
            Ok(Self(value))
        } else {
            Err("A server id is 16 lowercase hex digits.".to_string())
        }
    }
}

impl From<ServerId> for String {
    fn from(id: ServerId) -> String {
        id.0
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "StoredProfile")]
pub struct ServerProfile {
    id: ServerId,
    /// An origin such as `https://openlayer.acme.example`, with no trailing slash.
    base_url: String,
    label: String,
}

/// A hand-written entry needs only `baseUrl` and `label`. The id is always derived again, so a
/// hand-edit cannot give two URLs the same id or one URL two ids.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProfile {
    base_url: String,
    label: String,
}

impl TryFrom<StoredProfile> for ServerProfile {
    type Error = String;

    fn try_from(stored: StoredProfile) -> Result<Self, String> {
        let base_url = normalize_base_url(&stored.base_url).map_err(|reason| {
            format!(
                "{} is refused. {reason}",
                without_userinfo(&stored.base_url)
            )
        })?;
        Ok(ServerProfile::from_normalized(base_url, &stored.label))
    }
}

impl ServerProfile {
    pub fn new(base_url: &str, label: &str) -> Result<Self, RegistryError> {
        let normalized =
            normalize_base_url(base_url).map_err(|reason| RegistryError::InvalidBaseUrl {
                base_url: without_userinfo(base_url),
                label: label.to_string(),
                reason,
            })?;
        Ok(Self::from_normalized(normalized, label))
    }

    pub fn id(&self) -> &ServerId {
        &self.id
    }

    fn from_normalized(base_url: String, label: &str) -> Self {
        let label = match label.trim() {
            "" => Url::parse(&base_url)
                .ok()
                .and_then(|url| url.host_str().map(str::to_string))
                .unwrap_or_else(|| base_url.clone()),
            label => label.to_string(),
        };
        Self {
            id: ServerId::of(&base_url),
            base_url,
            label,
        }
    }
}

/// Parses an origin under the rules both a typed base URL and a discovered origin follow. Plain
/// http is accepted only for loopback, where local stubs and devstacks run, so a session token
/// never travels in cleartext. A path is refused rather than stripped, since stripping it would
/// silently point at a different server than the one named.
fn parse_origin(input: &str) -> Result<Url, String> {
    let mut url = Url::parse(input.trim()).map_err(|error| {
        format!("This is not a full URL ({error}). Use one such as https://openlayer.example.com.")
    })?;
    // `x.com.` and `x.com` are one host, and must be one server.
    if let Some(host) = url.host_str().and_then(|host| host.strip_suffix('.')) {
        let host = host.to_string();
        url.set_host(Some(&host))
            .map_err(|error| format!("This is not a full URL ({error})."))?;
    }
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    match url.scheme() {
        "https" => {}
        "http" if loopback => {}
        _ => return Err("Use https. Plain http works only for localhost.".to_string()),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Remove the user name and password.".to_string());
    }
    if url.port() == Some(0) {
        return Err("Use a real port. Port 0 cannot be reached.".to_string());
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(
            "Use an origin with no path, query or fragment, such as https://openlayer.example.com."
                .to_string(),
        );
    }
    Ok(url)
}

fn normalize_base_url(input: &str) -> Result<String, String> {
    parse_origin(input).map(|url| url.origin().ascii_serialization())
}

/// Error messages echo what the user typed, but never a password typed into the URL.
fn without_userinfo(input: &str) -> String {
    let start = input.find("://").map_or(0, |index| index + 3);
    let authority_end = input[start..]
        .find(['/', '?', '#'])
        .map_or(input.len(), |index| start + index);
    match input[start..authority_end].rfind('@') {
        Some(at) => format!("{}{}", &input[..start], &input[start + at + 1..]),
        None => input.to_string(),
    }
}

/// A URL origin from a discovery document, kept with no trailing slash so the UI can append paths.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(transparent)]
pub struct Origin(String);

impl Origin {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// A discovered origin must live on the server's own host, on any port. The rule keeps a server
/// from sending the session token elsewhere.
fn discovered_origin(field: &str, value: &str, base_host: &str) -> Result<Origin, String> {
    let url = parse_origin(value)
        .map_err(|reason| format!("The discovery document's {field} is refused. {reason}"))?;
    match url.host_str() {
        Some(host) if host == base_host => Ok(Origin(url.origin().ascii_serialization())),
        host => Err(format!(
            "The discovery document's {field} is on {}, not on the server's host {base_host}.",
            host.unwrap_or("no host")
        )),
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerOrigins {
    api_origin: Origin,
    sync_origin: Origin,
    app_origin: Origin,
}

impl ServerOrigins {
    fn discovered(document: &DiscoveryDocument, base_url: &str) -> Result<Self, String> {
        let base_host = Url::parse(base_url)
            .ok()
            .and_then(|url| url.host_str().map(str::to_string))
            .unwrap_or_default();
        Ok(Self {
            api_origin: discovered_origin("apiOrigin", &document.api_origin, &base_host)?,
            sync_origin: discovered_origin("syncOrigin", &document.sync_origin, &base_host)?,
            app_origin: discovered_origin("appOrigin", &document.app_origin, &base_host)?,
        })
    }

    pub fn api_origin(&self) -> &Origin {
        &self.api_origin
    }

    pub fn sync_origin(&self) -> &Origin {
        &self.sync_origin
    }

    pub fn app_origin(&self) -> &Origin {
        &self.app_origin
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscoveryDocument {
    contract_hash: String,
    api_origin: String,
    sync_origin: String,
    app_origin: String,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedServer {
    profile: ServerProfile,
    origins: ServerOrigins,
}

impl ConnectedServer {
    pub fn profile(&self) -> &ServerProfile {
        &self.profile
    }

    pub fn origins(&self) -> &ServerOrigins {
        &self.origins
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ConnectError {
    Unreachable {
        reason: String,
    },
    NotOpenlayer {
        reason: String,
    },
    IncompatibleContract {
        server_hash: String,
        app_hash: String,
    },
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveServer {
    profile: ServerProfile,
    connection: Connection,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Connection {
    Connected {
        origins: ServerOrigins,
    },
    #[serde(untagged)]
    Failed(ConnectError),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RegistryError {
    InvalidBaseUrl {
        base_url: String,
        label: String,
        reason: String,
    },
    UnknownServer {
        id: ServerId,
    },
    /// `servers.json` did not parse or broke a rule. The file is left as it is. A broken rule, such
    /// as a server listed twice or an unsupported version, belongs to the whole file and has no line.
    Malformed {
        path: String,
        line: Option<usize>,
        column: Option<usize>,
        message: String,
    },
    Storage {
        path: String,
        message: String,
    },
    #[serde(untagged)]
    Connect(ProfiledConnectError),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, PartialEq, Serialize)]
pub struct ProfiledConnectError {
    profile: ServerProfile,
    #[serde(flatten)]
    error: ConnectError,
}

pub async fn connect(profile: ServerProfile) -> Result<ConnectedServer, ConnectError> {
    let discovery_url = format!("{}/.well-known/openlayer", profile.base_url);
    let unreachable = |error: reqwest::Error| ConnectError::Unreachable {
        reason: format!("Could not reach {discovery_url}. {}.", error_chain(&error)),
    };
    let too_large = || ConnectError::NotOpenlayer {
        reason: format!("The response at {discovery_url} is larger than 64 KiB."),
    };
    // A redirect could hand discovery, and later the session token, to another host.
    let mut response = reqwest::Client::builder()
        .timeout(CONNECT_TIMEOUT)
        .redirect(redirect::Policy::none())
        .build()
        .map_err(unreachable)?
        .get(&discovery_url)
        .send()
        .await
        .map_err(unreachable)?;
    let status = response.status();
    if status.is_server_error() {
        return Err(ConnectError::Unreachable {
            reason: format!("The server answered HTTP {status} at {discovery_url}."),
        });
    }
    if status.is_redirection() {
        return Err(ConnectError::NotOpenlayer {
            reason: format!(
                "The server answered HTTP {status} at {discovery_url}. Discovery does not follow redirects, so use the server's own URL."
            ),
        });
    }
    if !status.is_success() {
        return Err(ConnectError::NotOpenlayer {
            reason: format!("The server answered HTTP {status} at {discovery_url}."),
        });
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_DISCOVERY_BYTES as u64)
    {
        return Err(too_large());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
        if body.len() + chunk.len() > MAX_DISCOVERY_BYTES {
            return Err(too_large());
        }
        body.extend_from_slice(&chunk);
    }
    let document: DiscoveryDocument =
        serde_json::from_slice(&body).map_err(|error| ConnectError::NotOpenlayer {
            reason: format!(
                "The response at {discovery_url} is not an openlayer discovery document ({error})."
            ),
        })?;
    if document.contract_hash != APP_CONTRACT_HASH {
        return Err(ConnectError::IncompatibleContract {
            server_hash: document.contract_hash,
            app_hash: APP_CONTRACT_HASH.to_string(),
        });
    }
    let origins = ServerOrigins::discovered(&document, &profile.base_url)
        .map_err(|reason| ConnectError::NotOpenlayer { reason })?;
    Ok(ConnectedServer { profile, origins })
}

/// reqwest's top message omits the cause, such as the DNS or TLS failure the user can act on.
/// Some layers already print their source, so a cause the message holds is not repeated.
fn error_chain(error: &dyn std::error::Error) -> String {
    let mut message = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        let cause_message = cause.to_string();
        if !message.contains(&cause_message) {
            message = format!("{message}: {cause_message}");
        }
        source = cause.source();
    }
    message
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "UncheckedServersFile")]
pub struct ServersFile {
    version: u32,
    pub active: Option<ServerId>,
    pub servers: Vec<ServerProfile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UncheckedServersFile {
    version: u32,
    active: Option<ServerId>,
    servers: Vec<ServerProfile>,
}

impl TryFrom<UncheckedServersFile> for ServersFile {
    type Error = String;

    fn try_from(file: UncheckedServersFile) -> Result<Self, String> {
        if file.version != STORE_VERSION {
            return Err(format!(
                "Version {} is not supported. This app reads version {STORE_VERSION}.",
                file.version
            ));
        }
        for (index, profile) in file.servers.iter().enumerate() {
            if file.servers[..index]
                .iter()
                .any(|seen| seen.id == profile.id)
            {
                return Err(format!("Server {} is listed twice.", profile.base_url));
            }
        }
        if let Some(active) = &file.active {
            if !file.servers.iter().any(|profile| &profile.id == active) {
                return Err(format!("Active server {} is not in the list.", active.0));
            }
        }
        Ok(Self {
            version: file.version,
            active: file.active,
            servers: file.servers,
        })
    }
}

impl ServersFile {
    fn empty() -> Self {
        Self {
            version: STORE_VERSION,
            active: None,
            servers: Vec::new(),
        }
    }
}

/// The last `ConnectedServer` produced for the active server. `generation` moves on every change of
/// the active server, so a connect that started before the change cannot store a stale server.
#[derive(Default)]
struct CurrentServer {
    generation: u64,
    connected: Option<ConnectedServer>,
}

pub struct ServerRegistry {
    path: PathBuf,
    /// Serializes this process's read-modify-write cycles. A hand-edit during one is overwritten.
    writing: Mutex<()>,
    /// Lets synchronous callers, such as the CSP hook, read the active server without I/O.
    current: Mutex<CurrentServer>,
}

impl ServerRegistry {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            writing: Mutex::new(()),
            current: Mutex::new(CurrentServer::default()),
        }
    }

    pub fn current(&self) -> Option<ConnectedServer> {
        self.lock_current().connected.clone()
    }

    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "C5 and C6 read the active server through these")
    )]
    pub fn active_id(&self) -> Result<Option<ServerId>, RegistryError> {
        Ok(self.load()?.active)
    }

    fn lock_current(&self) -> std::sync::MutexGuard<'_, CurrentServer> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn current_generation(&self) -> u64 {
        self.lock_current().generation
    }

    fn store_current(&self, generation: u64, connected: Option<ConnectedServer>) {
        let mut current = self.lock_current();
        if current.generation == generation {
            current.connected = connected;
        }
    }

    fn clear_current(&self) {
        let mut current = self.lock_current();
        current.generation += 1;
        current.connected = None;
    }

    fn storage_error(&self, error: std::io::Error) -> RegistryError {
        RegistryError::Storage {
            path: self.path.display().to_string(),
            message: error.to_string(),
        }
    }

    pub fn load(&self) -> Result<ServersFile, RegistryError> {
        let bytes = match std::fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(ServersFile::empty())
            }
            Err(error) => return Err(self.storage_error(error)),
        };
        serde_json::from_slice(&bytes).map_err(|error| RegistryError::Malformed {
            path: self.path.display().to_string(),
            line: (error.line() > 0).then_some(error.line()),
            column: (error.line() > 0).then_some(error.column()),
            message: error.to_string(),
        })
    }

    /// A crash mid-write leaves either the old file or the new one, never a torn file. Syncing the
    /// directory makes the rename itself survive a power loss.
    fn save(&self, file: &ServersFile) -> Result<(), RegistryError> {
        let temp_path = self.path.with_extension("json.tmp");
        let mut bytes = serde_json::to_vec_pretty(file).expect("ServersFile always serializes");
        bytes.push(b'\n');
        let write = || -> std::io::Result<()> {
            let directory = self.path.parent();
            if let Some(directory) = directory {
                std::fs::create_dir_all(directory)?;
            }
            let mut temp = std::fs::File::create(&temp_path)?;
            std::io::Write::write_all(&mut temp, &bytes)?;
            temp.sync_all()?;
            std::fs::rename(&temp_path, &self.path)?;
            if let Some(directory) = directory {
                std::fs::File::open(directory)?.sync_all()?;
            }
            Ok(())
        };
        write().map_err(|error| self.storage_error(error))
    }

    fn update<T>(
        &self,
        change: impl FnOnce(&mut ServersFile) -> Result<T, RegistryError>,
    ) -> Result<T, RegistryError> {
        let _writing = self.writing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut file = self.load()?;
        let result = change(&mut file)?;
        self.save(&file)?;
        Ok(result)
    }

    /// Stores the server only after it passed discovery and the contract check. Adding a server
    /// that is already listed updates its label, unless the new label is empty. The file is read
    /// first, so a malformed file is reported before any request leaves the machine.
    pub async fn add(&self, base_url: &str, label: &str) -> Result<ConnectedServer, RegistryError> {
        let mut profile = ServerProfile::new(base_url, label)?;
        let generation = self.current_generation();
        let listed = self
            .load()?
            .servers
            .into_iter()
            .find(|listed| listed.id == profile.id);
        if let (Some(listed), "") = (listed, label.trim()) {
            profile.label = listed.label;
        }
        let connected = connect(profile.clone())
            .await
            .map_err(|error| RegistryError::Connect(ProfiledConnectError { profile, error }))?;
        let is_active = self.update(|file| {
            match file
                .servers
                .iter_mut()
                .find(|listed| listed.id == connected.profile.id)
            {
                Some(listed) => listed.label = connected.profile.label.clone(),
                None => file.servers.push(connected.profile.clone()),
            }
            Ok(file.active.as_ref() == Some(&connected.profile.id))
        })?;
        if is_active {
            self.store_current(generation, Some(connected.clone()));
        }
        Ok(connected)
    }

    pub fn remove(&self, id: &ServerId) -> Result<(), RegistryError> {
        let removed_active = self.update(|file| {
            let listed = file.servers.len();
            file.servers.retain(|profile| &profile.id != id);
            if file.servers.len() == listed {
                return Err(RegistryError::UnknownServer { id: id.clone() });
            }
            let removed_active = file.active.as_ref() == Some(id);
            if removed_active {
                file.active = None;
            }
            Ok(removed_active)
        })?;
        if removed_active {
            self.clear_current();
        }
        Ok(())
    }

    pub fn activate(&self, id: ServerId) -> Result<(), RegistryError> {
        self.update(|file| {
            if !file.servers.iter().any(|profile| profile.id == id) {
                return Err(RegistryError::UnknownServer { id });
            }
            file.active = Some(id);
            Ok(())
        })?;
        self.clear_current();
        Ok(())
    }

    /// Connects to the active server, so a server that changed its contract since it was added is
    /// refused here, before the UI signs in or syncs.
    pub async fn active(&self) -> Result<Option<ActiveServer>, RegistryError> {
        let generation = self.current_generation();
        let file = self.load()?;
        let Some(active) = file.active else {
            self.store_current(generation, None);
            return Ok(None);
        };
        let profile = file
            .servers
            .into_iter()
            .find(|profile| profile.id == active)
            .expect("ServersFile guarantees the active id is listed");
        let connected = connect(profile.clone()).await;
        self.store_current(generation, connected.as_ref().ok().cloned());
        let connection = match connected {
            Ok(connected) => Connection::Connected {
                origins: connected.origins,
            },
            Err(error) => Connection::Failed(error),
        };
        Ok(Some(ActiveServer {
            profile,
            connection,
        }))
    }
}

#[tauri::command]
pub async fn servers_list(
    registry: State<'_, ServerRegistry>,
) -> Result<ServersFile, RegistryError> {
    registry.load()
}

#[tauri::command]
pub async fn servers_add(
    registry: State<'_, ServerRegistry>,
    base_url: String,
    label: String,
) -> Result<ConnectedServer, RegistryError> {
    registry.add(&base_url, &label).await
}

#[tauri::command]
pub async fn servers_remove(
    registry: State<'_, ServerRegistry>,
    id: ServerId,
) -> Result<(), RegistryError> {
    registry.remove(&id)
}

#[tauri::command]
pub async fn servers_activate(
    registry: State<'_, ServerRegistry>,
    id: ServerId,
) -> Result<(), RegistryError> {
    registry.activate(id)
}

/// A refused server is never connected again, and the UI can stop daemons only on a connected
/// server, so this stops the refused server's daemons. An unreachable server keeps them, since it
/// may come back.
#[tauri::command]
pub async fn servers_active(
    registry: State<'_, ServerRegistry>,
    daemons: State<'_, crate::daemon::DaemonManager>,
) -> Result<Option<ActiveServer>, RegistryError> {
    let active = registry.active().await?;
    if let Some(ActiveServer {
        profile,
        connection:
            Connection::Failed(
                ConnectError::NotOpenlayer { .. } | ConnectError::IncompatibleContract { .. },
            ),
    }) = &active
    {
        let daemons = daemons.inner().clone();
        let id = profile.id.clone();
        match crate::run_off_main_thread(move || daemons.stop_server_daemons(id.as_str())).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) | Err(error) => log::warn!(
                "Could not stop the daemons of refused server {}: {error}",
                profile.id.as_str()
            ),
        }
    }
    Ok(active)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::path::Path;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// Answers every request on a loopback port with one canned raw HTTP response, and counts the
    /// requests it received.
    fn stub_responding(response: String) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(AtomicUsize::new(0));
        let counter = requests.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request);
                counter.fetch_add(1, Ordering::SeqCst);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (base_url, requests)
    }

    fn stub_server(status: &str, body: String) -> String {
        stub_responding(format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        ))
        .0
    }

    fn discovery_body_with_api_origin(contract_hash: &str, api_origin: &str) -> String {
        serde_json::json!({
            "apiOrigin": api_origin,
            "syncOrigin": "http://127.0.0.1:8446",
            "appOrigin": "http://127.0.0.1",
            "contractHash": contract_hash,
        })
        .to_string()
    }

    fn discovery_body(contract_hash: &str) -> String {
        discovery_body_with_api_origin(contract_hash, "http://127.0.0.1:8445/")
    }

    fn closed_port_url() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", listener.local_addr().unwrap())
    }

    fn registry_in_temp_dir() -> (ServerRegistry, PathBuf) {
        let directory =
            std::env::temp_dir().join(format!("server-registry-{}", uuid::Uuid::new_v4()));
        let path = directory.join("servers.json");
        (ServerRegistry::new(path.clone()), path)
    }

    fn write_file(path: &Path, contents: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    fn connect_error(result: Result<ConnectedServer, RegistryError>) -> ConnectError {
        match result {
            Err(RegistryError::Connect(ProfiledConnectError { error, .. })) => error,
            other => panic!("expected a connect error, got {other:?}"),
        }
    }

    fn not_openlayer_reason(result: Result<ConnectedServer, RegistryError>) -> String {
        match connect_error(result) {
            ConnectError::NotOpenlayer { reason } => reason,
            other => panic!("expected NotOpenlayer, got {other:?}"),
        }
    }

    #[test]
    fn server_registry_normalizes_case_trailing_slash_default_port_and_trailing_dot_to_one_id() {
        let variants = [
            "https://openlayer.acme.example",
            "https://openlayer.acme.example/",
            "HTTPS://OpenLayer.Acme.EXAMPLE/",
            " https://openlayer.acme.example:443 ",
            "https://openlayer.acme.example.",
            "https://openlayer.acme.example./",
        ];
        let profiles: Vec<_> = variants
            .iter()
            .map(|url| ServerProfile::new(url, "").unwrap())
            .collect();
        for (variant, profile) in variants.iter().zip(&profiles) {
            assert_eq!(
                profile.base_url, "https://openlayer.acme.example",
                "{variant}"
            );
            assert_eq!(profile.id, profiles[0].id, "{variant}");
            assert_eq!(profile.label, "openlayer.acme.example", "{variant}");
        }
        assert_eq!(profiles[0].id.0.len(), 16);
        assert!(profiles[0].id.0.chars().all(|c| c.is_ascii_hexdigit()));

        let globex = ServerProfile::new("https://openlayer.globex.example", "Globex").unwrap();
        assert_ne!(globex.id, profiles[0].id);
        assert_eq!(globex.label, "Globex");
    }

    #[test]
    fn server_registry_rejects_base_urls_that_are_not_a_plain_origin() {
        for input in [
            "openlayer.acme.example",
            "http://openlayer.acme.example",
            "https://openlayer.acme.example/app",
            "https://openlayer.acme.example/?next=1",
            "https://user:secret@openlayer.acme.example",
            "ftp://openlayer.acme.example",
        ] {
            assert!(
                matches!(
                    ServerProfile::new(input, "x"),
                    Err(RegistryError::InvalidBaseUrl { .. })
                ),
                "{input} should be rejected"
            );
        }
        assert!(ServerProfile::new("http://127.0.0.1:8080", "local").is_ok());
    }

    #[test]
    fn server_registry_never_echoes_a_password_from_the_input() {
        // Given URLs with a user name and password, typed or hand-written into servers.json
        for input in [
            "https://user:secret@openlayer.acme.example",
            "ftp://user:secret@openlayer.acme.example/path",
            "user:secret@openlayer.acme.example",
        ] {
            // When the base URL is refused, then the error names the URL without the password
            let error = ServerProfile::new(input, "Mine").unwrap_err();
            let json = serde_json::to_string(&error).unwrap();
            assert!(!json.contains("secret"), "{json}");
            assert!(json.contains("openlayer.acme.example"), "{json}");
            assert!(json.contains("\"label\":\"Mine\""), "{json}");
        }

        let (registry, path) = registry_in_temp_dir();
        write_file(
            &path,
            r#"{"version":1,"active":null,"servers":[{"baseUrl":"http://user:secret@plain.example","label":"P"}]}"#,
        );
        match registry.load().unwrap_err() {
            RegistryError::Malformed { message, .. } => {
                assert!(!message.contains("secret"), "{message}");
                assert!(message.contains("http://plain.example"), "{message}");
            }
            other => panic!("expected Malformed, got {other:?}"),
        }
    }

    #[test]
    fn server_registry_accepts_only_sixteen_lowercase_hex_digits_as_a_server_id() {
        assert_eq!(
            serde_json::from_str::<ServerId>("\"0123456789abcdef\"").unwrap(),
            ServerId("0123456789abcdef".to_string())
        );
        for input in [
            "\"0123456789ABCDEF\"",
            "\"0123456789abcde\"",
            "\"0123456789abcdef0\"",
            "\"../../../../etc/x\"",
            "\"0123456789abcdeg\"",
            "\"\"",
            "16",
        ] {
            assert!(
                serde_json::from_str::<ServerId>(input).is_err(),
                "{input} should be rejected"
            );
        }
    }

    #[test]
    fn server_registry_refuses_discovered_origins_that_could_leak_the_session() {
        let base_host = "openlayer.example.com";
        for (value, expected) in [
            ("http://openlayer.example.com:8445", "Use https"),
            ("ws://openlayer.example.com:8445", "Use https"),
            ("ftp://openlayer.example.com", "Use https"),
            ("https://openlayer.example.com/api", "no path"),
            ("https://openlayer.example.com/?x=1", "no path"),
            ("https://openlayer.example.com/#x", "no path"),
            (
                "https://u:p@openlayer.example.com",
                "user name and password",
            ),
            ("https://openlayer.example.com:0", "Port 0"),
            ("https://attacker.example", "not on the server's host"),
            (
                "https://evil.openlayer.example.com",
                "not on the server's host",
            ),
            ("not a url", "not a full URL"),
        ] {
            let reason = discovered_origin("apiOrigin", value, base_host).unwrap_err();
            assert!(reason.contains("apiOrigin"), "{value}: {reason}");
            assert!(reason.contains(expected), "{value}: {reason}");
            assert!(reason.ends_with('.'), "{value}: {reason}");
        }

        assert_eq!(
            discovered_origin(
                "apiOrigin",
                "https://OpenLayer.example.com.:8445/",
                base_host
            )
            .unwrap()
            .as_str(),
            "https://openlayer.example.com:8445"
        );
        assert_eq!(
            discovered_origin("syncOrigin", "http://127.0.0.1:3001", "127.0.0.1")
                .unwrap()
                .as_str(),
            "http://127.0.0.1:3001"
        );
    }

    #[test]
    fn server_registry_writes_the_file_whole_and_leaves_no_temp_file() {
        // Given an empty registry, when a server is listed and activated
        let (registry, path) = registry_in_temp_dir();
        let profile = ServerProfile::new("https://openlayer.acme.example", "Acme").unwrap();
        registry
            .update(|file| {
                file.servers.push(profile.clone());
                Ok(())
            })
            .unwrap();
        registry.activate(profile.id.clone()).unwrap();

        // Then servers.json holds the documented shape and the temp file is gone
        let written: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            written,
            serde_json::json!({
                "version": 1,
                "active": profile.id.0,
                "servers": [{ "id": profile.id.0, "baseUrl": "https://openlayer.acme.example", "label": "Acme" }],
            })
        );
        assert!(!path.with_extension("json.tmp").exists());
        assert_eq!(registry.active_id().unwrap(), Some(profile.id.clone()));

        // And removing the active server clears active
        registry.remove(&profile.id).unwrap();
        assert_eq!(registry.load().unwrap(), ServersFile::empty());
    }

    #[test]
    fn server_registry_reports_an_unknown_server_on_remove_and_leaves_the_file_untouched() {
        let (registry, path) = registry_in_temp_dir();
        let contents = r#"{"version":1,"active":null,"servers":[{"baseUrl":"https://a.example","label":"A"}]}"#;
        write_file(&path, contents);
        let unknown = ServerProfile::new("https://b.example", "").unwrap().id;

        assert_eq!(
            registry.remove(&unknown),
            Err(RegistryError::UnknownServer { id: unknown })
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), contents);
    }

    #[test]
    fn server_registry_reads_a_hand_written_entry_without_an_id() {
        let (registry, path) = registry_in_temp_dir();
        write_file(
            &path,
            r#"{"version":1,"active":null,"servers":[{"baseUrl":"https://OpenLayer.globex.example/","label":"Globex"}]}"#,
        );

        let file = registry.load().unwrap();

        assert_eq!(
            file.servers,
            vec![ServerProfile::new("https://openlayer.globex.example", "Globex").unwrap()]
        );
    }

    fn assert_malformed_and_untouched(
        path: &Path,
        registry: &ServerRegistry,
        contents: &str,
        line: Option<usize>,
    ) {
        write_file(path, contents);

        let error = registry
            .activate(
                ServerProfile::new("https://openlayer.acme.example", "")
                    .unwrap()
                    .id,
            )
            .unwrap_err();

        match error {
            RegistryError::Malformed {
                line: reported,
                message,
                ..
            } => {
                assert_eq!(reported, line, "{message}");
            }
            other => panic!("expected Malformed, got {other:?}"),
        }
        assert_eq!(std::fs::read_to_string(path).unwrap(), contents);
    }

    #[test]
    fn server_registry_reports_a_malformed_file_with_its_line_and_leaves_it_untouched() {
        let (registry, path) = registry_in_temp_dir();
        assert_malformed_and_untouched(
            &path,
            &registry,
            "{\n  \"version\": 1,\n  \"active\": nul,\n  \"servers\": []\n}\n",
            Some(3),
        );
        assert_malformed_and_untouched(
            &path,
            &registry,
            "{\n  \"version\": 1,\n  \"active\": null,\n  \"servers\": [\n    { \"baseUrl\": \"http://plain.example\", \"label\": \"Plain\" }\n  ]\n}\n",
            // serde_json places an entry's rule error at the token after the entry; the message names the URL.
            Some(6),
        );
        assert_malformed_and_untouched(
            &path,
            &registry,
            "{\n  \"version\": 1,\n  \"active\": \"NOT-AN-ID\",\n  \"servers\": []\n}\n",
            Some(3),
        );
        assert_malformed_and_untouched(
            &path,
            &registry,
            "{\n  \"version\": 1,\n  \"active\": null,\n  \"servers\": [\n    { \"baseUrl\": \"https://a.example\", \"label\": \"A\" },\n    { \"baseUrl\": \"https://A.example/\", \"label\": \"A again\" }\n  ]\n}\n",
            None,
        );
        assert_malformed_and_untouched(
            &path,
            &registry,
            "{\"version\": 2, \"active\": null, \"servers\": []}",
            None,
        );
    }

    #[tokio::test]
    async fn server_registry_reports_a_malformed_file_on_add_before_any_request() {
        // Given a malformed servers.json and a compatible server
        let (base_url, requests) = stub_responding(format!(
            "HTTP/1.1 200 OK\r\ncontent-length: {0}\r\nconnection: close\r\n\r\n{1}",
            discovery_body(APP_CONTRACT_HASH).len(),
            discovery_body(APP_CONTRACT_HASH)
        ));
        let (registry, path) = registry_in_temp_dir();
        write_file(&path, "{ not json");

        // When the server is added
        let result = registry.add(&base_url, "Stub").await;

        // Then the file is reported, the server saw no request, and the file is unchanged
        assert!(
            matches!(result, Err(RegistryError::Malformed { .. })),
            "{result:?}"
        );
        assert_eq!(requests.load(Ordering::SeqCst), 0);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
    }

    #[tokio::test]
    async fn server_registry_adds_a_compatible_server_with_its_discovered_origins() {
        let base_url = stub_server("200 OK", discovery_body(APP_CONTRACT_HASH));
        let (registry, _) = registry_in_temp_dir();

        let connected = registry.add(&format!("{base_url}/"), "Stub").await.unwrap();
        registry.add(&base_url, "Stub renamed").await.unwrap();
        let readded = registry.add(&base_url, " ").await.unwrap();

        let origins = connected.origins();
        assert_eq!(
            [
                origins.api_origin().as_str(),
                origins.sync_origin().as_str(),
                origins.app_origin().as_str(),
            ],
            [
                "http://127.0.0.1:8445",
                "http://127.0.0.1:8446",
                "http://127.0.0.1",
            ]
        );
        assert_eq!(readded.profile().label, "Stub renamed");
        let file = registry.load().unwrap();
        assert_eq!(file.servers.len(), 1);
        assert_eq!(file.servers[0].label, "Stub renamed");
        assert_eq!(file.active, None);
        assert_eq!(
            serde_json::to_value(&connected).unwrap(),
            serde_json::json!({
                "profile": { "id": connected.profile().id.0, "baseUrl": base_url, "label": "Stub" },
                "origins": {
                    "apiOrigin": "http://127.0.0.1:8445",
                    "syncOrigin": "http://127.0.0.1:8446",
                    "appOrigin": "http://127.0.0.1",
                },
            })
        );
    }

    #[tokio::test]
    async fn server_registry_refuses_a_server_with_a_different_contract_and_writes_nothing() {
        let other_hash = "0".repeat(64);
        let base_url = stub_server("200 OK", discovery_body(&other_hash));
        let (registry, path) = registry_in_temp_dir();

        let result = registry.add(&base_url, "Old").await;
        let json = serde_json::to_value(result.as_ref().unwrap_err()).unwrap();

        assert_eq!(
            connect_error(result),
            ConnectError::IncompatibleContract {
                server_hash: other_hash.clone(),
                app_hash: APP_CONTRACT_HASH.to_string(),
            }
        );
        assert!(!path.exists());
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "incompatibleContract",
                "serverHash": other_hash,
                "appHash": APP_CONTRACT_HASH,
                "profile": {
                    "id": ServerProfile::new(&base_url, "").unwrap().id.0,
                    "baseUrl": base_url,
                    "label": "Old",
                },
            })
        );
    }

    #[tokio::test]
    async fn server_registry_refuses_a_discovery_document_with_an_unsafe_origin() {
        let (registry, path) = registry_in_temp_dir();
        for (api_origin, expected) in [
            ("https://attacker.example", "not on the server's host"),
            ("http://127.0.0.1:8445/api", "no path"),
            ("ws://127.0.0.1:8445", "Use https"),
        ] {
            let base_url = stub_server(
                "200 OK",
                discovery_body_with_api_origin(APP_CONTRACT_HASH, api_origin),
            );

            let reason = not_openlayer_reason(registry.add(&base_url, "").await);

            assert!(reason.contains("apiOrigin"), "{api_origin}: {reason}");
            assert!(reason.contains(expected), "{api_origin}: {reason}");
        }
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn server_registry_refuses_a_redirect_without_following_it() {
        // Given a server that redirects discovery to another server that would pass
        let (target, target_requests) = stub_responding(format!(
            "HTTP/1.1 200 OK\r\ncontent-length: {0}\r\nconnection: close\r\n\r\n{1}",
            discovery_body(APP_CONTRACT_HASH).len(),
            discovery_body(APP_CONTRACT_HASH)
        ));
        let target = target.replace("127.0.0.1", "localhost");
        let redirecting = stub_responding(format!(
            "HTTP/1.1 302 Found\r\nlocation: {target}/.well-known/openlayer\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        ))
        .0;
        let (registry, path) = registry_in_temp_dir();

        // When it is added, then it is refused and the target never sees a request
        let reason = not_openlayer_reason(registry.add(&redirecting, "").await);

        assert!(reason.contains("302"), "{reason}");
        assert!(reason.contains("redirects"), "{reason}");
        assert_eq!(target_requests.load(Ordering::SeqCst), 0);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn server_registry_refuses_a_discovery_response_over_64_kib() {
        let padding = "x".repeat(MAX_DISCOVERY_BYTES);
        let body = discovery_body_with_api_origin(APP_CONTRACT_HASH, "http://127.0.0.1:8445")
            .replacen('{', &format!("{{\"padding\":\"{padding}\","), 1);
        let declared = stub_server("200 OK", body.clone());
        let undeclared = stub_responding(format!(
            "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{body}"
        ))
        .0;
        let (registry, _) = registry_in_temp_dir();

        for base_url in [declared, undeclared] {
            let reason = not_openlayer_reason(registry.add(&base_url, "").await);
            assert!(reason.contains("larger than 64 KiB"), "{reason}");
        }
    }

    #[tokio::test]
    async fn server_registry_reports_a_server_that_is_not_openlayer() {
        let missing = stub_server("404 Not Found", "<html>not here</html>".to_string());
        let not_json = stub_server("200 OK", "<html>a web page</html>".to_string());
        let (registry, _) = registry_in_temp_dir();

        for base_url in [missing, not_json] {
            let reason = not_openlayer_reason(registry.add(&base_url, "").await);
            assert!(reason.ends_with('.'), "{reason}");
        }
    }

    #[tokio::test]
    async fn server_registry_reports_a_closed_port_or_failing_server_as_unreachable() {
        let closed = closed_port_url();
        let failing = stub_server("502 Bad Gateway", String::new());
        let (registry, _) = registry_in_temp_dir();

        match connect_error(registry.add(&closed, "").await) {
            ConnectError::Unreachable { reason } => {
                assert_eq!(reason.matches("Connection refused").count(), 1, "{reason}")
            }
            other => panic!("expected Unreachable, got {other:?}"),
        }
        assert!(matches!(
            connect_error(registry.add(&failing, "").await),
            ConnectError::Unreachable { .. }
        ));
    }

    #[tokio::test]
    async fn server_registry_returns_the_active_server_with_its_connection_even_when_it_is_down() {
        let (registry, path) = registry_in_temp_dir();
        assert_eq!(registry.active().await.unwrap(), None);
        assert_eq!(
            serde_json::to_value(registry.active().await.unwrap()).unwrap(),
            serde_json::Value::Null
        );

        // Given an active server that is down
        let down = closed_port_url();
        let profile = ServerProfile::new(&down, "Down").unwrap();
        write_file(
            &path,
            &format!(
                r#"{{"version":1,"active":"{}","servers":[{{"baseUrl":"{down}","label":"Down"}}]}}"#,
                profile.id.0
            ),
        );

        // When the UI asks for the active server, then it gets the profile and why it failed
        let json = serde_json::to_value(registry.active().await.unwrap()).unwrap();
        assert_eq!(
            json["profile"],
            serde_json::json!({ "id": profile.id.0, "baseUrl": down, "label": "Down" })
        );
        assert_eq!(json["connection"]["kind"], "unreachable");
        assert!(json["connection"]["reason"]
            .as_str()
            .unwrap()
            .starts_with("Could not reach"));

        // And an active server that is up comes with its origins
        let up = stub_server("200 OK", discovery_body(APP_CONTRACT_HASH));
        let up_profile = ServerProfile::new(&up, "Up").unwrap();
        write_file(
            &path,
            &format!(
                r#"{{"version":1,"active":"{}","servers":[{{"baseUrl":"{up}","label":"Up"}}]}}"#,
                up_profile.id.0
            ),
        );
        let json = serde_json::to_value(registry.active().await.unwrap()).unwrap();
        assert_eq!(json["profile"]["label"], "Up");
        assert_eq!(
            json["connection"],
            serde_json::json!({
                "kind": "connected",
                "origins": {
                    "apiOrigin": "http://127.0.0.1:8445",
                    "syncOrigin": "http://127.0.0.1:8446",
                    "appOrigin": "http://127.0.0.1",
                },
            })
        );
    }

    #[tokio::test]
    async fn server_registry_keeps_the_current_server_in_memory_until_the_active_server_changes() {
        let up = stub_server("200 OK", discovery_body(APP_CONTRACT_HASH));
        let other = stub_server("200 OK", discovery_body(APP_CONTRACT_HASH));
        let (registry, _) = registry_in_temp_dir();
        assert_eq!(registry.current(), None);

        // Given two listed servers, adding one that is not active stores nothing
        let connected = registry.add(&up, "Up").await.unwrap();
        let other_id = registry
            .add(&other, "Other")
            .await
            .unwrap()
            .profile()
            .id
            .clone();
        assert_eq!(registry.current(), None);

        // When one is activated, nothing is current until servers_active connects to it
        registry.activate(connected.profile().id.clone()).unwrap();
        assert_eq!(registry.current(), None);
        registry.active().await.unwrap();
        assert_eq!(registry.current(), Some(connected.clone()));

        // And re-adding the active server under a new label refreshes it
        let renamed = registry.add(&up, "Up renamed").await.unwrap();
        assert_eq!(registry.current(), Some(renamed.clone()));

        // Then activating another server clears it
        registry.activate(other_id.clone()).unwrap();
        assert_eq!(registry.current(), None);
        registry.active().await.unwrap();
        assert_eq!(registry.current().unwrap().profile().id, other_id);

        // And removing a server that is not active keeps it, while removing the active one clears it
        registry.remove(&renamed.profile().id).unwrap();
        assert_eq!(registry.current().unwrap().profile().id, other_id);
        registry.remove(&other_id).unwrap();
        assert_eq!(registry.current(), None);
    }

    #[tokio::test]
    async fn server_registry_clears_the_current_server_when_the_active_server_fails() {
        let up = stub_server("200 OK", discovery_body(APP_CONTRACT_HASH));
        let (registry, path) = registry_in_temp_dir();
        let connected = registry.add(&up, "Up").await.unwrap();
        registry.activate(connected.profile().id.clone()).unwrap();
        registry.active().await.unwrap();
        assert!(registry.current().is_some());

        // When servers.json is hand-edited to point the active server at a refused server
        let incompatible = stub_server("200 OK", discovery_body(&"0".repeat(64)));
        let profile = ServerProfile::new(&incompatible, "").unwrap();
        write_file(
            &path,
            &format!(
                r#"{{"version":1,"active":"{}","servers":[{{"baseUrl":"{incompatible}","label":"Old"}}]}}"#,
                profile.id.0
            ),
        );
        let active = registry.active().await.unwrap().unwrap();

        // Then the refused server is reported and nothing is current
        assert!(matches!(
            active.connection,
            Connection::Failed(ConnectError::IncompatibleContract { .. })
        ));
        assert_eq!(registry.current(), None);
    }
}
