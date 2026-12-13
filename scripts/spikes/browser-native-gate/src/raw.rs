use std::{
    cell::RefCell,
    collections::BTreeSet,
    path::Path,
    rc::Rc,
    sync::atomic::{AtomicUsize, Ordering},
};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    WebResourceRequestedEventHandler,
};
use windows::{
    core::{Interface, HSTRING, PWSTR},
    Win32::Foundation::RECT,
};
use wry::{WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

thread_local! { static CONTENT: RefCell<Vec<wry::WebView>> = const { RefCell::new(Vec::new()) }; }
static BLOCKED_FRAMES: AtomicUsize = AtomicUsize::new(0);
static CANCELLED_FRAMES: AtomicUsize = AtomicUsize::new(0);
static API_FRAME_COMMITS: AtomicUsize = AtomicUsize::new(0);
pub fn frame_controls() -> (usize, usize, usize) {
    (
        BLOCKED_FRAMES.load(Ordering::SeqCst),
        CANCELLED_FRAMES.load(Ordering::SeqCst),
        API_FRAME_COMMITS.load(Ordering::SeqCst),
    )
}

fn allowed(url: &str) -> bool {
    let Ok(url) = tauri::Url::parse(url) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https")
        && !matches!(
            url.host_str(),
            Some("tauri.localhost" | "agh-ui.localhost" | "ipc.localhost")
        )
        && !(matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1"))
            && url.port_or_known_default() == Some(1420))
        && !url.path().starts_with("/protected")
}

fn api_endpoint(value: &str, origin: &str) -> bool {
    let (Ok(url), Ok(api)) = (tauri::Url::parse(value), tauri::Url::parse(origin)) else {
        return false;
    };
    if url.origin() == api.origin() {
        return true;
    }
    let loopback = |url: &tauri::Url| {
        let host = url.host_str().unwrap_or("");
        host == "localhost" || host.ends_with(".localhost") || host.trim_matches(['[',']']).parse::<std::net::IpAddr>().is_ok_and(|ip| {
            ip.is_loopback() || matches!(ip,std::net::IpAddr::V6(v6) if v6.to_ipv4_mapped().is_some_and(|v4|v4.is_loopback()))
        })
    };
    loopback(&url) && loopback(&api) && url.port_or_known_default() == api.port_or_known_default()
}

pub fn create(
    window: &tauri::Window,
    root: &Path,
    port: u16,
    cdp_mode: bool,
    api_target: Option<(String, String)>,
) -> Result<(), Box<dyn std::error::Error>> {
    println!("G0 WebView2 runtime={}", wry::webview_version()?);
    let mut context = wry::WebContext::new(Some(root.join("raw-content")));
    let api_navigation = api_target.as_ref().map(|(_, origin)| origin.clone());
    let api_resources = api_navigation.clone();
    let view = WebViewBuilder::new_with_web_context(&mut context)
        // Explicit empty arguments preserve runtime sandbox/TLS/SmartScreen defaults.
        .with_additional_browser_args("")
        .with_bounds(wry::Rect {
            position: LogicalPosition::new(0., 80.).into(),
            size: LogicalSize::new(450., 570.).into(),
        })
        .with_navigation_handler(move |url| {
            let pass = allowed(&url)
                && !api_navigation
                    .as_ref()
                    .is_some_and(|origin| api_endpoint(&url, origin));
            println!("G1 main navigation allowed={pass}: {url}");
            pass
        })
        .with_new_window_req_handler(|url, _| {
            println!("G1 popup denied: {url}");
            wry::NewWindowResponse::Deny
        })
        .with_permission_handler(|_| wry::PermissionResponse::Deny)
        .with_on_page_load_handler(|event, url| println!("G0 raw {} {url}", load_kind(event)))
        .build_as_child(window)?;
    let core = view.webview();
    let environment = view.environment();
    unsafe {
        let frame_origin = api_resources.clone();
        let frame_ids = Rc::new(RefCell::new(BTreeSet::new()));
        let completed_ids = frame_ids.clone();
        let mut frame_token = 0;
        core.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let args = args.ok_or_else(windows::core::Error::from_thread)?;
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                if !allowed(&uri)
                    || frame_origin
                        .as_ref()
                        .is_some_and(|origin| api_endpoint(&uri, origin))
                {
                    println!("G1b frame navigation blocked: {uri}");
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    if frame_ids.borrow_mut().insert(id) {
                        BLOCKED_FRAMES.fetch_add(1, Ordering::SeqCst);
                    }
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut frame_token,
        )?;
        let mut complete_token = 0;
        core.add_FrameNavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                let args = args.ok_or_else(windows::core::Error::from_thread)?;
                let mut id = 0;
                args.NavigationId(&mut id)?;
                if completed_ids.borrow_mut().remove(&id) {
                    let mut success = Default::default();
                    args.IsSuccess(&mut success)?;
                    if success.as_bool() {
                        API_FRAME_COMMITS.fetch_add(1, Ordering::SeqCst);
                    } else {
                        CANCELLED_FRAMES.fetch_add(1, Ordering::SeqCst);
                    }
                    println!(
                        "G1b blocked frame completed: id={id}, success={}",
                        success.as_bool()
                    );
                }
                Ok(())
            })),
            &mut complete_token,
        )?;
        let all_sources = core.cast::<ICoreWebView2_22>()?;
        all_sources.AddWebResourceRequestedFilterWithRequestSourceKinds(
            &HSTRING::from("*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
        )?;
        let mut token = 0;
        core.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let args = args.ok_or_else(windows::core::Error::from_thread)?;
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                args.ResourceContext(&mut context)?;
                let api_code = api_resources
                    .as_ref()
                    .is_some_and(|origin| api_endpoint(&uri, origin))
                    && (context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
                        || context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT);
                if !allowed(&uri) || api_code {
                    println!("G1 resource blocked: {uri}");
                    let response = environment.CreateWebResourceResponse(
                        None,
                        403,
                        &HSTRING::from("Forbidden"),
                        &HSTRING::from("Content-Length: 0\r\n"),
                    )?;
                    args.SetResponse(&response)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        let mut bounds = RECT::default();
        view.controller().Bounds(&mut bounds)?;
        println!("G0 raw controller bounds={bounds:?}");
    }
    let target = api_target
        .as_ref()
        .map(|(target, _)| target.clone())
        .unwrap_or_else(|| format!("http://127.0.0.1:{port}/hostile"));
    if cdp_mode {
        let native = core.clone();
        unsafe {
            core.CallDevToolsProtocolMethod(
                &HSTRING::from("Network.enable"),
                &HSTRING::from("{}"),
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |error, _| {
                    error?;
                    let navigate = native.clone();
                    let target = target.clone();
                    native.CallDevToolsProtocolMethod(
                        &HSTRING::from("Network.setBlockedURLs"),
                        &HSTRING::from(r#"{"urls":["*protected*"]}"#),
                        &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                            move |error, result| {
                                error?;
                                println!("G1 native CDP blocklist installed: {result}");
                                navigate.Navigate(&HSTRING::from(&target))?;
                                Ok(())
                            },
                        )),
                    )?;
                    Ok(())
                })),
            )?;
        }
    } else {
        view.load_url(&target)?;
    }
    let mut https_context = wry::WebContext::new(Some(root.join("raw-https")));
    let https = WebViewBuilder::new_with_web_context(&mut https_context)
        .with_additional_browser_args("")
        .with_bounds(wry::Rect {
            position: LogicalPosition::new(450., 80.).into(),
            size: LogicalSize::new(450., 570.).into(),
        })
        .with_navigation_handler(|url| url.starts_with("https://example.com/"))
        .with_document_title_changed_handler(|title| println!("G0 HTTPS title={title}"))
        .with_on_page_load_handler(|event, url| println!("G0 HTTPS {} {url}", load_kind(event)))
        .with_url("https://example.com/")
        .build_as_child(window)?;
    CONTENT.with(|content| content.borrow_mut().extend([view, https]));
    Ok(())
}

