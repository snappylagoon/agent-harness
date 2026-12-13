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
use tauri::{webview::WebviewBuilder, LogicalPosition, LogicalSize, WebviewUrl};
mod raw;
static SHELL_MARKER: AtomicBool = AtomicBool::new(false);
static PRIVILEGED_CALLS: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone, Copy, PartialEq)]
enum GateMode {
    Tauri,
    Raw,
    RawCdp,
    G1b,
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
        _ => panic!("unknown fixture mode"),
    };
    let cdp_mode = mode == GateMode::RawCdp;
    let raw_mode = mode != GateMode::Tauri;
    let api_target = if mode == GateMode::G1b {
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
            let body = if is_worker {
                raw::worker_script(port)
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
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(45));
        eprintln!("STALE: native fixture deadline");
        std::process::exit(2);
    });
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![privileged_probe])
        .setup(move |app| {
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
                raw::create(&window, &root, port, cdp_mode, api_target)?;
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
                if mode == GateMode::G1b {
                    let shell = SHELL_MARKER.load(Ordering::SeqCst);
                    let privileged = PRIVILEGED_CALLS.load(Ordering::SeqCst);
                    let (blocked,cancelled,committed)=raw::frame_controls();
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
