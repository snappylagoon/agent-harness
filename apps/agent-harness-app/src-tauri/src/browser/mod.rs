//! Privileged shell command adapter. Content is a raw Wry child and has no Tauri bridge.
use serde::Deserialize;
use tauri::{ipc::Channel, WebviewWindow};
#[cfg(windows)]
pub(crate) mod windows;
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Geometry {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub revision: u64,
    pub visible: bool,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    pub scope_key: String,
    pub pane_id: String,
    pub instance_id: String,
    #[serde(flatten)]
    pub action: Action,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    #[serde(rename_all = "camelCase")]
    Create {
        url: String,
        api_origin: String,
        geometry: Geometry,
    },
    Navigate {
        url: String,
    },
    Geometry {
        geometry: Geometry,
    },
    Back,
    Forward,
    Reload,
    Stop,
    Focus,
    Close,
}
/// A channel belongs exclusively to this trusted shell invocation; no global renderer event broadcast.
#[tauri::command]
pub async fn browser_command(
    window: WebviewWindow,
    command: Command,
    facts: Channel<serde_json::Value>,
) -> Result<(), String> {
    let origin = window.url().map_err(|e| e.to_string())?;
    if window.label() != "main"
        || !matches!(
            origin.origin().ascii_serialization().as_str(),
            "http://tauri.localhost" | "tauri://localhost" | "http://localhost:1420"
        )
    {
        return Err("Browser commands require the trusted main shell".into());
    }
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let app = window.app_handle().clone();
        let native = window.as_ref().window();
        app.run_on_main_thread(move || {
            let result = windows::command(&native, command, facts);
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(15))
                .map_err(|e| e.to_string())?
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (command, facts);
        Err("Native browser is currently supported on Windows only".into())
    }
}
use tauri::Manager;
