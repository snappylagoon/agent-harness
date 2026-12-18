mod audio_capture;
mod browser;
#[allow(dead_code)]
mod computer;
mod managed_desktop;
mod native_fixture;
#[cfg(windows)]
mod desktop_scope;
#[cfg(windows)]
mod browser_parent;
mod supervisor;
#[cfg(windows)]
pub(crate) use supervisor::reviewed_artifact;
#[cfg(windows)]
mod desktop_bootstrap;
#[cfg(windows)]
mod desktop_installation;
// Native custody owns reviewed startup, engine stdin, process birth and resource handles. The page consumes only guarded connection offers.
// This entry also:
//   - registers dialog, notification, opener and the retained managed transport,
//   - make the app data folder (the sidecar's working directory),
//   - the tray icon, and keeping the app alive in it when the window is closed (so approvals still notify),
//   - a Quit that first asks the page to stop the sidecar (`quit-requested`), then exits (`quit`), or exits on its own after a timeout,
//   - the `agh-ui` scheme: it serves the `.js` and `.css` files of an installed UI plugin (docs/UI_PLUGINS.md, "Code modules").
//
// Written from the Tauri v2 documentation. It compiled (`cargo check`, and `cargo test --lib` for the path rules below) on Windows x64 with Rust 1.100; the scheme itself has not run in WebView2 (docs/APP.md, "What was not run").

use std::{
    borrow::Cow,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    http::{header, Request, Response, StatusCode},
    AppHandle, Emitter, Manager, UriSchemeContext, WindowEvent,
};

/// The page's event for "stop the sidecar, then call `quit`". Spelled the same in `src/native/Tauri.ts`.
const QUIT_EVENT: &str = "quit-requested";

/// The custom scheme of the plugin module files. Spelled the same in `src/modules/UiOrigin.ts`.
const UI_SCHEME: &str = "agh-ui";
/// The biggest file the scheme serves (the plugin folder limit is 1 MB per file; this is the margin).
const UI_MAX_BYTES: u64 = 2 * 1024 * 1024;
/// The page origins that may fetch a module (a module script is a CORS request).
const UI_ALLOWED_ORIGINS: [&str; 3] = ["http://tauri.localhost", "tauri://localhost", "http://localhost:1420"];

/// Whether `origin` is a page origin of the app's main shell: the three fixed ones, and in a debug build also `http://localhost:<AGENT_HARNESS_DEV_PORT>`
/// (an isolated or parallel dev run on another Vite port, `scripts/DesktopParallel.ts`). A release build never reads the variable.
pub(crate) fn main_origin_allowed(origin: &str) -> bool {
    if UI_ALLOWED_ORIGINS.contains(&origin) {
        return true;
    }
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("AGENT_HARNESS_DEV_PORT").ok().filter(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())) {
        return origin == format!("http://localhost:{port}");
    }
    false
}

fn is_plugin_id(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

fn is_served_extension(name: &str) -> bool {
    match name.rsplit_once('.') {
        Some((stem, ext)) => !stem.is_empty() && (ext.eq_ignore_ascii_case("js") || ext.eq_ignore_ascii_case("css")),
        None => false,
    }
}

/// Maps a request path `/<plugin_id>/<relative path>` to a file under `root` (`<app data>/ui-plugins`), or `None` (the caller answers 404).
/// Only `.js` and `.css` files that exist, are regular files (no symlink), are at most `UI_MAX_BYTES` and stay inside the plugin folder.
fn resolve_ui_file(root: &Path, request_path: &str) -> Option<PathBuf> {
    let rest = request_path.strip_prefix('/')?;
    let segments: Vec<&str> = rest.split('/').collect();
    // the plugin id plus at least one file segment
    if segments.len() < 2 || !is_plugin_id(segments[0]) {
        return None;
    }
    for segment in &segments[1..] {
        let bad = segment.is_empty() || *segment == "." || *segment == ".." || segment.contains(['\\', '%', ':', '\0']);
        if bad {
            return None;
        }
    }
    if !is_served_extension(segments[segments.len() - 1]) {
        return None;
    }
    let plugin_dir = fs::canonicalize(root.join(segments[0])).ok()?;
    let file = root.join(segments.join("/"));
    let meta = fs::symlink_metadata(&file).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > UI_MAX_BYTES {
        return None;
    }
    let real = fs::canonicalize(&file).ok()?;
    real.starts_with(&plugin_dir).then_some(real)
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Cow::Borrowed(&[][..]))
        .expect("a static 404 response is valid")
}

