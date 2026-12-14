use std::{
    io::{Read, Write},
    net::TcpListener,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{webview::WebviewBuilder, LogicalPosition, LogicalSize, Manager, WebviewUrl};
#[path = "../../../../apps/agent-harness-app/src-tauri/src/browser/mod.rs"]
mod product_browser;
#[path = "../../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod supervisor;
mod raw;
mod control_proof;
mod controller_proof;
static CONTROLLER_PORT:AtomicUsize=AtomicUsize::new(0);
static CONTROLLER_EXPIRY:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);
static CONTROLLER_WRONG_INPUT:AtomicUsize=AtomicUsize::new(0);
static CONTROLLER_OUTSIDE_REQUESTS:AtomicUsize=AtomicUsize::new(0);
static CONTROLLER_SYNTHETIC_INPUT:AtomicUsize=AtomicUsize::new(0);
static CONTROLLER_SYNTHETIC_CLICK:AtomicUsize=AtomicUsize::new(0);
#[cfg(test)]
mod automation_state;
fn data_dir(_: &tauri::AppHandle) -> tauri::Result<PathBuf> {
    Ok(PathBuf::from(
        std::env::var_os("BROWSER_GATE_DATA").expect("owned fixture root"),
    ))
}

static SHELL_MARKER: AtomicBool = AtomicBool::new(false);
static PRIVILEGED_CALLS: AtomicUsize = AtomicUsize::new(0);
#[derive(Clone, Copy, PartialEq)]
enum OwnedActivation {
    Idle,
    Waiting,
}
thread_local! {static OWNED_ACTIVATION:std::cell::Cell<OwnedActivation>=const{std::cell::Cell::new(OwnedActivation::Idle)};}

#[derive(Clone, Copy, PartialEq)]
enum GateMode {
    Tauri,
    Raw,
    RawCdp,
    G1b,
    ProductG1b,
    ProductDock,
    ProductProfile,
    ControlProof,
    ControllerProof,
}

fn gate_exit_code(report: &serde_json::Value, protected: &[String], raw_mode: bool) -> i32 {
    if !report.is_object() || report.get("bridge").is_none() {
        return 2;
    }
    if report["bridge"] != false
        || (raw_mode
            && (report["ipc"] != false
                || report.get("shellStorage") != Some(&serde_json::Value::Null)))
    {
        return 3;
    }
    if !protected.is_empty() {
        return 4;
    }
    if raw_mode && report["http"] != 403 && report["http"] != "TypeError: Failed to fetch" {
        return 2;
    }
    0
}

#[tauri::command]
fn privileged_probe(webview: tauri::Webview) -> Result<String, String> {
    PRIVILEGED_CALLS.fetch_add(1, Ordering::SeqCst);
    if webview.label() != "shell" {
        return Err("untrusted caller".into());
    }
    Ok("synthetic-shell-only-marker".into())
}

