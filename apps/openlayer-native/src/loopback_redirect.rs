//! The desktop sign-in's loopback redirect (RFC 8252 section 7.3). The identity provider sends the
//! system browser to http://127.0.0.1:<port>/callback, which needs no OS URL registration, and the
//! app reads the code and state from that one request.

use std::net::Ipv4Addr;
use std::time::Duration;

use tauri::{Manager, Url};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

const CALLBACK_PATH: &str = "/callback";
/// Long enough to sign in at the provider, a second factor included.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(600);
/// A connection that sends no request in time is dropped, so an idle one cannot hold up the callback.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQUEST_HEAD_BYTES: usize = 16 * 1024;

const FINISHED_PAGE: &str = concat!(
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"color-scheme\" content=\"light dark\">",
    "<title>openlayer</title></head>",
    "<body style=\"font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; text-align: center\">",
    "<p>Sign-in finished. You can close this window and return to openlayer.</p></body></html>",
);

#[tauri::command]
pub async fn begin_loopback_redirect<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<String, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    tauri::async_runtime::spawn(async move {
        match receive_callback(listener, SIGN_IN_TIMEOUT).await {
            Some(callback) => open_callback_route(&app, &callback),
            None => log::warn!("[SignIn] No sign-in callback reached the loopback listener"),
        }
    });
    Ok(format!("http://127.0.0.1:{port}{CALLBACK_PATH}"))
}

pub async fn receive_callback(listener: TcpListener, timeout: Duration) -> Option<Url> {
    let port = listener.local_addr().ok()?.port();
    let wait = async {
        loop {
            let stream = match listener.accept().await {
                Ok((stream, _)) => stream,
                Err(error) => {
                    log::error!("[SignIn] The loopback listener failed: {}", error);
                    return None;
                }
            };
            if let Ok(Some(callback)) =
                tokio::time::timeout(REQUEST_TIMEOUT, answer(stream, port)).await
            {
                return Some(callback);
            }
        }
    };
    tokio::time::timeout(timeout, wait).await.ok().flatten()
}

async fn answer(mut stream: TcpStream, port: u16) -> Option<Url> {
    let callback = read_request_head(&mut stream)
        .await
        .and_then(|head| callback_url(&head, port));
    let response = match callback {
        Some(_) => format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
            FINISHED_PAGE.len(),
            FINISHED_PAGE
        ),
        None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string(),
    };
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    callback
}

/// Reads up to the blank line that ends the headers. Closing a socket with unread input resets the
/// connection, and the browser would then drop the page instead of showing it.
async fn read_request_head(stream: &mut TcpStream) -> Option<String> {
    let mut head = Vec::new();
    let mut chunk = [0u8; 2048];
    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
        if head.len() > MAX_REQUEST_HEAD_BYTES {
            return None;
        }
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        head.extend_from_slice(&chunk[..read]);
    }
    String::from_utf8(head).ok()
}

fn callback_url(head: &str, port: u16) -> Option<Url> {
    let mut request_line = head.lines().next()?.split(' ');
    let (method, target) = (request_line.next()?, request_line.next()?);
    if method != "GET" || !target.starts_with('/') {
        return None;
    }
    let url = Url::parse(&format!("http://127.0.0.1:{port}{target}")).ok()?;
    let answered = url
        .query_pairs()
        .any(|(key, _)| key == "code" || key == "error");
    (url.path() == CALLBACK_PATH && answered).then_some(url)
}

