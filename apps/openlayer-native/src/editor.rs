use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

/// Opens `path` in the named editor ("cursor", "code", or "zed"), or with the system default when
/// no editor is named.
pub fn open<R: Runtime>(
    app: &AppHandle<R>,
    path: &str,
    editor: Option<&str>,
) -> Result<(), String> {
    let opener = app.opener();
    let Some(editor) = editor else {
        return opener
            .open_path(path, None::<&str>)
            .map_err(|e| format!("Failed to open with system default: {}", e));
    };
    let name = app_name(editor)?;
    // tauri-plugin-opener spawns fire-and-forget, so it never reports a missing application.
    check_installed(name)?;
    opener
        .open_path(path, Some(name))
        .map_err(|e| format!("Failed to open editor: {}", e))
}

fn app_name(editor: &str) -> Result<&'static str, String> {
    #[cfg(target_os = "macos")]
    let names = ("Cursor", "Visual Studio Code", "Zed");
    #[cfg(target_os = "windows")]
    let names = ("Cursor", "Code", "Zed");
    #[cfg(target_os = "linux")]
    let names = ("cursor", "code", "zed");
    let (cursor, vscode, zed) = names;
    match editor {
        "cursor" => Ok(cursor),
        "code" => Ok(vscode),
        "zed" => Ok(zed),
        _ => Err(format!("Unsupported editor: {}", editor)),
    }
}

fn check_installed(name: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let home = dirs::home_dir().ok_or("Failed to get home directory")?;
        let locations = [
            format!("/Applications/{}.app", name),
            format!("{}/Applications/{}.app", home.display(), name),
            format!("/System/Applications/{}.app", name),
        ];
        if locations
            .iter()
            .any(|location| std::path::Path::new(location).exists())
        {
            return Ok(());
        }
        Err(format!(
            "{} is not installed. Please install it from https://{}",
            name,
            match name {
                "Cursor" => "cursor.sh",
                "Visual Studio Code" => "code.visualstudio.com",
                "Zed" => "zed.dev",
                _ => "the editor's website",
            }
        ))
    }

    #[cfg(not(target_os = "macos"))]
    {
        let (lookup, missing) = if cfg!(target_os = "windows") {
            ("where", "is not installed. Please install it first.")
        } else {
            (
                "which",
                "is not installed or not in PATH. Please install it first.",
            )
        };
        let output = std::process::Command::new(lookup)
            .arg(name)
            .output()
            .map_err(|e| format!("Failed to check if {} exists: {}", name, e))?;
        if !output.status.success() {
            return Err(format!("{} {}", name, missing));
        }
        Ok(())
    }
}