/// The app data folder: `AGENT_HARNESS_DATA_DIR` when the launcher set it (the WebView2 end-to-end run, docs/TESTING.md: a clean folder, never the person's own), the platform's app data folder otherwise.
fn data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    match std::env::var_os("AGENT_HARNESS_DATA_DIR") {
        Some(dir) if !dir.is_empty() => Ok(PathBuf::from(dir)),
        _ => app.path().app_data_dir(),
    }
}

fn env_path(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

/// What the launcher overrode, for the page: the data folder, the plugins file, the workspaces folder and the host's default agent model (the last three `None` for a normal start).
#[tauri::command]
fn launch_overrides(app: AppHandle) -> Result<(String, Option<String>, Option<String>, Option<String>), String> {
    let dir = data_dir(&app).map_err(|error| error.to_string())?;
    Ok((dir.to_string_lossy().into_owned(), env_path("AGENT_HARNESS_PLUGINS"), env_path("AGENT_HARNESS_WORKSPACES_DIR"), env_path("AGENT_HARNESS_AGENT_MODEL")))
}

fn serve_ui_file(ctx: UriSchemeContext<'_, tauri::Wry>, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let Ok(data_dir) = data_dir(ctx.app_handle()) else {
        return not_found();
    };
    let Some(file) = resolve_ui_file(&data_dir.join("ui-plugins"), request.uri().path()) else {
        return not_found();
    };
    let Ok(bytes) = fs::read(&file) else {
        return not_found();
    };
    let is_css = file.extension().is_some_and(|e| e.eq_ignore_ascii_case("css"));
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, if is_css { "text/css; charset=utf-8" } else { "text/javascript; charset=utf-8" })
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    let origin = request.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if let Some(origin) = origin.filter(|o| main_origin_allowed(o)) {
        builder = builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    }
    builder.body(Cow::Owned(bytes)).unwrap_or_else(|_| not_found())
}

/// The active versioned sidecar binary, from `<data_dir>/sidecar-active.json` (docs/SELF_EDIT.md), or `None` when there is no valid pointer
/// (the bundled sidecar is used then). (unverified: not compiled here)
#[tauri::command]
fn active_sidecar(app: AppHandle) -> Option<String> {
    let dir = data_dir(&app).ok()?;
    let text = fs::read_to_string(dir.join("sidecar-active.json")).ok()?;
    parse_active_sidecar(&text)
}

/// The `path` of the pointer file's JSON, std only (`{"path":"...","prev":...}`); `None` for anything else. (unverified: not compiled here)
fn parse_active_sidecar(text: &str) -> Option<String> {
    let rest = &text[text.find("\"path\"")? + 6..];
    let rest = rest.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.chars();
    loop {
        match chars.next()? {
            '"' => break,
            '\\' => match chars.next()? {
                c @ ('"' | '\\' | '/') => out.push(c),
                _ => return None,
            },
            c => out.push(c),
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

#[tauri::command]
async fn quit(window:tauri::WebviewWindow,app: AppHandle,state:tauri::State<'_,managed_desktop::NativeDesktopState>)->Result<(),String> {
    managed_desktop::managed_desktop_shutdown(window,state).await?;
    #[cfg(windows)]
    browser::windows::close_all();
    app.exit(0);
    Ok(())
}

// UNVERIFIED: not compiled or run (no Rust toolchain here), written from the Tauri v2 updater documentation.
// The Rust side cannot verify that the user approved: the gate lives in scripts/selfedit/ShellUpdate.ts (`runShellUpdate`),
// which calls `shell_update_install` only after `requestApproval`. The plugin checks the signature against `plugins.updater.pubkey`.
#[derive(serde::Serialize)]
struct ShellUpdateInfo {
    version: String,
    notes: Option<String>,
    date: Option<String>,
}

/// The pending update of the shell, or `None` when the app is current.
#[tauri::command]
async fn shell_update_check(app: AppHandle) -> Result<Option<ShellUpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| ShellUpdateInfo { version: u.version.clone(), notes: u.body.clone(), date: u.date.map(|d| d.to_string()) }))
}