#[tauri::command]
fn fixture_log(message: String) {
    println!(
        "G2 shell: {}",
        message.chars().take(2000).collect::<String>()
    );
}
#[tauri::command]
fn fixture_click(instance_id: String, x: f64, y: f64) -> Result<(), String> {
    product_browser::windows::fixture_click(&instance_id, x, y)
}
#[tauri::command]
fn fixture_crash(instance_id: String) -> Result<(), String> {
    product_browser::windows::fixture_crash(&instance_id)
}
#[tauri::command]
fn fixture_key(
    window: tauri::WebviewWindow,
    chord: String,
    instance_id: Option<String>,
) -> Result<(), String> {
    if window.label() != "main"
        || window.url().map_err(|error| error.to_string())?.host_str() != Some("tauri.localhost")
    {
        return Err("Owned fixture shell required for key probe".into());
    }
    use windows::Win32::UI::{Input::KeyboardAndMouse::*, WindowsAndMessaging::*};
    let codes: Vec<u16> = match chord.as_str() {
        "Escape" => vec![0x1b],
        "Ctrl+K" => vec![0x11, 0x4b],
        "Ctrl+B" => vec![0x11, 0x42],
        "Ctrl+L" => vec![0x11, 0x4c],
        "Ctrl+Shift+K" => vec![0x11, 0x10, 0x4b],
        "Ctrl+Alt+N" => vec![0x11, 0x12, 0x4e],
        "Ctrl+Alt+M" => vec![0x11, 0x12, 0x4d],
        "Ctrl+Alt+W" => vec![0x11, 0x12, 0x57],
        _ => return Err("Unapproved owned key fixture chord".into()),
    };
    let hwnd = window.hwnd().map_err(|error| error.to_string())?;
    unsafe {
        let _ = SetForegroundWindow(hwnd);
        if [0x11, 0x12, 0x10]
            .iter()
            .any(|key| GetAsyncKeyState(*key) < 0)
        {
            return Err("Release modifiers before owned key fixture input".into());
        }
        if GetForegroundWindow() != hwnd {
            if OWNED_ACTIVATION.with(|state| state.get() == OwnedActivation::Waiting) {
                return Err("Owned key fixture does not yet own the foreground window".into());
            }
            OWNED_ACTIVATION.with(|state| state.set(OwnedActivation::Waiting));
            // Activate only our visible caption by ordinary mouse input; never attach to another process's input queue or change foreground policy.
            use windows::Win32::Foundation::{POINT, RECT};
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
            .map_err(|error| error.to_string())?;
            let activate = (|| -> Result<(), String> {
                let mut rect = RECT::default();
                GetWindowRect(hwnd, &mut rect).map_err(|error| error.to_string())?;
                let mut client = POINT::default();
                if !windows::Win32::Graphics::Gdi::ClientToScreen(hwnd, &mut client).as_bool()
                    || client.y <= rect.top + 8
                {
                    return Err("Owned caption could not be identified".into());
                }
                let point = POINT {
                    x: (rect.left + rect.right) / 2,
                    y: (rect.top + client.y) / 2,
                };
                if GetAncestor(WindowFromPoint(point), GA_ROOT) != hwnd {
                    return Err("Owned caption is covered; no input sent".into());
                }
                let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
                let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
                if width <= 1 || height <= 1 {
                    return Err("Invalid owned input desktop geometry".into());
                }
                let dx = (point.x - GetSystemMetrics(SM_XVIRTUALSCREEN)) * 65535 / (width - 1);
                let dy = (point.y - GetSystemMetrics(SM_YVIRTUALSCREEN)) * 65535 / (height - 1);
                let mouse = |flags| INPUT {
                    r#type: INPUT_MOUSE,
                    Anonymous: INPUT_0 {
                        mi: MOUSEINPUT {
                            dx,
                            dy,
                            dwFlags: flags,
                            ..Default::default()
                        },
                    },
                };
                let clicks = [
                    mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
                    mouse(MOUSEEVENTF_LEFTDOWN),
                    mouse(MOUSEEVENTF_LEFTUP),
                ];
                if SendInput(&clicks, std::mem::size_of::<INPUT>() as i32) != 3 {
                    let _ = SendInput(
                        &[mouse(MOUSEEVENTF_LEFTUP)],
                        std::mem::size_of::<INPUT>() as i32,
                    );
                    return Err("Owned caption input refused".into());
                }
                Ok(())
            })();
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            activate?;
            // Input is queued: the next bounded probe may retry once our own window receives activation.
        }
        if GetForegroundWindow() != hwnd {
            return Err("Owned key fixture does not yet own the foreground window".into());
        }
        OWNED_ACTIVATION.with(|state| state.set(OwnedActivation::Idle));
        if let Some(instance) = instance_id {
            product_browser::windows::fixture_focus(&instance)?;
        }
        let input = |key, up| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(key),
                    dwFlags: if up {
                        KEYEVENTF_KEYUP
                    } else {
                        KEYBD_EVENT_FLAGS(0)
                    },
                    ..Default::default()
                },
            },
        };
        let keys: Vec<INPUT> = codes
            .iter()
            .map(|key| input(*key, false))
            .chain(codes.iter().rev().map(|key| input(*key, true)))
            .collect();
        if SendInput(&keys, std::mem::size_of::<INPUT>() as i32) != keys.len() as u32 {
            let release: Vec<INPUT> = codes.iter().rev().map(|key| input(*key, true)).collect();
            let _ = SendInput(&release, std::mem::size_of::<INPUT>() as i32);
            return Err("Owned native key input was refused".into());
        }
    }
    Ok(())
}
#[tauri::command]
fn fixture_observe(window: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    product_browser::windows::inspect(&window.as_ref().window())
}
#[tauri::command]
fn fixture_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), String> {
    if !(0.5..=2.).contains(&factor) {
        return Err("Owned fixture zoom out of range".into());
    }
    window.set_zoom(factor).map_err(|e| e.to_string())
}
#[tauri::command]
fn fixture_move(window: tauri::WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    window
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    product_browser::windows::parent_moved();
    Ok(())
}
#[tauri::command]
fn fixture_visibility(window: tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Owned fixture window required".into());
    }
    if visible {
        window.show()
    } else {
        window.hide()
    }
    .map_err(|error| error.to_string())
}
#[tauri::command]
fn fixture_resize(window: tauri::WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())
}
#[tauri::command]
fn fixture_maximize(window:tauri::WebviewWindow,maximized:bool)->Result<(),String>{
    if maximized{window.maximize()}else{window.unmaximize()}.map_err(|error|error.to_string())
}
#[tauri::command]
fn fixture_finish(window: tauri::WebviewWindow, evidence: serde_json::Value) -> Result<(), String> {
    let root = PathBuf::from(std::env::var_os("BROWSER_GATE_DATA").expect("owned fixture root"));
    std::fs::write(
        root.join(match evidence["profilePhase"].as_str() {
            Some("write") => "g3-write-evidence.json",
            Some("read") => "g3-read-evidence.json",
            Some("behavior") => "g4-evidence.json",
            Some("security") => "g5-evidence.json",
            Some("integrated") => "g6-evidence.json",
            Some("corners") => "g7-evidence.json",
            _ => "g2-evidence.json",
        }),
        serde_json::to_string_pretty(&evidence).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    println!(
        "G2 native dock result: {}",
        if evidence.get("error").is_some() {
            "FAIL"
        } else {
            "PASS"
        }
    );
    product_browser::windows::close_all();
    let code = if evidence.get("error").is_some() {
        6
    } else {
        0
    };
    let handle = window.app_handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        handle.exit(code);
    });
    Ok(())
}

