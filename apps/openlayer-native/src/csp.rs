use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};

use reqwest::Url;
use tauri::http::{HeaderValue, Response};

use crate::server_registry::ConnectedServer;

const CSP_HEADER: &str = "Content-Security-Policy";

/// The policy every HTML artifact frame runs under. An artifact is a page the agent wrote, so its
/// inline scripts, CDN scripts and remote images run as they would in a browser tab. It is served
/// from its own scheme, so it inherits nothing from the app and cannot reach the app's IPC origins.
const ARTIFACT_POLICY: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:; style-src 'unsafe-inline' https: data:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src https: wss:; frame-src https:; worker-src https: blob:";

/// The app's own scripts stay bundled, so the server reaches only these directives.
const APP_SERVER_DIRECTIVES: &[&str] = &["connect-src", "img-src", "media-src", "frame-src"];
const ARTIFACT_SERVER_DIRECTIVES: &[&str] = &[
    "connect-src",
    "script-src",
    "style-src",
    "img-src",
    "font-src",
    "media-src",
    "frame-src",
];

/// Rewrites the CSP that Tauri puts on each bundled HTML document so the page may reach the active
/// server. Tauri sets the header only on HTML, so scripts, styles and images pass through. With no
/// active server the base policy, which names no server, is only reserialized without repeats.
pub fn apply_active_server(
    response: &mut Response<Cow<'static, [u8]>>,
    active_server: impl FnOnce() -> Option<ConnectedServer>,
) {
    let Some(policy) = response
        .headers()
        .get(CSP_HEADER)
        .and_then(|value| value.to_str().ok())
    else {
        return;
    };
    let server = active_server();
    let policy = with_server_origins(
        policy,
        &server_origins(server.as_ref()),
        APP_SERVER_DIRECTIVES,
    );
    let value = HeaderValue::from_str(&policy)
        .expect("a policy built from validated origins is a valid header");
    response.headers_mut().insert(CSP_HEADER, value);
}

/// The artifact policy, plus the active server's host on every port. A loopback server serves
/// presigned sibling files over plain http, which `https:` does not cover.
pub fn artifact_policy(server: Option<&ConnectedServer>) -> String {
    with_server_origins(
        ARTIFACT_POLICY,
        &server_origins(server),
        ARTIFACT_SERVER_DIRECTIVES,
    )
}

fn server_origins(server: Option<&ConnectedServer>) -> Vec<&str> {
    server
        .map(|server| {
            let origins = server.origins();
            vec![
                origins.api_origin().as_str(),
                origins.sync_origin().as_str(),
                origins.app_origin().as_str(),
            ]
        })
        .unwrap_or_default()
}

