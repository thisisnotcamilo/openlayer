mod artifact_frame;
mod artifact_trace;
mod claude_diagnostics;
mod csp;
mod daemon;
mod editor;
mod filescan;
mod logging;
mod loopback_redirect;
mod pty;
mod server_registry;
mod session_keychain;
mod shell_env;
#[cfg(test)]
mod typescript_bindings;
mod workspace_setup;

use daemon::DaemonManager;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[cfg(target_os = "macos")]
fn set_devstack_dock_icon() -> Result<(), String> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSString};

    if !cfg!(debug_assertions) {
        return Ok(());
    }

    let icon_path = match std::env::var("DEVSTACK_NATIVE_ICON") {
        Ok(path) if !path.trim().is_empty() => path,
        _ => return Ok(()),
    };
    if !std::path::Path::new(&icon_path).is_file() {
        return Err(format!("Devstack Dock icon does not exist: {icon_path}"));
    }

    let main_thread = MainThreadMarker::new()
        .ok_or_else(|| "Devstack Dock icon must be set on the main thread".to_string())?;
    let path = NSString::from_str(&icon_path);
    let image = NSImage::initWithContentsOfFile(NSImage::alloc(), &path)
        .ok_or_else(|| format!("Failed to load devstack Dock icon: {icon_path}"))?;
    let app = NSApplication::sharedApplication(main_thread);
    unsafe { app.setApplicationIconImage(Some(&image)) };

    log::info!("Using devstack Dock icon: {}", icon_path);
    Ok(())
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Clone, Serialize, Deserialize)]
struct WindowState {
    width: f64,
    height: f64,
    x: Option<f64>,
    y: Option<f64>,
    maximized: bool,
}

#[derive(Default)]
struct PendingDeepLink(Mutex<Option<String>>);

fn get_window_store_path() -> PathBuf {
    let home = dirs::home_dir().expect("Failed to get home directory");
    let openlayer_dir = home.join(".openlayer").join("openlayer");

    std::fs::create_dir_all(&openlayer_dir).ok();

    if let Ok(stack_id) = std::env::var("DEVSTACK_ID") {
        if !stack_id.is_empty() {
            return openlayer_dir.join(format!("window-state-local-{}.json", stack_id));
        }
    }

    if cfg!(dev_build) {
        openlayer_dir.join("window-state-dev.json")
    } else {
        openlayer_dir.join("window-state.json")
    }
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[tauri::command]
fn get_host_id(daemon_manager: tauri::State<'_, DaemonManager>) -> Result<String, String> {
    daemon_manager.get_or_create_host_id()
}

#[tauri::command]
fn get_process_cwd() -> Result<String, String> {
    std::env::current_dir()
        .map_err(|error| error.to_string())?
        .to_str()
        .map(String::from)
        .ok_or_else(|| "Invalid working directory path".to_string())
}

#[tauri::command]
fn take_pending_deep_link(state: tauri::State<'_, PendingDeepLink>) -> Option<String> {
    state.0.lock().ok().and_then(|mut pending| pending.take())
}

// Sync commands run on the main thread, and a blocked main thread beach-balls
// the whole app on macOS. Anything that spawns, waits, or sleeps goes here.
async fn run_off_main_thread<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())
}

/// Calls a registered command the way the webview's `invoke` does, for tests on the mock runtime.
#[cfg(test)]
pub(crate) fn invoke_command_for_test(
    window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    command: &str,
    body: serde_json::Value,
) -> Result<tauri::ipc::InvokeResponseBody, serde_json::Value> {
    tauri::test::get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: command.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: tauri::test::INVOKE_KEY.to_string(),
        },
    )
}

#[tauri::command]
async fn start_daemon(
    app_handle: tauri::AppHandle,
    daemon_manager: tauri::State<'_, DaemonManager>,
    server_id: server_registry::ServerId,
    token: String,
    user_id: String,
    sync_mode: String,
    verified_claude_path: Option<String>,
) -> Result<daemon::DaemonLaunchResult, String> {
    let daemon_manager = daemon_manager.inner().clone();
    run_off_main_thread(move || {
        daemon_manager.start_daemon(
            &app_handle,
            &server_id,
            &token,
            &user_id,
            &sync_mode,
            verified_claude_path.as_deref(),
        )
    })
    .await?
}