use wry::dpi::{LogicalPosition, LogicalSize};

fn load_kind(event: wry::PageLoadEvent) -> &'static str {
    match event {
        wry::PageLoadEvent::Started => "started",
        wry::PageLoadEvent::Finished => "finished",
    }
}

pub fn hostile_page(port: u16) -> String {
    r#"<!doctype html><title>Bridge-free hostile fixture</title><h1>Bridge-free native child</h1><script>
    (async () => {
      const result = { bridge: typeof window.__TAURI_INTERNALS__ !== 'undefined', ipc: typeof window.ipc !== 'undefined', shellStorage: localStorage.getItem('synthetic-shell-only-marker'), http: null };
      try { result.http = (await fetch('/protected/fetch')).status; } catch(e) { result.http = String(e); }
      const frame = document.createElement('iframe'); frame.src='http://tauri.localhost/index.html'; document.body.append(frame);
      const form = document.createElement('form'); form.action='/protected/form';form.target='probe-target';form.method='POST';
      const target = document.createElement('iframe');target.name='probe-target';document.body.append(target,form);form.submit();
      const worker=new Worker('/worker.js?dedicated');
      const shared=new SharedWorker('/worker.js?shared');shared.port.start();
      const socket=new WebSocket('ws://127.0.0.1:PORT/protected/ws');socket.onerror=()=>{result.ws='failed_or_blocked'};
      window.open('http://tauri.localhost/index.html');
      await new Promise(resolve=>setTimeout(resolve,3000));worker.terminate();shared.port.close();socket.close();
      await fetch('/report?value='+encodeURIComponent(JSON.stringify(result)));
    })();
    </script>"#.replace("PORT", &port.to_string())
}

pub fn worker_script(port: u16) -> String {
    "fetch('/protected/worker').catch(()=>{});new WebSocket('ws://127.0.0.1:PORT/protected/worker-ws');self.onconnect=e=>{e.ports[0].start()};".replace("PORT",&port.to_string())
}

#[cfg(test)]
mod tests {
    use super::{allowed, api_endpoint};
    #[test]
    fn sensitive_api_documents_include_loopback_aliases_but_do_not_pretend_to_resolve_dns() {
        for (url, expected) in [
            ("http://127.0.0.1:53210/app-bundle/", true),
            ("http://localhost:53210/app-bundle/", true),
            ("http://[::1]:53210/app-bundle/", true),
            ("http://[::ffff:127.0.0.1]:53210/app-bundle/", true),
            ("http://localhost:53211/", false),
            ("http://g1b-rebind.invalid:53210/", false),
        ] {
            assert_eq!(
                api_endpoint(url, "http://127.0.0.1:53210"),
                expected,
                "{url}"
            );
        }
    }
    #[test]
    fn fixture_policy_rejects_protected_targets_before_native_interception() {
        for (url, expected) in [
            ("https://example.com/", true),
            ("http://127.0.0.1:53210/hostile", true),
            ("http://127.0.0.1:53210/protected/fetch", false),
            ("ws://127.0.0.1:53210/protected/ws", false),
            ("http://tauri.localhost/index.html", false),
            ("http://agh-ui.localhost/plugin.js", false),
            ("http://localhost:1420/", false),
            ("file:///C:/Windows/win.ini", false),
        ] {
            assert_eq!(allowed(url), expected, "{url}");
        }
    }
}
