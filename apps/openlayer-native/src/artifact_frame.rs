use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, PoisonError};

use sha2::{Digest, Sha256};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{AppHandle, Manager, Runtime, State};

use crate::csp;
use crate::server_registry::ServerRegistry;

/// HTML artifacts load from this scheme rather than from a srcdoc frame. A srcdoc document inherits
/// the app's CSP, which refuses the inline and CDN scripts an artifact page is made of.
pub const SCHEME: &str = "openlayer-artifact";

/// Frames still on screen re-request their page on reload, so the most recently used pages stay.
const RETAINED_PAGES: usize = 32;

#[derive(Default)]
pub struct ArtifactFrames(Mutex<ArtifactPages>);

#[derive(Default)]
struct ArtifactPages {
    html_by_key: HashMap<String, String>,
    keys_by_recency: VecDeque<String>,
}

impl ArtifactPages {
    fn insert(&mut self, key: String, html: String) {
        self.touch(&key);
        self.html_by_key.insert(key, html);
        if self.keys_by_recency.len() > RETAINED_PAGES {
            if let Some(evicted) = self.keys_by_recency.pop_front() {
                self.html_by_key.remove(&evicted);
            }
        }
    }

    fn get(&mut self, key: &str) -> Option<String> {
        let html = self.html_by_key.get(key).cloned()?;
        self.touch(key);
        Some(html)
    }

    fn touch(&mut self, key: &str) {
        self.keys_by_recency.retain(|existing| existing != key);
        self.keys_by_recency.push_back(key.to_string());
    }
}

/// The key is the page's hash, so the same page keeps one URL and an edited page gets a new one.
#[tauri::command]
pub fn artifact_frame_url(frames: State<'_, ArtifactFrames>, html: String) -> String {
    let key = format!("{:x}", Sha256::digest(html.as_bytes()));
    frames
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(key.clone(), html);
    page_url(&key)
}

#[cfg(windows)]
fn page_url(key: &str) -> String {
    format!("http://{SCHEME}.localhost/{key}")
}

#[cfg(not(windows))]
fn page_url(key: &str) -> String {
    format!("{SCHEME}://localhost/{key}")
}

pub fn respond<R: Runtime>(app: &AppHandle<R>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let key = request.uri().path().trim_start_matches('/');
    let html = app
        .state::<ArtifactFrames>()
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(key);
    let Some(html) = html else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .expect("a static response is valid");
    };
    let server = app.state::<ServerRegistry>().current();
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(
            header::CONTENT_SECURITY_POLICY,
            csp::artifact_policy(server.as_ref()),
        )
        .body(html.into_bytes())
        .expect("a policy built from validated origins is a valid header")
}

#[cfg(test)]
mod tests {
    use super::{ArtifactPages, RETAINED_PAGES};

    fn page(index: usize) -> (String, String) {
        (format!("key-{index}"), format!("<p>{index}</p>"))
    }

    #[test]
    fn artifact_pages_evict_the_least_recently_used_page_past_the_limit() {
        // Given a full store whose oldest page was just viewed again, when one more page arrives,
        // then the second oldest page is evicted and the viewed one is still served.
        let mut pages = ArtifactPages::default();
        for index in 0..RETAINED_PAGES {
            let (key, html) = page(index);
            pages.insert(key, html);
        }
        assert_eq!(pages.get("key-0"), Some("<p>0</p>".to_string()));

        let (key, html) = page(RETAINED_PAGES);
        pages.insert(key, html);

        assert_eq!(pages.get("key-1"), None);
        assert_eq!(pages.get("key-0"), Some("<p>0</p>".to_string()));
        assert_eq!(
            pages.get(&format!("key-{RETAINED_PAGES}")),
            Some(format!("<p>{RETAINED_PAGES}</p>"))
        );
    }

    #[test]
    fn artifact_pages_keep_one_entry_when_the_same_page_is_inserted_again() {
        // Given a full store, when an existing page is inserted again, then nothing is evicted.
        let mut pages = ArtifactPages::default();
        for index in 0..RETAINED_PAGES {
            let (key, html) = page(index);
            pages.insert(key, html);
        }
        let (key, html) = page(0);
        pages.insert(key, html);

        for index in 0..RETAINED_PAGES {
            assert!(
                pages.get(&format!("key-{index}")).is_some(),
                "key-{index} kept"
            );
        }
    }
}