#[tauri::command]
async fn stop_daemon(
    daemon_manager: tauri::State<'_, DaemonManager>,
    user_id: String,
) -> Result<(), String> {
    let daemon_manager = daemon_manager.inner().clone();
    run_off_main_thread(move || daemon_manager.stop_daemon(&user_id)).await?
}

#[tauri::command]
async fn set_daemon_management(
    daemon_manager: tauri::State<'_, DaemonManager>,
    server_id: server_registry::ServerId,
    enabled: bool,
) -> Result<(), String> {
    let daemon_manager = daemon_manager.inner().clone();
    run_off_main_thread(move || daemon_manager.set_management_enabled(&server_id, enabled)).await?
}

#[tauri::command]
async fn is_daemon_running(
    daemon_manager: tauri::State<'_, DaemonManager>,
    user_id: String,
) -> Result<bool, String> {
    let daemon_manager = daemon_manager.inner().clone();
    run_off_main_thread(move || daemon_manager.is_daemon_running(&user_id)).await
}

#[tauri::command]
fn get_log_directory() -> Result<String, String> {
    let log_dir = logging::get_log_base_dir();
    log_dir
        .to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| "Invalid log directory path".to_string())
}

#[tauri::command]
fn get_current_log_files() -> Result<Vec<String>, String> {
    let log_dir = logging::get_log_base_dir();

    if !log_dir.exists() {
        return Ok(vec![]);
    }

    let mut files = Vec::new();
    for entry in std::fs::read_dir(&log_dir)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        if let Some(name) = entry.file_name().to_str() {
            if name.ends_with(".log") || name.ends_with(".jsonl") {
                files.push(name.to_string());
            }
        }
    }

    files.sort();
    files.reverse();
    Ok(files)
}

#[tauri::command]
async fn get_editor_env() -> Result<Option<String>, String> {
    run_off_main_thread(|| {
        non_empty_env_value(std::env::var("EDITOR").ok()).or_else(|| {
            shell_env::get().and_then(|env| non_empty_env_value(env.get("EDITOR").cloned()))
        })
    })
    .await
}

fn non_empty_env_value(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[tauri::command]
async fn open_in_editor(
    app: tauri::AppHandle,
    path: String,
    editor: Option<String>,
) -> Result<(), String> {
    let path_expanded = shellexpand::tilde(&path).to_string();

    use std::path::Path;
    if !Path::new(&path_expanded).exists() {
        return Err(format!("Directory does not exist: {}", path_expanded));
    }

    // SVG is not treated as an image because it can be edited as text.
    let lowercase_path = path_expanded.to_lowercase();
    let is_image = lowercase_path.ends_with(".png")
        || lowercase_path.ends_with(".jpg")
        || lowercase_path.ends_with(".jpeg")
        || lowercase_path.ends_with(".gif")
        || lowercase_path.ends_with(".webp")
        || lowercase_path.ends_with(".bmp")
        || lowercase_path.ends_with(".ico")
        || lowercase_path.ends_with(".tiff")
        || lowercase_path.ends_with(".tif");

    editor::open(
        &app,
        &path_expanded,
        editor.as_deref().filter(|_| !is_image),
    )
}

#[tauri::command]
async fn save_window_state(app: tauri::AppHandle, state: WindowState) -> Result<(), String> {
    use tauri_plugin_store::StoreExt;

    let store_path = get_window_store_path();

    let store = app
        .store(&store_path)
        .map_err(|e| format!("Failed to access store: {e}"))?;

    let state_value = serde_json::to_value(&state)
        .map_err(|e| format!("Failed to serialize window state: {e}"))?;
    store.set("window_state", state_value);
    store
        .save()
        .map_err(|e| format!("Failed to save window state: {e}"))?;

    Ok(())
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let tauri_theme = match theme.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        "system" => None,
        _ => return Err(format!("Unknown theme: {}", theme)),
    };
    window
        .set_theme(tauri_theme)
        .map_err(|e| format!("Failed to set window theme: {}", e))
}

