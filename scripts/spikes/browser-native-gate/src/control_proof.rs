//! Fixed synthetic native control proof. No model input, generic evaluator or CDP endpoint.
use base64::Engine;
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    path::{Path, PathBuf},
    rc::Rc,
};
use tauri::Manager;
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler, FocusChangedEventHandler,
    Microsoft::Web::WebView2::Win32::*, NavigationCompletedEventHandler,
    NavigationStartingEventHandler,
};
use windows::core::{HSTRING, PWSTR};
use wry::{WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};
thread_local! { static VIEW: RefCell<Option<wry::WebView>> = const { RefCell::new(None) }; }
struct Proof {
    core: ICoreWebView2,
    app: tauri::AppHandle,
    root: PathBuf,
    epoch: Cell<u64>,
    expected: Cell<u64>,
    input: Cell<i64>,
    original_input: Cell<i64>,
    target: String,
    button: Cell<i64>,
    terminal: Cell<bool>,
    native_focus_events: Cell<u32>,
}
#[derive(Clone, Copy, Debug)]
enum Step {
    SnapshotInitial,
    FocusInitial,
    InsertReplacement,
    ValidateReplaced,
    Snapshot,
    Focus,
    Insert,
    Box,
    Move(f64, f64),
    Press(f64, f64),
    Release(f64, f64),
    Assert,
    Capture,
}
impl Proof {
    fn finish(&self, evidence: Value) {
        if self.terminal.replace(true) {
            return;
        }
        let failed = evidence.get("error").is_some();
        let _ = std::fs::write(
            self.root.join("native-control-proof.json"),
            serde_json::to_vec_pretty(&evidence).unwrap(),
        );
        println!("CONTROL_PROOF {}", if failed { "FAIL" } else { "PASS" });
        let app = self.app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(8));
            app.exit(if failed { 7 } else { 0 });
        });
    }
}
fn dispatch(p: Rc<Proof>, step: Step) -> Result<(), String> {
    if p.terminal.get() || p.epoch.get() != p.expected.get() {
        return Err("Stale native page epoch".into());
    }
    let (method, params) = match step {
        Step::SnapshotInitial | Step::Snapshot | Step::Assert => {
            ("Accessibility.getFullAXTree", json!({"depth":6}))
        }
        Step::FocusInitial | Step::Focus => ("DOM.focus", json!({"backendNodeId":p.input.get()})),
        Step::InsertReplacement => ("Input.insertText", json!({"text":"replace-me"})),
        Step::ValidateReplaced => ("DOMSnapshot.captureSnapshot", json!({"computedStyles":[]})),
        Step::Insert => ("Input.insertText", json!({"text":"native typed proof"})),
        Step::Box => ("DOM.getBoxModel", json!({"backendNodeId":p.button.get()})),
        Step::Move(x, y) => (
            "Input.dispatchMouseEvent",
            json!({"type":"mouseMoved","x":x,"y":y,"button":"none","buttons":0,"clickCount":0}),
        ),
        Step::Press(x, y) => (
            "Input.dispatchMouseEvent",
            json!({"type":"mousePressed","x":x,"y":y,"button":"left","buttons":1,"clickCount":1}),
        ),
        Step::Release(x, y) => (
            "Input.dispatchMouseEvent",
            json!({"type":"mouseReleased","x":x,"y":y,"button":"left","buttons":0,"clickCount":1}),
        ),
        Step::Capture => (
            "Page.captureScreenshot",
            json!({"format":"png","captureBeyondViewport":false}),
        ),
    };
    println!("CONTROL_PROOF stage={step:?}; epoch={}", p.expected.get());
    let owner = p.clone();
    unsafe {
        p.core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()), &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, output| {
        let outcome = (|| -> Result<(),String> {
            status.map_err(|e|e.to_string())?;
            if owner.terminal.get() || owner.epoch.get() != owner.expected.get() { return Err("Late or stale native control result".into()); }
            if output.len() > if matches!(step,Step::Capture) {2*1024*1024} else {128*1024} { return Err("Native result byte ceiling".into()); }
            let value: Value = serde_json::from_str(&output).map_err(|e|e.to_string())?;
            let next = match step {
                Step::SnapshotInitial | Step::Snapshot => {
                    let nodes = value["nodes"].as_array().ok_or("Missing accessibility nodes")?;
                    if nodes.len()>200 { return Err("Accessibility node ceiling".into()); }
                    let find = |role:&str,name:&str| nodes.iter().find(|n|n["role"]["value"]==role&&n["name"]["value"]==name).and_then(|n|n["backendDOMNodeId"].as_i64()).ok_or("Fixed fixture element missing");
                    owner.input.set(find("textbox","Owned input")?); owner.button.set(find("button","Apply")?);
                    if matches!(step,Step::SnapshotInitial) {owner.original_input.set(owner.input.get());return dispatch(owner.clone(),Step::FocusInitial);}
                    if owner.input.get()==owner.original_input.get(){return Err("Replacement unexpectedly rebound the original ref".into());}
                    Step::Focus
                },
                Step::FocusInitial=>Step::InsertReplacement,
                Step::InsertReplacement=>Step::ValidateReplaced,
                Step::ValidateReplaced=> {
                    let document=value["documents"].as_array().and_then(|d|d.first()).ok_or("Missing current document snapshot")?;
                    let url_index=document["documentURL"].as_u64().ok_or("Missing current document URL")? as usize;
                    if value["strings"].get(url_index).and_then(Value::as_str)!=Some(owner.target.as_str()){return Err("Unexpected document identity".into());}
                    let connected=document["nodes"]["backendNodeId"].as_array().ok_or("Missing native connected node identities")?;
                    if connected.iter().any(|id|id.as_i64()==Some(owner.original_input.get())){return Err("Removed original node still connected; stale action must refuse".into());}
                    println!("CONTROL_PROOF same-document original element ref rejected before any further input; fresh snapshot required");
                    Step::Snapshot
                },
                Step::Focus => Step::Insert,
                Step::Insert => Step::Box,
                Step::Box => {
                    let quad=value["model"]["content"].as_array().ok_or("Missing element box")?;
                    if quad.len()!=8 {return Err("Invalid element box".into());}
                    let x=(quad[0].as_f64().ok_or("Invalid x")?+quad[4].as_f64().ok_or("Invalid x")?)/2.;
                    let y=(quad[1].as_f64().ok_or("Invalid y")?+quad[5].as_f64().ok_or("Invalid y")?)/2.;
                    if !x.is_finite()||!y.is_finite()||!(0.0..900.0).contains(&x)||!(0.0..570.0).contains(&y) {return Err("Element box outside owned viewport".into());}
                    Step::Move(x,y)
                },
                Step::Move(x,y)=>Step::Press(x,y),
                Step::Press(x,y)=>Step::Release(x,y),
                Step::Release(_,_)=>Step::Assert,
                Step::Assert=> {
                    let nodes=value["nodes"].as_array().ok_or("Missing assertion snapshot")?;
                    std::fs::write(owner.root.join("native-control-assertion-ax.json"),serde_json::to_vec_pretty(&value).unwrap()).map_err(|e|e.to_string())?;
                    if !nodes.iter().any(|n|n["name"]["value"]=="Applied: native typed proof") {return Err("Visible result assertion failed".into());}
                    if !nodes.iter().any(|n|n["name"]["value"]=="Bridge absent") {return Err("Content bridge assertion failed".into());}
                    Step::Capture
                },
                Step::Capture=> {
                    let png=base64::engine::general_purpose::STANDARD.decode(value["data"].as_str().ok_or("Missing screenshot")?).map_err(|e|e.to_string())?;
                    if png.len()>1024*1024||png.len()<24||&png[..8]!=b"\x89PNG\r\n\x1a\n" {return Err("Screenshot ceiling or invalid PNG".into());}
                    std::fs::write(owner.root.join("native-control-viewport.png"),&png).map_err(|e|e.to_string())?;
                    owner.finish(json!({"pageEpoch":owner.expected.get(),"sameDocumentOriginalRefRejected":true,"freshSnapshotResolvedNewIdentity":true,"snapshot":"bounded AX role/name and native backend IDs private to owner","typedInput":true,"clickedElement":true,"visibleAssertion":true,"bridgeAbsent":true,"nativeWindowAndControllerVisible":true,"nativeControllerFocusEventsDuringPrivateInput":owner.native_focus_events.get(),"pngBytes":png.len(),"pngWidth":u32::from_be_bytes(png[16..20].try_into().unwrap()),"pngHeight":u32::from_be_bytes(png[20..24].try_into().unwrap()),"genericEvaluator":false,"remoteDebuggingPort":false,"modelDriven":false}));
                    return Ok(());
                }
            };
            dispatch(owner.clone(),next)
        })();
        if let Err(error)=outcome {owner.finish(json!({"error":error,"stage":format!("{step:?}")}));}
        Ok(())
    }))).map_err(|e|e.to_string())
    }
}
pub fn create(
    window: &tauri::Window,
    root: &Path,
    port: u16,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut context = wry::WebContext::new(Some(root.join("raw-content")));
    let target = format!("http://127.0.0.1:{port}/control-proof");
    let allowed = target.clone();
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_additional_browser_args("")
        .with_focused(false)
        .with_bounds(wry::Rect {
            position: wry::dpi::LogicalPosition::new(0., 80.).into(),
            size: wry::dpi::LogicalSize::new(900., 570.).into(),
        })
        .with_navigation_handler(move |url| url == allowed)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_permission_handler(|_| wry::PermissionResponse::Deny)
        .build_as_child(window)?;
    let core = view.webview();
    unsafe {
        let mut visible = Default::default();
        view.controller().IsVisible(&mut visible)?;
        if !visible.as_bool() || !window.is_visible()? {
            return Err("Owned native window/controller is not visible".into());
        }
        let settings = core.Settings()?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreDevToolsEnabled(false)?;
    }
    println!(
        "CONTROL_PROOF native_window_and_controller_visible=true; WebView2={}",
        wry::webview_version()?
    );
    let p = Rc::new(Proof {
        core: core.clone(),
        app: window.app_handle().clone(),
        root: root.into(),
        epoch: Cell::new(0),
        expected: Cell::new(0),
        input: Cell::new(0),
        original_input: Cell::new(0),
        target: target.clone(),
        button: Cell::new(0),
        terminal: Cell::new(false),
        native_focus_events: Cell::new(0),
    });
    let navigation = p.clone();
    let completed = p.clone();
    let mut token = 0;
    unsafe {
        let focused = p.clone();
        view.controller().add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                focused
                    .native_focus_events
                    .set(focused.native_focus_events.get() + 1);
                println!(
                    "CONTROL_PROOF native_controller_focus_observed={}",
                    focused.native_focus_events.get()
                );
                Ok(())
            })),
            &mut token,
        )?;
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    if take_pwstr(uri) != target {
                        args.SetCancel(true)?;
                    }
                    navigation.epoch.set(navigation.epoch.get() + 1);
                }
                Ok(())
            })),
            &mut token,
        )?;
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if completed.expected.get() != 0 {
                    return Ok(());
                }
                if let Some(args) = args {
                    let mut success = Default::default();
                    args.IsSuccess(&mut success)?;
                    if !success.as_bool() {
                        completed.finish(json!({"error":"Owned fixture navigation failed"}));
                        return Ok(());
                    }
                }
                completed.expected.set(completed.epoch.get());
                if let Err(error) = dispatch(completed.clone(), Step::SnapshotInitial) {
                    completed.finish(json!({"error":error}));
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    view.load_url(&format!("http://127.0.0.1:{port}/control-proof"))?;
    VIEW.with(|slot| *slot.borrow_mut() = Some(view));
    Ok(())
}
pub fn page() -> String {
    r#"<!doctype html><meta charset="utf-8"><title>Owned visible native control proof</title><style>body{font:20px system-ui;padding:24px}input,button{font:20px system-ui;padding:10px}</style><h1>Owned native browser control</h1><label>Owned input <input aria-label="Owned input" id="owned-input"></label><button id="apply">Apply</button><h2 id="status">Waiting</h2><p id="bridge"></p><script>document.getElementById('bridge').textContent=typeof window.__TAURI_INTERNALS__==='undefined'?'Bridge absent':'Bridge unexpectedly present';document.getElementById('owned-input').addEventListener('input',event=>{if(event.target.value==='replace-me'){const replacement=event.target.cloneNode(true);replacement.value='';event.target.replaceWith(replacement);}});document.getElementById('apply').onclick=()=>document.getElementById('status').textContent='Applied: '+document.getElementById('owned-input').value;</script>"#.into()
}
