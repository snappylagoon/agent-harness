//! Privileged shell command adapter. Content is a raw Wry child and has no Tauri bridge.
use serde::Deserialize;
use tauri::{ipc::Channel, WebviewWindow};
#[allow(dead_code)]
pub(crate) mod driver;
mod automation_contract;
mod automation_relay;
#[cfg(windows)]
mod automation;
#[cfg(windows)]
mod automation_cleanup;
#[cfg(windows)]
mod automation_capture;
#[cfg(windows)]
mod automation_profile;
#[cfg(all(windows,debug_assertions))]
mod automation_evidence;
#[cfg(all(windows,debug_assertions))]
pub(crate) use automation_evidence::{install_automation_observer,AutomationEvidence};
#[cfg(windows)]
pub(crate) use automation_profile::{attest_browser_view,BrowserViewAttestation,preflight as preflight_browser_environment};
#[cfg(windows)]
pub(crate) use automation::{close_automation,BrowserPageDrain};
pub(crate) use automation_contract::Reference as BrowserControllerReference;
pub(crate) use automation_relay::{install_relay, BrowserRelay};
#[cfg(all(windows,debug_assertions))]
#[allow(unused_imports)]
pub(crate) use automation::{fixture_prepare,fixture_perform,fixture_cleanup,fixture_atomic_delay,fixture_denied};
#[cfg(windows)]
mod requests;
#[cfg(windows)]
mod region;
#[cfg(windows)]
pub(crate) mod windows;
#[allow(dead_code)]
pub(crate) mod surface;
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
    #[serde(default)]
    pub clip: Option<Clip>,
}
#[derive(Clone, Debug, Deserialize)]
pub struct Clip {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radii: [[f64; 2]; 4],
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
        #[serde(default)]
        shell_keys: Vec<String>,
        #[serde(default)]
        automation_action_id: Option<String>,
    },
    Navigate {
        url: String,
    },
    Geometry {
        geometry: Geometry,
    },
    #[serde(rename_all = "camelCase")]
    Keys {
        shell_keys: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    ResolveDownload {
        request_id: String,
        path: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    ResolvePermission {
        request_id: String,
        allow: bool,
    },
    #[serde(rename_all = "camelCase")]
    CancelRequest {
        request_id: String,
    },
    #[serde(rename_all = "camelCase")]
    CancelDownload {
        request_id: String,
    },
    Back,
    Forward,
    Reload,
    Stop,
    Focus,
    FocusShell,
    Close,
}
/// The one session channel is bound once. Re-deserializing it for every command resets Tauri ordering counters.
fn trusted(window: &WebviewWindow) -> Result<(), String> {
    let origin = window.url().map_err(|e| e.to_string())?;
    if window.label() != "main"
        || !matches!(
            origin.origin().ascii_serialization().as_str(),
            "http://tauri.localhost" | "tauri://localhost" | "http://localhost:1420"
        )
    {
        return Err("Browser commands require the trusted main shell".into());
    }
    Ok(())
}
async fn dispatch(
    window: WebviewWindow,
    operation: impl FnOnce(&tauri::Window) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    trusted(&window)?;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let app = window.app_handle().clone();
    let native = window.as_ref().window();
    app.run_on_main_thread(move || {
        let _ = tx.send(operation(&native));
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(15))
            .map_err(|e| e.to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn browser_connect(
    window: WebviewWindow,
    adapter_id: String,
    facts: Channel<serde_json::Value>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        dispatch(window, move |_| windows::connect(adapter_id, facts)).await
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        dispatch(window, move |_| surface::wry_owner::connect(adapter_id, facts)).await
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, adapter_id, facts);
        Err("Native browser is currently supported on Windows only".into())
    }
}
#[tauri::command]
pub async fn browser_command(
    window: WebviewWindow,
    adapter_id: String,
    command: Command,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        dispatch(window, move |native| {
            let facts = windows::session_channel(&adapter_id)?;
            windows::command(native, command, facts)
        })
        .await
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        dispatch(window, move |native| {
            let facts = surface::wry_owner::session_channel(&adapter_id)?;
            surface::wry_owner::command(native, command, facts)
        })
        .await
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, adapter_id, command);
        Err("Native browser is currently supported on Windows only".into())
    }
}
use tauri::Manager;

/// Closed trusted-shell entry; claims and receipts remain native-owned.
#[tauri::command]
pub async fn browser_control(window: WebviewWindow, operation: serde_json::Value) -> Result<serde_json::Value, String> {
    trusted(&window)?;
    #[cfg(windows)]
    { automation::control(window, operation).await }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    { let _ = window; surface::wry_owner::control(operation) }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    { let _ = operation; Err("Native browser control is unavailable on this platform".into()) }
}