#[cfg(all(feature = "e2e", not(debug_assertions)))]
compile_error!("the e2e feature must never ship in a release build");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // WebKitGTK (the Linux webview) enables a DMABUF-based renderer by default
    // that fails to initialize on many real GPU/driver setups (notably NVIDIA
    // and some virtualized GPUs), bringing the window up blank or corrupted.
    // Opt out of just that path so the webview stays on a compatible renderer
    // while keeping GPU compositing where it works. Must run before any webview
    // is created, and we only set a default so a user can still override — e.g.
    // WEBKIT_DISABLE_COMPOSITING_MODE=1 or LIBGL_ALWAYS_SOFTWARE=1 on a host
    // with no usable GPU (those silence unrelated Mesa GL probe warnings this
    // flag does not touch).
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }

    let default_panic = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("{info}");
        default_panic(info);
    }));

    let daemon_manager = DaemonManager::new();
    let exit_daemon_manager = daemon_manager.clone();

    // The devstack's generated tauri.stack.json declares the main window again, so auto-creation is
    // turned off here rather than in tauri.conf.json, and setup builds every window with the CSP hook.
    let mut context = tauri::generate_context!();
    for window_config in &mut context.config_mut().app.windows {
        window_config.create = false;
    }

    let builder = tauri::Builder::default();

    // On Linux/Windows a deep link launches a second process with the URL in
    // argv. single-instance (which must be the first plugin registered)
    // forwards it to the running app, where the deep-link plugin surfaces it
    // via on_open_url; without it every openlayer:// open boots another app.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        log::info!("[Tauri] Second instance launch forwarded: {:?}", argv);
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    #[cfg(feature = "e2e")]
    let builder = builder.plugin(tauri_plugin_wdio_webdriver::init());

    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin({
            let is_dev = cfg!(debug_assertions);
            let log_dir = logging::get_log_base_dir();
            let timestamp = logging::get_boot_timestamp();

            std::fs::create_dir_all(&log_dir).ok();
            if let Err(error) = logging::prune_old_logs(&log_dir, std::time::SystemTime::now()) {
                eprintln!("[openlayer] Could not prune old log files: {error}");
            }

            let log_targets = if is_dev {
                println!("[openlayer] Logs will be written to: {}", log_dir.display());
                vec![
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                        path: log_dir,
                        file_name: Some(format!("openlayer-native-{}", timestamp)),
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                ]
            } else {
                vec![
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                        path: log_dir,
                        file_name: Some(format!("openlayer-native-{}", timestamp)),
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                ]
            };

            tauri_plugin_log::Builder::new()
                .targets(log_targets)
                .level(if is_dev {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .build()
        })
        .manage(daemon_manager)
        .manage(pty::PtyManager::new())
        .manage(PendingDeepLink::default())
        .manage(artifact_frame::ArtifactFrames::default())
        .register_uri_scheme_protocol(artifact_frame::SCHEME, |context, request| {
            artifact_frame::respond(context.app_handle(), &request)
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            get_host_id,
            get_process_cwd,
            take_pending_deep_link,
            loopback_redirect::begin_loopback_redirect,
            session_keychain::session_keychain_read,
            session_keychain::session_keychain_write,
            session_keychain::session_keychain_clear,
            start_daemon,
            stop_daemon,
            is_daemon_running,
            set_daemon_management,
            get_log_directory,
            get_current_log_files,
            get_editor_env,
            open_in_editor,
            save_window_state,
            set_window_theme,
            artifact_trace::save_artifact_trace,
            artifact_frame::artifact_frame_url,
            claude_diagnostics::check_claude_installed,
            claude_diagnostics::probe_coding_agent,
            claude_diagnostics::update_claude_code,
            workspace_setup::workspace_config_read,
            workspace_setup::workspace_config_write,
            workspace_setup::workspace_config_ensure_gitignore,
            workspace_setup::workspace_config_open_in_editor,
            workspace_setup::discover_git_repositories,
            workspace_setup::workspace_preflight,
            workspace_setup::workspace_create,
            workspace_setup::workspace_copy_globs,
            workspace_setup::workspace_run_setup,
            workspace_setup::workspace_remove_all,
            pty::pty_create,
            pty::pty_attach,
            pty::pty_detach,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_list,
            filescan::fuzzy_search_files,
            server_registry::servers_list,
            server_registry::servers_add,
            server_registry::servers_remove,
            server_registry::servers_activate,
            server_registry::servers_active,
        ])
        .setup(|app| {
            app.manage(server_registry::ServerRegistry::new(
                app.path().app_data_dir()?.join("servers.json"),
            ));

            app.manage(Arc::new(session_keychain::SessionKeychain::new(
                &app.config().identifier,
            )?));

            for window_config in app.config().app.windows.clone() {
                let app_handle = app.handle().clone();
                tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                    .on_web_resource_request(move |_request, response| {
                        csp::apply_active_server(response, || {
                            app_handle
                                .state::<server_registry::ServerRegistry>()
                                .current()
                        });
                    })
                    .build()?;
            }

            use tauri_plugin_store::StoreExt;

            if let Some(main_window) = app.get_webview_window("main") {
                let store_path = get_window_store_path();

                if let Ok(store) = app.store(&store_path) {
                    if let Some(window_state_value) = store.get("window_state") {
                        if let Ok(window_state) =
                            serde_json::from_value::<WindowState>(window_state_value)
                        {
                            if window_state.width > 0.0 && window_state.height > 0.0 {
                                let _ = main_window.set_size(tauri::PhysicalSize::new(
                                    window_state.width as u32,
                                    window_state.height as u32,
                                ));
                            }

                            if let (Some(x), Some(y)) = (window_state.x, window_state.y) {
                                if x >= 0.0 && y >= 0.0 {
                                    let _ = main_window.set_position(tauri::PhysicalPosition::new(
                                        x as i32, y as i32,
                                    ));
                                }
                            }

                            if window_state.maximized {
                                let _ = main_window.maximize();
                            }
                        }
                    }
                }
            }

            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;

                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    log::info!("[Tauri] App launched with deep link URLs: {:?}", urls);
                    let pending_deep_link = app.state::<PendingDeepLink>();
                    for url in urls {
                        match pending_deep_link.0.lock() {
                            Ok(mut pending) => {
                                *pending = Some(url.to_string());
                            }
                            Err(e) => {
                                log::error!("[Tauri] Failed to buffer pending deep link: {}", e);
                            }
                        }
                    }
                }

                let app_handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    let urls = event.urls();
                    log::info!("[Tauri] Received deep link URLs: {:?}", urls);
                    for url in urls {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }

                        if let Err(e) = app_handle.emit("deep-link", url.to_string()) {
                            log::error!("[Tauri] Failed to emit deep-link event: {}", e);
                        }
                    }
                });
            }

            let dm = app.state::<DaemonManager>();
            dm.start_health_monitor(app.handle().clone());

            Ok(())
        })
        .build(context)
        .expect("error while building tauri application")
        .run(move |app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Ready = event {
                if let Err(error) = set_devstack_dock_icon() {
                    log::error!("Failed to set devstack Dock icon: {}", error);
                }
            }

            if let tauri::RunEvent::Exit = event {
                let killed_ptys = app.state::<pty::PtyManager>().kill_all();
                log::info!("App exiting, killed {} PTY sessions", killed_ptys);
                log::info!("App exiting, stopping all daemons");
                exit_daemon_manager.set_shutting_down();
                exit_daemon_manager.stop_all_daemons();
            }
        });
}