/// Adds the hosts of `origins` to `directives` of `policy`, keeping the hashes and nonces Tauri
/// added. connect-src also gets the socket form. A host is allowed on every port because presigned
/// storage URLs point at the server's S3 origin, which discovery does not name. Discovery already
/// refuses an origin on any host but the server's.
fn with_server_origins(policy: &str, origins: &[&str], directives_to_extend: &[&str]) -> String {
    let mut http_sources = Vec::new();
    let mut socket_sources = Vec::new();
    for origin in origins {
        let url = Url::parse(origin).expect("a discovered origin is a valid URL");
        let host = url.host_str().expect("a discovered origin has a host");
        let socket_scheme = if url.scheme() == "https" { "wss" } else { "ws" };
        for (sources, scheme) in [
            (&mut http_sources, url.scheme()),
            (&mut socket_sources, socket_scheme),
        ] {
            let source = format!("{scheme}://{host}:*");
            if !sources.contains(&source) {
                sources.push(source);
            }
        }
    }

    // Tauri serializes the header from a HashMap, so its directive order changes between
    // responses. A sorted map makes the header byte-stable for a given policy.
    let mut directives: BTreeMap<&str, Vec<String>> = policy
        .split(';')
        .filter_map(|directive| {
            let mut tokens = directive.split_whitespace();
            Some((tokens.next()?, tokens.map(str::to_string).collect()))
        })
        .collect();
    for &directive in directives_to_extend {
        let sources = directives
            .get_mut(directive)
            .unwrap_or_else(|| panic!("the base policy declares {directive}"));
        sources.extend(http_sources.iter().cloned());
        if directive == "connect-src" {
            sources.extend(socket_sources.iter().cloned());
        }
    }
    directives
        .iter_mut()
        .map(|(directive, sources)| {
            // Tauri adds its own 'self' to script-src, which the config already names.
            let mut seen = HashSet::new();
            sources.retain(|source| seen.insert(source.clone()));
            format!("{directive} {}", sources.join(" "))
        })
        .collect::<Vec<_>>()
        .join("; ")
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use tauri::utils::config::{Csp, CspDirectiveSources};

    use super::*;

    fn app_policy(policy: &str, origins: &[&str]) -> String {
        with_server_origins(policy, origins, APP_SERVER_DIRECTIVES)
    }

    fn base_policy() -> String {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let csp: Csp = serde_json::from_value(config["app"]["security"]["csp"].clone()).unwrap();
        csp.to_string()
    }

    fn directives(policy: &str) -> HashMap<String, Vec<String>> {
        let map: HashMap<String, CspDirectiveSources> = Csp::Policy(policy.to_string()).into();
        map.into_iter()
            .map(|(directive, sources)| (directive, sources.into()))
            .collect()
    }

    fn added_sources(policy: &str, directive: &str) -> Vec<String> {
        let base = directives(&base_policy());
        directives(policy)[directive]
            .iter()
            .filter(|source| !base[directive].contains(source))
            .cloned()
            .collect()
    }

    #[test]
    fn csp_base_policy_names_no_server_and_only_local_sources_but_remote_images() {
        // Given the shipped config, when no server is active, then every source is local or inline
        // data, except that img-src takes any https image, such as a GitHub avatar.
        let local = [
            "'self'",
            "ipc:",
            "http://ipc.localhost",
            "tauri:",
            "openlayer-artifact:",
            "http://openlayer-artifact.localhost",
            "data:",
            "blob:",
            "'unsafe-inline'",
            "'none'",
        ];
        for (directive, sources) in directives(&base_policy()) {
            for source in sources {
                assert!(
                    local.contains(&source.as_str())
                        || (directive == "img-src" && source == "https:"),
                    "{directive} allows {source}"
                );
            }
        }
        assert!(directives(&base_policy())["img-src"].contains(&"https:".to_string()));
    }

    #[test]
    fn csp_base_policy_lets_the_app_frame_artifacts_but_not_load_remote_scripts() {
        let base = directives(&base_policy());
        assert!(base["frame-src"].contains(&format!("{}:", crate::artifact_frame::SCHEME)));
        assert!(!base["script-src"].iter().any(|source| source.contains(':')));
    }

    #[test]
    fn csp_with_no_server_the_tauri_header_is_only_normalized() {
        // Given Tauri's header with its repeated 'self', when no server is active, then the header
        // keeps every source once and gains nothing.
        let policy = app_policy(
            "script-src 'self' 'self' 'sha256-abc='; connect-src 'self'; img-src 'self' https:; media-src 'self'; frame-src 'self'",
            &[],
        );

        assert_eq!(
            policy,
            "connect-src 'self'; frame-src 'self'; img-src 'self' https:; media-src 'self'; script-src 'self' 'sha256-abc='"
        );
    }

    #[test]
    fn csp_artifact_policy_runs_page_scripts_but_names_no_app_origin() {
        // Given no active server, when an artifact frame is served, then inline, eval and https
        // scripts run, and no directive names the app or its IPC.
        let policy = directives(&artifact_policy(None));

        for source in ["'unsafe-inline'", "'unsafe-eval'", "https:"] {
            assert!(
                policy["script-src"].contains(&source.to_string()),
                "{source}"
            );
        }
        assert!(policy["img-src"].contains(&"https:".to_string()));
        assert_eq!(policy["default-src"], ["'none'"]);
        for (directive, sources) in &policy {
            for source in sources {
                assert!(
                    !["'self'", "ipc:", "http://ipc.localhost", "tauri:", "http:"]
                        .contains(&source.as_str()),
                    "{directive} allows {source}"
                );
            }
        }
    }

    #[test]
    fn csp_artifact_policy_takes_a_loopback_server_on_any_port() {
        // Given a loopback server, when its artifact frame is served, then sibling files on its host,
        // which a presigned URL puts on another port, load over plain http.
        let policy = directives(&with_server_origins(
            ARTIFACT_POLICY,
            &["http://127.0.0.1:8445"],
            ARTIFACT_SERVER_DIRECTIVES,
        ));

        for directive in ARTIFACT_SERVER_DIRECTIVES {
            assert!(
                policy[*directive].contains(&"http://127.0.0.1:*".to_string()),
                "{directive}"
            );
        }
        assert!(policy["connect-src"].contains(&"ws://127.0.0.1:*".to_string()));
        assert_eq!(policy["default-src"], ["'none'"]);
    }

    #[test]
    fn csp_server_policy_adds_exactly_the_server_hosts_and_their_socket_forms() {
        // Given Acme's discovered origins, when the policy is built, then connect-src gains the host
        // over https and wss and the media directives gain it over https, and nothing else changes.
        let policy = app_policy(
            &base_policy(),
            &[
                "https://openlayer.acme.example:8445",
                "https://openlayer.acme.example:8446",
                "https://openlayer.acme.example",
            ],
        );

        assert_eq!(
            added_sources(&policy, "connect-src"),
            [
                "https://openlayer.acme.example:*",
                "wss://openlayer.acme.example:*"
            ]
        );
        for directive in ["img-src", "media-src", "frame-src"] {
            assert_eq!(
                added_sources(&policy, directive),
                ["https://openlayer.acme.example:*"]
            );
        }
        for directive in [
            "default-src",
            "script-src",
            "style-src",
            "font-src",
            "object-src",
            "base-uri",
        ] {
            assert_eq!(
                added_sources(&policy, directive),
                Vec::<String>::new(),
                "{directive}"
            );
        }
    }

    #[test]
    fn csp_loopback_server_uses_plain_http_and_ws() {
        let policy = app_policy(
            &base_policy(),
            &["http://127.0.0.1:8445", "http://127.0.0.1"],
        );

        assert_eq!(
            added_sources(&policy, "connect-src"),
            ["http://127.0.0.1:*", "ws://127.0.0.1:*"]
        );
    }

    #[test]
    fn csp_server_policy_keeps_the_hashes_tauri_added() {
        // Given a header that already carries Tauri's hash for an inline script, when the server is
        // added, then the hash survives, so the inline theme script still runs.
        let tauri_header = "connect-src 'self'; img-src 'self'; media-src 'self'; frame-src 'self'; script-src 'self' 'sha256-abc='";
        let policy = app_policy(tauri_header, &["https://openlayer.acme.example"]);

        assert!(directives(&policy)["script-src"].contains(&"'sha256-abc='".to_string()));
    }

    #[test]
    fn csp_server_policy_is_byte_stable_and_repeats_no_source() {
        // Given Tauri's header with directives in arbitrary order and its duplicated 'self', when the
        // policy is built from two orderings, then both are identical and no directive repeats a source.
        let origins = ["https://openlayer.acme.example:8445"];
        let first = app_policy(
            "script-src 'self' 'self' 'nonce-1'; connect-src 'self'; img-src 'self'; media-src 'self'; frame-src 'self'",
            &origins,
        );
        let second = app_policy(
            "frame-src 'self'; media-src 'self'; img-src 'self'; connect-src 'self'; script-src 'self' 'self' 'nonce-1'",
            &origins,
        );

        assert_eq!(first, second);
        for (directive, sources) in directives(&first) {
            let unique: HashSet<&String> = sources.iter().collect();
            assert_eq!(unique.len(), sources.len(), "{directive} repeats a source");
        }
        assert_eq!(directives(&first)["script-src"], ["'self'", "'nonce-1'"]);
    }
}