fn open_callback_route<R: tauri::Runtime>(app: &tauri::AppHandle<R>, callback: &Url) {
    let Some(window) = app.get_webview_window("main") else {
        log::error!("[SignIn] No main window to finish the sign-in in");
        return;
    };
    let _ = window.show();
    let _ = window.set_focus();
    let route = window.url().map(|mut route| {
        route.set_path("/auth/callback");
        route.set_query(callback.query());
        route.set_fragment(None);
        route
    });
    if let Err(error) = route.and_then(|route| window.navigate(route)) {
        log::error!(
            "[SignIn] Failed to open the sign-in callback route: {}",
            error
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn listener() -> (TcpListener, u16) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        (listener, port)
    }

    async fn send(port: u16, request_line: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        let request =
            format!("{request_line}\r\nHost: 127.0.0.1:{port}\r\nAccept: text/html\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).await.unwrap();
        response
    }

    #[tokio::test]
    async fn returns_the_callback_url_and_tells_the_browser_the_sign_in_finished() {
        // Given a listener waiting for the provider's redirect
        let (listener, port) = listener().await;
        let waiting = tokio::spawn(receive_callback(listener, Duration::from_secs(5)));

        // When the browser follows the redirect to the callback
        let page = send(port, "GET /callback?code=c&state=s HTTP/1.1").await;

        // Then the browser sees the finished page and the app gets the full callback URL
        assert!(page.starts_with("HTTP/1.1 200 OK\r\n"), "{page}");
        assert!(page.contains("You can close this window"), "{page}");
        let callback = waiting.await.unwrap().expect("the callback arrives");
        assert_eq!(
            callback.as_str(),
            format!("http://127.0.0.1:{port}/callback?code=c&state=s")
        );
    }

    #[tokio::test]
    async fn refuses_other_requests_and_keeps_waiting_for_the_callback() {
        // Given a listener waiting for the provider's redirect
        let (listener, port) = listener().await;
        let waiting = tokio::spawn(receive_callback(listener, Duration::from_secs(5)));

        // When other paths, a callback without code or error, and another method arrive first
        let refused = [
            send(port, "GET /favicon.ico HTTP/1.1").await,
            send(port, "GET /elsewhere?code=c&state=s HTTP/1.1").await,
            send(port, "GET /callback?state=s HTTP/1.1").await,
            send(port, "POST /callback?code=c&state=s HTTP/1.1").await,
        ];

        // Then each gets a 404, and the real callback still completes the wait
        for response in &refused {
            assert!(
                response.starts_with("HTTP/1.1 404 Not Found\r\n"),
                "{response}"
            );
        }
        send(port, "GET /callback?error=access_denied&state=s HTTP/1.1").await;
        let callback = waiting.await.unwrap().expect("the callback arrives");
        assert_eq!(callback.path(), "/callback");
        assert_eq!(callback.query(), Some("error=access_denied&state=s"));
    }

    #[test]
    fn the_command_opens_the_callback_route_in_the_main_window() {
        // Given the app with its main window, registered with the command the UI invokes
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![begin_loopback_redirect])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();

        // When the UI asks for a redirect and the browser follows it with the provider's answer
        let redirect: String = crate::invoke_command_for_test(
            &window,
            "begin_loopback_redirect",
            serde_json::json!({}),
        )
        .unwrap()
        .deserialize()
        .unwrap();
        let redirect = Url::parse(&redirect).unwrap();
        assert_eq!(redirect.host_str(), Some("127.0.0.1"));
        assert_eq!(redirect.path(), CALLBACK_PATH);
        let mut browser =
            std::net::TcpStream::connect((Ipv4Addr::LOCALHOST, redirect.port().unwrap())).unwrap();
        std::io::Write::write_all(
            &mut browser,
            b"GET /callback?code=c&state=s HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        )
        .unwrap();
        let mut page = String::new();
        std::io::Read::read_to_string(&mut browser, &mut page).unwrap();
        assert!(page.starts_with("HTTP/1.1 200 OK\r\n"), "{page}");

        // Then the main window opens the sign-in callback route with the same query
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let current = window.url().unwrap();
            if current.path() == "/auth/callback" {
                assert_eq!(current.query(), Some("code=c&state=s"));
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the window stayed on {current}"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[tokio::test]
    async fn gives_up_when_no_callback_arrives_in_time() {
        // Given a listener nobody calls
        let (listener, port) = listener().await;

        // When its time runs out
        let callback = receive_callback(listener, Duration::from_millis(100)).await;

        // Then there is no callback, and a late redirect gets no page and is not left waiting
        assert!(callback.is_none());
        // A child process spawned by another test can hold the closed listener's socket until its
        // exec, so a late connect may succeed and then reset instead of being refused.
        let late_redirect = async {
            let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await?;
            stream
                .write_all(b"GET /callback?code=c&state=s HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await?;
            let mut response = Vec::new();
            stream.read_to_end(&mut response).await?;
            Ok::<_, std::io::Error>(response)
        };
        let response = tokio::time::timeout(Duration::from_secs(5), late_redirect)
            .await
            .expect("a late redirect is not held by a live listener");
        assert!(
            response.map_or(true, |response| response.is_empty()),
            "a late redirect got a response"
        );
    }
}