/// Downloads and installs the pending update (signature verified). Does not restart: the TypeScript supervisor decides when.
#[tauri::command]
async fn shell_update_install(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_updater::UpdaterExt;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    match update {
        Some(u) => u.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// The two response headers that decide whether a page may sit in the Browser pane's iframe.
const FRAME_HEADER_NAMES: [&str; 2] = ["x-frame-options", "content-security-policy"];
/// The most of a response read to find the end of its headers.
const FRAME_HEAD_MAX: usize = 64 * 1024;
const FRAME_IO_TIMEOUT: Duration = Duration::from_secs(2);

/// `host:port` and the path of an `http://127.0.0.1` or `http://localhost` url (the same hosts as the page's CSP `frame-src`); `None` for anything else.
fn loopback_target(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("http://")?;
    let (authority, path) = match rest.find(['/', '?', '#']) {
        Some(at) if rest.as_bytes()[at] == b'/' => (&rest[..at], rest[at..].split('#').next().unwrap_or("/").to_string()),
        Some(at) => (&rest[..at], format!("/{}", rest[at..].split('#').next().unwrap_or(""))),
        None => (rest, "/".to_string()),
    };
    let (host, port) = authority.rsplit_once(':').unwrap_or((authority, "80"));
    if (host != "127.0.0.1" && host != "localhost") || port.parse::<u16>().is_err() {
        return None;
    }
    Some((format!("{host}:{port}"), path))
}

/// The `x-frame-options` and `content-security-policy` headers (name lowercase, value as sent) of a raw response head.
fn parse_frame_headers(head: &str) -> Vec<(String, String)> {
    head.split("\r\n")
        .skip(1)
        .take_while(|line| !line.is_empty())
        .filter_map(|line| {
            let (name, value) = line.split_once(':')?;
            let name = name.trim().to_ascii_lowercase();
            FRAME_HEADER_NAMES.contains(&name.as_str()).then(|| (name, value.trim().to_string()))
        })
        .collect()
}

/// Read the framing headers of a loopback page. The webview cannot (the page is another origin, and an iframe that refuses framing still fires `load`),
/// so the shell asks with a plain GET over std TCP: no new crate, loopback only, short timeouts. UNVERIFIED in a real window.
#[tauri::command]
async fn frame_headers(url: String) -> Result<Vec<(String, String)>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Read, Write};
        use std::net::{TcpStream, ToSocketAddrs};
        let (authority, path) = loopback_target(&url).ok_or("not a loopback http url")?;
        let addr = authority.to_socket_addrs().map_err(|e| e.to_string())?.next().ok_or("no address")?;
        let mut stream = TcpStream::connect_timeout(&addr, FRAME_IO_TIMEOUT).map_err(|e| e.to_string())?;
        stream.set_read_timeout(Some(FRAME_IO_TIMEOUT)).map_err(|e| e.to_string())?;
        stream.set_write_timeout(Some(FRAME_IO_TIMEOUT)).map_err(|e| e.to_string())?;
        let request = format!("GET {path} HTTP/1.1\r\nHost: {authority}\r\nAccept: text/html\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 4096];
        while buffer.len() < FRAME_HEAD_MAX && !buffer.windows(4).any(|w| w == b"\r\n\r\n") {
            let read = stream.read(&mut chunk).map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            buffer.extend_from_slice(&chunk[..read]);
        }
        Ok::<_, String>(parse_frame_headers(&String::from_utf8_lossy(&buffer)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let selection=match native_fixture::select(){Ok(value)=>value,Err(_)=>{eprintln!("Managed desktop fixture provisioning refused");std::process::exit(2);}};
    let fixture=selection.window.is_some();
    #[cfg(windows)]
    if !fixture&&browser::preflight_browser_environment().is_err(){eprintln!("Managed desktop browser environment refused");std::process::exit(2);}
    let mut context=tauri::generate_context!();
    #[cfg(windows)]
    let normal_main=if !fixture{
        let main:Vec<_>=context.config_mut().app.windows.iter_mut().filter(|w|w.label=="main").collect();
        if main.len()!=1{eprintln!("Managed desktop main window refused");std::process::exit(2)}
        let main=main.into_iter().next().unwrap();main.create=false;
        // The top row of the page is the title bar: no native frame and no native menu bar. The window keeps its resize edges, its shadow and its snap; the page draws the buttons and the drag areas (docs/APP.md, Window frame). The fixture window below keeps its native frame and menu for the acceptance runs.
        main.decorations=false;Some(main.clone())
    }else{None};
    let fixture_main=if let Some(window)=&selection.window{
        let main:Vec<_>=context.config_mut().app.windows.iter_mut().filter(|w|w.label=="main").collect();
        if main.len()!=1{eprintln!("Managed desktop fixture window refused");std::process::exit(2);}
        let main=main.into_iter().next().unwrap();
        // Tauri's config path accepts relative data directories only. Override
        // the validated absolute fixture path on the native builder itself.
        main.create=false;main.data_directory=None;
        main.additional_browser_args=window.debug_port.map(|port|format!("--remote-debugging-port={port} --remote-debugging-address=127.0.0.1"));
        Some((main.clone(),window.data_directory.clone()))
    }else{None};
    let fixture_actions=selection.window.clone();let fixture_window=selection.window;
    let builder=tauri::Builder::default()
        .manage(selection.state)
        .register_uri_scheme_protocol(UI_SCHEME, serve_ui_file)
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());
    let builder=if fixture{builder}else{builder.plugin(tauri_plugin_updater::Builder::new().build())};
    builder.invoke_handler(tauri::generate_handler![browser::browser_connect, browser::browser_command, browser::browser_control, computer::computer_connect, computer::computer_command, computer::computer_control, managed_desktop::managed_desktop_bootstrap, managed_desktop::managed_desktop_resolve, managed_desktop::managed_desktop_observe, managed_desktop::managed_desktop_ack, managed_desktop::managed_desktop_connect, managed_desktop::managed_desktop_disconnect, managed_desktop::managed_desktop_shutdown, quit, launch_overrides, active_sidecar, shell_update_check, shell_update_install, frame_headers, audio_capture::dictation_native_available, audio_capture::dictation_capture_start, audio_capture::dictation_capture_stop])
        .on_page_load(move |view,payload|{
            #[cfg(windows)]
            if view.label()=="main"&&payload.event()==tauri::webview::PageLoadEvent::Started{browser::windows::reset_renderer();audio_capture::install_main_webview_permissions(view);}
            #[cfg(target_os = "linux")]
            if view.label()=="main"&&payload.event()==tauri::webview::PageLoadEvent::Started{audio_capture::enable_media_stream(view);}
            #[cfg(windows)]
            if view.label()=="main"&&payload.event()==tauri::webview::PageLoadEvent::Finished{if let Some(window)=&fixture_window{window.attest(view,payload.url().origin().ascii_serialization());}else{desktop_installation::attest_main(view,payload.url().origin().ascii_serialization());}}
        })
        .setup(move |app| {
            #[cfg(windows)]
            if !fixture{
                supervisor::normal_provider::reject_inherited_provider_environment()?;
                let resources=app.path().resource_dir()?;
                let data=data_dir(app.handle())?;
                // Preserve the usual main profile; an explicit disposable data override isolates its profile too.
                let profile=if std::env::var_os("AGENT_HARNESS_DATA_DIR").is_some_and(|v|!v.is_empty()){data.join("webview")}else{app.path().app_local_data_dir()?};
                let installation=desktop_installation::load(&resources,&data,&profile)?;
                app.state::<managed_desktop::NativeDesktopState>().install_default(installation).map_err(std::io::Error::other)?;
                tauri::WebviewWindowBuilder::from_config(app.handle(),normal_main.as_ref().ok_or_else(||std::io::Error::other("managed_desktop_main_unavailable"))?)?.data_directory(profile).build()?;
            }
            #[cfg(windows)]
            browser::install_relay(std::sync::Arc::new(browser_parent::RetainedBrowserRelay::new(app.handle().clone())))?;
            if let Some((config,profile))=fixture_main{
                tauri::WebviewWindowBuilder::from_config(app.handle(),&config)?.data_directory(profile).build()?;
            }
            // The sidecar runs here; a relative libSQL path in its plugins file lands in this folder.
            std::fs::create_dir_all(data_dir(app.handle())?)?;

            let show_item = MenuItem::with_id(app, "show", "Show Agent Harness", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
            // The main window has no native menu bar: the old File > Quit is the "..." menu of the page, which sends the same QUIT_EVENT.
            #[cfg(all(windows,debug_assertions))]
            if fixture{
                let stop=MenuItem::with_id(app,"fixture-stop","Stop owned fixture engine",true,None::<&str>)?;
                let actions=tauri::menu::Submenu::with_items(app,"Fixture",true,&[&stop])?;
                if fixture_actions.as_ref().is_some_and(|window|window.has_chat()){actions.append(&MenuItem::with_id(app,"fixture-chat","Select owned fixture Chat",true,None::<&str>)?)?;}
                app.set_menu(Menu::with_items(app,&[&actions])?)?;
            }

            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Agent Harness")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    #[cfg(all(windows,debug_assertions))]
                    "fixture-chat" if fixture=>{
                        if let (Some(window),Some(actions))=(app.get_webview_window("main"),fixture_actions.clone()){
                            let handle=app.clone();tauri::async_runtime::spawn(async move{
                                let result=async{
                                    if handle.state::<managed_desktop::NativeDesktopState>().observed_registration()?.is_none(){return Err("fixture_chat_unavailable".to_string())}
                                    let offer=managed_desktop::managed_desktop_bootstrap(window.clone(),handle.state::<managed_desktop::NativeDesktopState>()).await?;
                                    let value=serde_json::to_value(offer).map_err(|_|"fixture_chat_unavailable")?;
                                    actions.select_chat(&window,value.get("artifactDigest").and_then(serde_json::Value::as_str).ok_or("fixture_chat_unavailable")?).map_err(|_|"fixture_chat_unavailable".to_string())
                                }.await;
                                eprintln!("fixture_managed_chat {}",if result.is_ok(){"selected"}else{"refused"});
                            });
                        }
                    }
                    #[cfg(debug_assertions)]
                    "fixture-stop" if fixture=>{
                        if let Some(window)=app.get_webview_window("main"){
                            let handle=app.clone();tauri::async_runtime::spawn(async move{
                                let result=managed_desktop::managed_desktop_shutdown(window,handle.state::<managed_desktop::NativeDesktopState>()).await;
                                eprintln!("fixture_managed_stop {}",if result.is_ok(){"closed"}else{"refused"});
                            });
                        }
                    }
                    "show" => show_main_window(app),
                    "quit" => {
                        let _ = app.emit(QUIT_EVENT, ());
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;
            Ok(())
        })
        // Closing the window hides it; the tray's Quit ends the app.
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if matches!(event,WindowEvent::Moved(_)|WindowEvent::ScaleFactorChanged{..}){browser::windows::parent_moved();}
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(context)
        .expect("error while running the Agent Harness app");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_headers_are_loopback_only_and_keep_the_two_that_matter() {
        assert_eq!(loopback_target("http://127.0.0.1:8080/a?b=1"), Some(("127.0.0.1:8080".to_string(), "/a?b=1".to_string())));
        assert_eq!(loopback_target("http://localhost:3000"), Some(("localhost:3000".to_string(), "/".to_string())));
        assert_eq!(loopback_target("http://localhost:3000?x=1"), Some(("localhost:3000".to_string(), "/?x=1".to_string())));
        for refused in ["https://localhost:3000/", "http://example.com:80/", "http://127.0.0.1.evil.com:80/", "file:///x"] {
            assert!(loopback_target(refused).is_none(), "should refuse {refused:?}");
        }
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nX-Frame-Options: DENY\r\nContent-Security-Policy: frame-ancestors 'none'\r\n\r\n<h1>";
        assert_eq!(
            parse_frame_headers(head),
            vec![("x-frame-options".to_string(), "DENY".to_string()), ("content-security-policy".to_string(), "frame-ancestors 'none'".to_string())]
        );
    }

    #[test]
    fn parses_the_active_sidecar_pointer() {
        assert_eq!(parse_active_sidecar(r#"{"path":"C:/d/binaries/a.exe","prev":null}"#).as_deref(), Some("C:/d/binaries/a.exe"));
        assert_eq!(parse_active_sidecar(r#"{"path":"C:\\d\\a.exe"}"#).as_deref(), Some(r"C:\d\a.exe"));
        for bad in ["", "garbage", r#"{"path":""}"#, r#"{"path":3}"#, r#"{"path":"unterminated"#] {
            assert!(parse_active_sidecar(bad).is_none(), "should refuse {bad:?}");
        }
    }

    /// A plugin folder tree built with std only, removed on drop.
    struct Tree(PathBuf);

    impl Tree {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("agh-ui-test-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("pomodoro/sub")).unwrap();
            fs::create_dir_all(root.join("other")).unwrap();
            fs::write(root.join("pomodoro/module.js"), "export default 1").unwrap();
            fs::write(root.join("pomodoro/sub/Module.CSS"), "a{}").unwrap();
            fs::write(root.join("pomodoro/ui.plugin.json"), "{}").unwrap();
            fs::write(root.join("pomodoro/.status"), "{}").unwrap();
            fs::write(root.join("other/secret.js"), "x").unwrap();
            Tree(root)
        }
    }

    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn serves_js_and_css_inside_the_plugin_folder() {
        let tree = Tree::new("ok");
        assert!(resolve_ui_file(&tree.0, "/pomodoro/module.js").is_some());
        assert!(resolve_ui_file(&tree.0, "/pomodoro/sub/Module.CSS").is_some());
    }

    #[test]
    fn refuses_every_bad_path() {
        let tree = Tree::new("bad");
        let cases = [
            "/pomodoro/../other/secret.js",
            "/pomodoro/sub/../../other/secret.js",
            "/pomodoro/%2e%2e/other/secret.js",
            "/pomodoro/sub\\..\\module.js",
            "/..%2fother/secret.js",
            "/Pomodoro/module.js",
            "/_x/module.js",
            "/pomodoro/ui.plugin.json",
            "/pomodoro/.status",
            "/pomodoro/module.js.map",
            "/pomodoro/missing.js",
            "/pomodoro/",
            "/pomodoro",
            "/",
            "",
            "pomodoro/module.js",
            "//pomodoro/module.js",
            "/pomodoro/C:/module.js",
        ];
        for case in cases {
            assert!(resolve_ui_file(&tree.0, case).is_none(), "should refuse {case:?}");
        }
    }

    #[test]
    fn refuses_a_file_over_the_size_limit() {
        let tree = Tree::new("big");
        fs::write(tree.0.join("pomodoro/big.js"), vec![b'a'; (UI_MAX_BYTES + 1) as usize]).unwrap();
        assert!(resolve_ui_file(&tree.0, "/pomodoro/big.js").is_none());
    }
}