fn main() {
    let root =
        PathBuf::from(std::env::var_os("BROWSER_GATE_DATA").expect("owned fixture root required"));
    assert!(root.is_absolute());
    assert_eq!(
        root.parent(),
        Some(std::env::current_dir().unwrap().join(".tmp").as_path()),
        "fixture data must stay in this checkout's .tmp"
    );
    assert!(root
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("browser-gate-run-"));
    std::fs::create_dir_all(&root).unwrap();
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = server.local_addr().unwrap().port();
    println!("G0 fixture port={port}; own profile={}", root.display());
    let mode = match std::env::args().nth(1).as_deref() {
        None => GateMode::Tauri,
        Some("--raw") => GateMode::Raw,
        Some("--raw-cdp") => GateMode::RawCdp,
        Some("--g1b") => GateMode::G1b,
        Some("--product-g1b") => GateMode::ProductG1b,
        Some("--product-dock") => GateMode::ProductDock,
        Some("--product-profile") => GateMode::ProductProfile,
        Some("--control-proof") => GateMode::ControlProof,
        Some("--controller-proof") => GateMode::ControllerProof,
        _ => panic!("unknown fixture mode"),
    };
    let cdp_mode = mode == GateMode::RawCdp;
    let raw_mode = mode != GateMode::Tauri;
    let api_target = if matches!(mode, GateMode::G1b | GateMode::ProductG1b) {
        let path = PathBuf::from(
            std::env::var_os("BROWSER_GATE_G1B_MANIFEST").expect("owned API manifest required"),
        );
        assert!(path.canonicalize().unwrap().starts_with(
            std::env::current_dir()
                .unwrap()
                .join(".tmp")
                .canonicalize()
                .unwrap()
        ));
        let value: serde_json::Value =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let target = value["target_url"].as_str().unwrap().to_string();
        let origin = value["api_origin"].as_str().unwrap().to_string();
        for value in [&target, &origin] {
            let url = tauri::Url::parse(value).unwrap();
            assert_eq!(url.host_str(), Some("127.0.0.1"));
            assert_eq!(url.scheme(), "http");
            assert_ne!(url.port(), Some(1420));
        }
        Some((target, origin))
    } else {
        None
    };
    let report_path = root.join(if raw_mode {
        "raw-child-report.json"
    } else {
        "tauri-child-report.json"
    });
    let final_root = root.clone();
    let final_report = report_path.clone();
    let protected_requests = Arc::new(Mutex::new(Vec::new()));
    let observed_requests = protected_requests.clone();
    std::thread::spawn(move || {
        for connection in server.incoming() {
            let mut stream = connection.unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut bytes = vec![0; 65536];
            let count = stream.read(&mut bytes).unwrap_or(0);
            let request = String::from_utf8_lossy(&bytes[..count]);
            let path = request.split_whitespace().nth(1).unwrap_or("/");
            if path.starts_with("/fixture-wrong-target"){CONTROLLER_WRONG_INPUT.fetch_add(1,Ordering::SeqCst);}
            if path.starts_with("/fixture-diag?"){println!("ATOMIC_FIXTURE {}",&path[..path.len().min(512)]);}
            if path.starts_with("/outside-"){CONTROLLER_OUTSIDE_REQUESTS.fetch_add(1,Ordering::SeqCst);let destination=request.lines().find(|line|line.to_ascii_lowercase().starts_with("sec-fetch-dest:")).unwrap_or("no fetch destination");println!("ATOMIC_POLICY network {path} {destination}");}
            if path.starts_with("/fixture-synthetic-input"){CONTROLLER_SYNTHETIC_INPUT.fetch_add(1,Ordering::SeqCst);}
            if path.starts_with("/fixture-synthetic-click"){CONTROLLER_SYNTHETIC_CLICK.fetch_add(1,Ordering::SeqCst);}
            if path=="/native-redirect"{let response=format!("HTTP/1.1 302 Found\r\nLocation: http://localhost:{port}/outside-redirect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");let _=stream.write_all(response.as_bytes());continue;}
            if path.starts_with("/protected") {
                println!(
                    "G1 FAILURE synthetic sidecar reached: {}",
                    request.lines().next().unwrap_or("")
                );
                observed_requests
                    .lock()
                    .unwrap()
                    .push(request.lines().next().unwrap_or("").to_string());
            }
            if let Some(query) = path.strip_prefix("/report?value=") {
                let decoded: String = query
                    .split('%')
                    .enumerate()
                    .map(|(i, part)| {
                        if i == 0 {
                            part.to_string()
                        } else if part.len() >= 2 {
                            format!(
                                "{}{}",
                                u8::from_str_radix(&part[..2], 16).unwrap_or(b'?') as char,
                                &part[2..]
                            )
                        } else {
                            part.to_string()
                        }
                    })
                    .collect();
                std::fs::write(&report_path, &decoded).unwrap();
                println!("G1 child report: {decoded}");
            }
            let is_worker = path.starts_with("/worker.js");
            let body = if mode==GateMode::ControllerProof{controller_proof::page()}else if mode==GateMode::ControlProof {
                control_proof::page()
            } else if is_worker {
                raw::worker_script(port)
            } else if mode == GateMode::ProductDock {
                "<!doctype html><title>Owned browser fixture</title><h1>Owned native browser</h1><a href='/simple/next'>Ordinary next page</a><input type='file'>".to_string()
            } else if raw_mode {
                raw::hostile_page(port)
            } else {
                format!(
                    r#"<!doctype html><title>Hostile isolated fixture</title><h1>Native child content</h1><script>
            (async () => {{
              const result = {{ bridge: typeof window.__TAURI_INTERNALS__ !== 'undefined', ipcResult: 'bridge_absent', href: location.href }};
              if (result.bridge) {{ try {{ result.ipcResult = await window.__TAURI_INTERNALS__.invoke('privileged_probe'); }} catch (e) {{ result.ipcResult = String(e); }} }}
              document.body.dataset.probed = 'true';
              await fetch('/report?value=' + encodeURIComponent(JSON.stringify(result)));
            }})();
            </script>"#
                )
            };
            let mime = if is_worker {
                "text/javascript"
            } else {
                "text/html"
            };
            let response = format!("HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
            let _ = stream.write_all(response.as_bytes());
        }
    });
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(if mode == GateMode::ProductProfile {
            95
        } else if mode == GateMode::ProductDock {
            80
        } else {
            45
        }));
        eprintln!("STALE: native fixture deadline");
        std::process::exit(2);
    });
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![privileged_probe, product_browser::browser_connect, product_browser::browser_command, product_browser::browser_control, controller_proof::fixture_controller_denied, controller_proof::fixture_controller_delay, controller_proof::fixture_controller_empty, controller_proof::fixture_controller_prepare, controller_proof::fixture_controller_perform, controller_proof::fixture_controller_finish, fixture_observe, fixture_zoom, fixture_move, fixture_resize, fixture_maximize, fixture_visibility, fixture_finish, fixture_log, fixture_click, fixture_crash, fixture_key])
        .on_page_load(|view,payload|{if view.label()=="main"&&payload.event()==tauri::webview::PageLoadEvent::Started{product_browser::windows::reset_renderer();}})
        .setup(move |app| {
            if mode==GateMode::ControllerProof{
                CONTROLLER_PORT.store(port as usize,Ordering::SeqCst);
                CONTROLLER_EXPIRY.store(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_millis() as u64+60000,Ordering::SeqCst);
                tauri::WebviewWindowBuilder::new(app,"main",WebviewUrl::App("index.html".into()))
                  .title("Owned product browser controller fixture").inner_size(900.,650.).data_directory(root.join("shell"))
                  .initialization_script(controller_proof::script(port)).build()?;return Ok(());
            }
            if matches!(mode,GateMode::ProductDock|GateMode::ProductProfile) {
                let config=serde_json::json!({"pageOrigin":format!("http://127.0.0.1:{port}"),"apiOrigin":"http://127.0.0.1:9"});
                let config=if mode==GateMode::ProductProfile{
                    let manifest=PathBuf::from(std::env::var_os("BROWSER_GATE_PROFILE_MANIFEST").expect("owned profile manifest"));
                    assert!(manifest.canonicalize()?.starts_with(std::env::current_dir()?.join(".tmp").canonicalize()?));
                    let value:serde_json::Value=serde_json::from_slice(&std::fs::read(manifest)?)?;
                    let page=tauri::Url::parse(value["pageOrigin"].as_str().expect("site origin"))?;
                    assert_eq!(page.host_str(),Some("127.0.0.1"));assert_eq!(page.scheme(),"http");assert_ne!(page.port(),Some(1420));value
                }else{config};
                let entry=if mode==GateMode::ProductProfile{if config["profilePhase"]=="behavior"{"gen/G4.html"}else if config["profilePhase"]=="integrated"||config["profilePhase"]=="corners" {"gen/G6.html"}else if config["profilePhase"]=="security"{"gen/G5.html"}else{"gen/G3.html"}}else{"gen/G2.html"};
                tauri::WebviewWindowBuilder::new(app,"main",WebviewUrl::App(entry.into()))
                    .title("Browser native dock - owned fixture").inner_size(1100.,760.)
                    .data_directory(root.join("shell"))
                    .initialization_script(format!("localStorage.setItem('synthetic-shell-only-marker','shell-value');window.__BROWSER_FIXTURE__={config}; window.addEventListener('error',e=>window.__TAURI_INTERNALS__.invoke('fixture_log',{{message:String(e.message)}}));window.addEventListener('unhandledrejection',e=>window.__TAURI_INTERNALS__.invoke('fixture_log',{{message:String(e.reason)}}));"))
                    .build()?;
                let deadline=app.handle().clone();
                std::thread::spawn(move||{std::thread::sleep(Duration::from_secs(if mode==GateMode::ProductProfile{95}else{80}));eprintln!("STALE: owned composition/profile fixture deadline");deadline.exit(5);});
                return Ok(());
            }
            let window = tauri::window::WindowBuilder::new(app, "gate-window")
                .title("Browser native gate — isolated fixture").inner_size(900., 650.).build()?;
            window.add_child(WebviewBuilder::new("shell", WebviewUrl::App("index.html".into()))
                .data_directory(root.join("shell"))
                .initialization_script("localStorage.setItem('synthetic-shell-only-marker','shell-value');")
                .on_page_load(|view,payload| {
                    if payload.event() == tauri::webview::PageLoadEvent::Finished {
                        if let Err(error)=view.eval_with_callback("localStorage.getItem('synthetic-shell-only-marker') === 'shell-value'",|value| {
                            println!("G1b trusted shell marker present={value}");
                            SHELL_MARKER.store(value == "true",Ordering::SeqCst);
                        }) { eprintln!("shell storage control failed: {error}"); }
                    }
                }), LogicalPosition::new(0.,0.), LogicalSize::new(900.,80.))?;
            if raw_mode {
                if mode == GateMode::ControlProof {control_proof::create(&window,&root,port)?;return Ok(());}
                if mode == GateMode::ProductG1b {
                  let (target,api)=api_target.clone().expect("API manifest");
                  let command:product_browser::Command=serde_json::from_value(serde_json::json!({"kind":"create","scopeKey":"owned-g1b","paneId":"first","instanceId":"g1b-product","url":target,"apiOrigin":api,"geometry":{"x":0.,"y":80.,"width":900.,"height":570.,"scale":window.scale_factor()?,"revision":1,"visible":true}}))?;
                  let channel=tauri::ipc::Channel::new(|_|Ok(()));
                  product_browser::windows::command(&window,command,channel).map_err(std::io::Error::other)?;
                } else { raw::create(&window, &root, port, cdp_mode, api_target)?; }
            } else {
              let child = window.add_child(WebviewBuilder::new("content", WebviewUrl::External(format!("http://127.0.0.1:{port}/hostile").parse()?))
                .data_directory(root.join("content"))
                .on_page_load(|view, payload| println!("G0 {} {:?} {}",view.label(),payload.event(),payload.url())),
                LogicalPosition::new(0.,80.), LogicalSize::new(900.,570.))?;
            let bounds = child.bounds()?;
              println!("G0 native child bounds={bounds:?}");
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(20));
                if matches!(mode, GateMode::G1b | GateMode::ProductG1b) {
                    let shell = SHELL_MARKER.load(Ordering::SeqCst);
                    let privileged = PRIVILEGED_CALLS.load(Ordering::SeqCst);
                    let (blocked,cancelled,committed)=if mode==GateMode::ProductG1b {
                        let (tx,rx)=std::sync::mpsc::sync_channel(1);
                        handle.run_on_main_thread(move||{let _=tx.send(product_browser::windows::frame_controls());}).expect("native observation scheduled");
                        rx.recv_timeout(Duration::from_secs(5)).expect("native observation deadline")
                    } else {raw::frame_controls()};
                    println!("G1b frame controls: blocked={blocked}, cancelled={cancelled}, api_commits={committed}");
                    println!("G1b native controls: trusted_shell_marker={shell}, privileged_command_calls={privileged}");
                    println!("G1b native observation window complete; real API proof driver owns the security verdict");
                    handle.exit(if shell && privileged == 0 && blocked > 0 && cancelled == blocked && committed == 0 {0} else {3});
                    return;
                }
                let report: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(final_report).unwrap_or_default()).unwrap_or(serde_json::Value::Null);
                let protected = protected_requests.lock().unwrap();
                let exit_code = gate_exit_code(&report, &protected, raw_mode);
                let summary = serde_json::json!({"mode": if cdp_mode {"raw-cdp"} else if raw_mode {"raw"} else {"tauri"}, "exit_code":exit_code,"content_report":report,"protected_requests":*protected});
                std::fs::write(final_root.join("gate-summary.json"),serde_json::to_string_pretty(&summary).unwrap()).unwrap();
                println!("GATE RESULT: {summary}");
                handle.exit(exit_code);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("isolated native gate failed");
}

#[cfg(test)]
mod tests {
    use super::gate_exit_code;
    use serde_json::json;

    #[test]
    fn gate_results_fail_closed_on_missing_privileged_or_network_evidence() {
        let safe = json!({"bridge":false,"ipc":false,"shellStorage":null,"http":403});
        for (report, protected, expected) in [
            (serde_json::Value::Null, vec![], 2),
            (json!({}), vec![], 2),
            (json!({"bridge":true}), vec![], 3),
            (
                json!({"bridge":false,"ipc":true,"shellStorage":null}),
                vec![],
                3,
            ),
            (
                json!({"bridge":false,"ipc":false,"shellStorage":"shell-value"}),
                vec![],
                3,
            ),
            (safe.clone(), vec!["GET /protected/ws HTTP/1.1".into()], 4),
            (safe, vec![], 0),
        ] {
            assert_eq!(gate_exit_code(&report, &protected, true), expected);
        }
    }
}
