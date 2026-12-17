//! A server's discovery document (ADR 0014), read with the native app's rules from `connect`
//! in `apps/openlayer-native/src/server_registry.rs`: no redirect, 5 seconds, 64 KiB, the
//! contract hash, and every origin on the server's own host.

use std::time::Duration;

use reqwest::redirect;

use crate::env::{Origins, Server, parse_origin};
use crate::error::{DiscoveryError, OriginRefusal};

/// The hash of the API contract this build was generated from (`build.rs`).
pub(crate) const CONTRACT_HASH: &str = env!("OPENLAYER_CONTRACT_HASH");

/// Covers DNS, TLS and the whole response, so a server that stalls reads as unreachable.
const TIMEOUT: Duration = Duration::from_secs(5);
/// A discovery document is a few hundred bytes. The cap keeps a hostile server from filling
/// memory.
const MAX_BYTES: usize = 64 * 1024;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Document {
    contract_hash: String,
    api_origin: String,
    sync_origin: String,
    app_origin: String,
}

pub(crate) async fn discover(server: &Server) -> Result<Origins, DiscoveryError> {
    let unreachable = |_| DiscoveryError::Unreachable;
    // A redirect could hand discovery, and later the session token, to another host.
    let mut response = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .redirect(redirect::Policy::none())
        .build()
        .map_err(unreachable)?
        .get(server.discovery_url())
        .send()
        .await
        .map_err(unreachable)?;
    let status = response.status();
    if status.is_server_error() {
        return Err(DiscoveryError::ServerFailed {
            status: status.as_u16(),
        });
    }
    if status.is_redirection() {
        return Err(DiscoveryError::Redirected {
            status: status.as_u16(),
        });
    }
    if !status.is_success() {
        return Err(DiscoveryError::Status {
            status: status.as_u16(),
        });
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_BYTES as u64)
    {
        return Err(DiscoveryError::TooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
        if body.len() + chunk.len() > MAX_BYTES {
            return Err(DiscoveryError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    origins_of(&body, server)
}

/// The document's rules, apart from the transport. `appOrigin` is held to them too, though the
/// TUI only links to it, so a document the native app refuses is refused here too.
fn origins_of(body: &[u8], server: &Server) -> Result<Origins, DiscoveryError> {
    let document: Document = serde_json::from_slice(body).map_err(|_| DiscoveryError::Malformed)?;
    if document.contract_hash != CONTRACT_HASH {
        return Err(DiscoveryError::IncompatibleContract {
            server_hash: document.contract_hash,
        });
    }
    let origin = |field: &'static str, value: &str| {
        let refused = |refusal| DiscoveryError::Origin { field, refusal };
        let url = parse_origin(value).map_err(refused)?;
        if url.host_str() == Some(server.host()) {
            Ok(url)
        } else {
            Err(refused(OriginRefusal::OtherHost))
        }
    };
    let api = origin("apiOrigin", &document.api_origin)?;
    let sync = origin("syncOrigin", &document.sync_origin)?;
    let app = origin("appOrigin", &document.app_origin)?;
    Ok(Origins { api, sync, app })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::scripted::{Reply, serve};

    fn document(api_origin: &str) -> String {
        serde_json::to_string(&serde_json::Map::from_iter([
            ("apiOrigin".to_owned(), api_origin.into()),
            (
                "syncOrigin".to_owned(),
                "https://openlayer.example.com:8446".into(),
            ),
            (
                "appOrigin".to_owned(),
                "https://openlayer.example.com".into(),
            ),
            ("contractHash".to_owned(), CONTRACT_HASH.into()),
        ]))
        .unwrap()
    }

    /// The API and sync origins, or why the document is refused.
    type Expected = Result<(&'static str, &'static str), DiscoveryError>;

    #[test]
    fn discovery_documents_are_held_to_the_native_apps_rules() {
        let server = Server::parse("https://openlayer.example.com").unwrap();
        let refused = |field, refusal| Err(DiscoveryError::Origin { field, refusal });
        let without_app = document("https://openlayer.example.com")
            .replace(r#","appOrigin":"https://openlayer.example.com""#, "");
        let other_contract =
            document("https://openlayer.example.com").replace(CONTRACT_HASH, &"0".repeat(64));
        let cases: [(String, Expected); 12] = [
            (
                document("https://OpenLayer.example.com.:8445/"),
                Ok((
                    "https://openlayer.example.com:8445/",
                    "https://openlayer.example.com:8446/",
                )),
            ),
            (
                document("https://attacker.example"),
                refused("apiOrigin", OriginRefusal::OtherHost),
            ),
            (
                document("https://evil.openlayer.example.com"),
                refused("apiOrigin", OriginRefusal::OtherHost),
            ),
            (
                document("http://openlayer.example.com:8445"),
                refused("apiOrigin", OriginRefusal::NotHttps),
            ),
            (
                document("ws://openlayer.example.com:8445"),
                refused("apiOrigin", OriginRefusal::NotHttps),
            ),
            (
                document("https://openlayer.example.com/api"),
                refused("apiOrigin", OriginRefusal::NotOrigin),
            ),
            (
                document("https://u:p@openlayer.example.com"),
                refused("apiOrigin", OriginRefusal::Credentials),
            ),
            (
                document("not a url"),
                refused("apiOrigin", OriginRefusal::NotUrl),
            ),
            (without_app, Err(DiscoveryError::Malformed)),
            (
                "<html>a web page</html>".to_owned(),
                Err(DiscoveryError::Malformed),
            ),
            (
                other_contract,
                Err(DiscoveryError::IncompatibleContract {
                    server_hash: "0".repeat(64),
                }),
            ),
            (
                document("https://openlayer.example.com:0"),
                refused("apiOrigin", OriginRefusal::PortZero),
            ),
        ];
        for (body, expected) in cases {
            let origins = origins_of(body.as_bytes(), &server);
            let got = origins
                .as_ref()
                .map(|origins| (origins.api.as_str(), origins.sync.as_str()));
            assert_eq!(got.map_err(Clone::clone), expected, "{body}");
        }
    }

    /// Answers one request on a loopback port with raw bytes and no content-length, so only
    /// the read loop can stop an oversized body.
    async fn raw_server(response: String) -> Server {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let _ = socket.read(&mut [0_u8; 4096]).await;
            let _ = socket.write_all(response.as_bytes()).await;
        });
        Server::parse(&base).unwrap()
    }

    #[tokio::test]
    async fn the_transport_refuses_redirects_big_bodies_and_failing_servers() {
        let big = format!("{{\"padding\":\"{}\"}}", "x".repeat(MAX_BYTES));
        let (redirected, redirected_log) =
            serve(vec![Reply::text(302, String::new()).header(
                "location",
                "http://localhost:1/.well-known/openlayer",
            )])
            .await;
        let cases = [
            (
                serve(vec![Reply::text(200, big.clone())]).await.0,
                DiscoveryError::TooLarge,
            ),
            (
                serve(vec![Reply::text(404, "<html>not here</html>".to_owned())])
                    .await
                    .0,
                DiscoveryError::Status { status: 404 },
            ),
            (
                serve(vec![Reply::text(502, String::new())]).await.0,
                DiscoveryError::ServerFailed { status: 502 },
            ),
            (redirected, DiscoveryError::Redirected { status: 302 }),
        ];
        for (base, expected) in cases {
            let server = Server::parse(base.as_str()).unwrap();
            assert_eq!(discover(&server).await, Err(expected), "{base}");
        }
        assert_eq!(redirected_log.lock().unwrap().len(), 1);
        let undeclared =
            raw_server(format!("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n{big}")).await;
        assert_eq!(discover(&undeclared).await, Err(DiscoveryError::TooLarge));
        // Given a port nothing listens on, then the server is unreachable
        let port = {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            listener.local_addr().unwrap().port()
        };
        let closed = Server::parse(&format!("http://127.0.0.1:{port}")).unwrap();
        assert_eq!(discover(&closed).await, Err(DiscoveryError::Unreachable));
    }

    #[test]
    fn a_loopback_server_may_use_plain_http_on_its_own_host() {
        let server = Server::parse("http://127.0.0.1:3000").unwrap();
        let body = document("http://127.0.0.1:3001")
            .replace(
                "https://openlayer.example.com:8446",
                "http://127.0.0.1:3002",
            )
            .replace("https://openlayer.example.com", "http://127.0.0.1");
        let origins = origins_of(body.as_bytes(), &server).unwrap();
        assert_eq!(origins.api.as_str(), "http://127.0.0.1:3001/");
        assert_eq!(origins.sync.as_str(), "http://127.0.0.1:3002/");
    }
}
