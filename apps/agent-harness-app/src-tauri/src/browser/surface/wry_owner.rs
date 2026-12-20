
























use super::{
    geometry_valid, page_allowed, watchdog_fact_body, Done, FactSink, SurfaceOwner, SurfacePlan, SurfaceSpec, SurfaceTarget,
};
use crate::browser::driver::inpage::{HostEvent, HostSender, InPageEngine, ScriptHost};
use crate::browser::driver::profile::ProfileMode;
use crate::browser::driver::{
    code, CaptureLimits, CapturedPng, CleanupFact, DialogKind, DocumentFact, EngineFault, EngineKind, PopupPolicy, WatchdogEvent,
    WatchdogFact, WatchdogState,
};
use crate::browser::{Action, Command, Geometry};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, Manager};
use wry::{NewWindowResponse, WebViewBuilder};

#[cfg(target_os = "linux")]
use super::linux as native;
#[cfg(target_os = "macos")]
use super::macos as native;


const DRIVER_BUNDLE: &str = include_str!("../driver/driver_script.js");

const DIALOG_PREFIX: &str = "agent-harness.dialog\t";

const CAPTURE_WAIT: Duration = Duration::from_secs(10);

const POPUP_SHARES_OPENER: bool = cfg!(target_os = "macos");

fn dialog_script() -> String {
    format!(
        "(()=>{{const post=window.ipc.postMessage.bind(window.ipc);let n=0;\
         const note=(kind,m)=>{{try{{post({prefix}+JSON.stringify({{id:'d'+(++n),kind,message:String(m===undefined?'':m).slice(0,1000)}}))}}catch(e){{}}}};\
         window.alert=m=>{{note('alert',m);}};window.confirm=m=>{{note('confirm',m);return false;}};window.prompt=m=>{{note('prompt',m);return null;}};}})();",
        prefix = Value::String(DIALOG_PREFIX.into())
    )
}


struct Hooks {
    watchdog: RefCell<WatchdogState>,
    pending: RefCell<Vec<WatchdogFact>>,
    facts: FactSink,
    download: RefCell<Option<(String, String)>>,
    next_download: Cell<u64>,
    next_popup: Cell<u64>,
}

impl Hooks {
    fn apply(&self, event: WatchdogEvent, detail: Option<&str>) {
        let fact = self.watchdog.borrow_mut().apply(event);
        if let Some(fact) = fact {
            self.pending.borrow_mut().push(fact);
            (self.facts)(watchdog_fact_body(fact, detail));
        }
    }
}


type SharedDocument = Arc<Mutex<DocumentFact>>;

fn origin_of(url: &str) -> String {
    tauri::Url::parse(url).map(|u| u.origin().ascii_serialization()).unwrap_or_default()
}

fn hex(text: &str) -> String {
    text.bytes().map(|b| format!("{b:02x}")).collect()
}

pub(crate) struct WrySurface {
    view: RefCell<Option<wry::WebView>>,
    command: Command,
    hooks: Rc<Hooks>,
    revision: Cell<u64>,
    downloads_dir: PathBuf,
    persistent: bool,
}

impl WrySurface {
    fn view(&self) -> Result<std::cell::Ref<'_, wry::WebView>, String> {
        std::cell::Ref::filter_map(self.view.borrow(), Option::as_ref).map_err(|_| "Browser view closed".to_string())
    }
    fn history(&self, script: &str) -> Result<(), String> {
        self.view()?.evaluate_script(script).map_err(|e| e.to_string())
    }
}

impl SurfaceOwner for WrySurface {
    fn create(window: &tauri::Window, spec: SurfaceSpec<'_>, facts: FactSink) -> Result<Self, String> {
        let instance = spec.command.instance_id.clone();
        let api_origin = match &spec.command.action {
            Action::Create { api_origin, .. } => api_origin.clone(),
            _ => return Err("Create expected".into()),
        };
        let api = tauri::Url::parse(&api_origin).map_err(|e| e.to_string())?;
        let data = crate::data_dir(window.app_handle()).map_err(|e| e.to_string())?;
        let root = data.join("browser-profiles").join("v1").join(hex(&spec.command.scope_key));
        let downloads_dir = data.join("browser-downloads").join(hex(&instance));
        std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&downloads_dir).map_err(|e| e.to_string())?;

        let hooks = Rc::new(Hooks {
            watchdog: RefCell::new(WatchdogState::new(&spec.plan.capabilities, PopupPolicy::Block)),
            pending: RefCell::new(Vec::new()),
            facts: facts.clone(),
            download: RefCell::new(None),
            next_download: Cell::new(0),
            next_popup: Cell::new(0),
        });
        let document: SharedDocument = Arc::new(Mutex::new(DocumentFact { epoch: 0, url: String::new() }));
        let host = MarshalHost::new(window.app_handle().clone(), instance.clone(), document.clone());
        let tx = host.sender();
        let engine = InPageEngine::new(host, instance.clone());
        let init = engine.init_script(DRIVER_BUNDLE);
        let navigation = Rc::new(Cell::new(0u64));
        let title = Rc::new(RefCell::new(String::new()));

        let snapshot = {
            let (facts, document, navigation, title) = (facts.clone(), document.clone(), navigation.clone(), title.clone());
            Rc::new(move |phase: &'static str| {
                let url = document.lock().map(|d| d.url.clone()).unwrap_or_default();
                facts(json!({"kind":"snapshot","snapshot":{"url":url,"title":title.borrow().clone(),"favicon":null,"canBack":false,"canForward":false,"phase":phase,"navigationId":navigation.get(),"error":null}}));
            })
        };

        let nav_facts = facts.clone();
        let ipc_tx: HostSender = tx.clone();
        let (ipc_hooks, ipc_view) = (hooks.clone(), instance.clone());
        let (load_hooks, load_tx, load_doc, load_nav, load_snapshot) =
            (hooks.clone(), tx.clone(), document.clone(), navigation.clone(), snapshot.clone());
        let title_snapshot = snapshot.clone();
        let title_cell = title.clone();
        let (popup_hooks, popup_instance) = (hooks.clone(), instance.clone());
        let (dl_hooks, dl_dir, done_hooks) = (hooks.clone(), downloads_dir.clone(), hooks.clone());
        let initial = spec.url.to_string();
        let geometry = spec.geometry.clone();

        let view = native::build_view(window, spec.plan, &spec.command.scope_key, &root, |builder: WebViewBuilder<'_>| {
            builder
                .with_visible(false)
                .with_initialization_script_for_main_only(init, false)
                .with_initialization_script_for_main_only(dialog_script(), false)
                .with_url(initial)
                .with_navigation_handler(move |url| {
                    let allowed = page_allowed(&url, &api);
                    if !allowed {
                        nav_facts(json!({"kind":"notice","message":"A protected or unsupported address was blocked"}));
                    }
                    allowed
                })
                .with_ipc_handler(move |request| {
                    let origin = origin_of(&request.uri().to_string());
                    let text = request.into_body();
                    if let Some(report) = text.strip_prefix(DIALOG_PREFIX) {
                        if let Ok(report) = serde_json::from_str::<Value>(report) {
                            let id = report.get("id").and_then(Value::as_str).unwrap_or("d0").to_string();
                            let message = report.get("message").and_then(Value::as_str).unwrap_or("").to_string();
                            if let Ok(kind) = serde_json::from_value::<DialogKind>(report.get("kind").cloned().unwrap_or(Value::Null)) {
                                ipc_hooks.apply(WatchdogEvent::DialogOpened { id: id.clone(), kind, message }, None);
                                ipc_hooks.apply(WatchdogEvent::DialogClosed { id }, None);
                            }
                        }
                        return;
                    }
                    let _ = ipc_tx.send(HostEvent::Message { view_id: ipc_view.clone(), origin, text });
                })
                .with_on_page_load_handler(move |event, url| match event {
                    wry::PageLoadEvent::Started => {
                        load_nav.set(load_nav.get() + 1);
                        if let Ok(mut doc) = load_doc.lock() {
                            doc.epoch += 1;
                            doc.url = url;
                        }
                        load_hooks.apply(WatchdogEvent::Navigated, None);
                        let _ = load_tx.send(HostEvent::Navigated);
                        load_snapshot("loading");
                    }
                    wry::PageLoadEvent::Finished => load_snapshot("ready"),
                })
                .with_document_title_changed_handler(move |text| {
                    *title_cell.borrow_mut() = text;
                    title_snapshot("ready");
                })
                .with_new_window_req_handler(move |url, _features| {
                    let id = popup_hooks.next_popup.get() + 1;
                    popup_hooks.next_popup.set(id);
                    popup_hooks.apply(
                        WatchdogEvent::PopupRequested {
                            id: format!("p{id}"),
                            opener_instance: popup_instance.clone(),
                            url: url.clone(),
                            shares_opener_controller: POPUP_SHARES_OPENER,
                        },
                        Some(&url),
                    );
                    NewWindowResponse::Deny
                })
                .with_download_started_handler(move |url, path| {
                    let id = dl_hooks.next_download.get() + 1;
                    dl_hooks.next_download.set(id);
                    let id = format!("dl{id}");
                    *dl_hooks.download.borrow_mut() = Some((id.clone(), url.clone()));
                    dl_hooks.apply(WatchdogEvent::DownloadStarted { id: id.clone(), url: url.clone() }, Some(&url));
                    *path = dl_dir.join(format!("{id}.download"));
                    true
                })
                .with_download_completed_handler(move |url, path, ok| {
                    let current = done_hooks.download.borrow_mut().take();
                    let Some((id, started)) = current else { return };
                    if started != url {
                        return;
                    }
                    let event = if ok {
                        WatchdogEvent::DownloadCompleted { id, path: path.map(|p| p.to_string_lossy().into_owned()) }
                    } else {
                        WatchdogEvent::DownloadFailed { id }
                    };
                    done_hooks.apply(event, None);
                })
        })?;
        apply_geometry(&view, &geometry)?;
        ENGINES
            .lock()
            .map_err(|_| "Engine registry poisoned".to_string())?
            .insert(instance, Arc::new(Mutex::new(engine)));
        Ok(Self {
            view: RefCell::new(Some(view)),
            command: spec.command.clone(),
            hooks,
            revision: Cell::new(geometry.revision),
            downloads_dir,
            persistent: spec.plan.persistent_profile,
        })
    }

    fn navigate(&self, url: &str) -> Result<(), String> {
        self.view()?.load_url(url).map_err(|e| e.to_string())
    }

    fn set_geometry(&self, geometry: &Geometry) -> Result<(), String> {
        if geometry.revision <= self.revision.get() {
            return Ok(());
        }
        apply_geometry(&self.view()?, geometry)?;
        self.revision.set(geometry.revision);
        Ok(())
    }

    fn close(&mut self) -> CleanupFact {
        let closed = self.view.borrow_mut().take().is_some();
        self.hooks.apply(WatchdogEvent::Closed, None);
        let _ = std::fs::remove_dir_all(&self.downloads_dir);
        CleanupFact { native_closed: closed, profile_released: !self.persistent || closed }
    }

    fn evaluate(&self, script: &str, done: Done<Value>) {
        let view = match self.view() {
            Ok(view) => view,
            Err(_) => return done(Err(EngineFault::Unavailable)),
        };
        let slot = Arc::new(Mutex::new(Some(done)));
        let callback = slot.clone();
        let started = view.evaluate_script_with_callback(script, move |text| {
            if let Some(done) = callback.lock().ok().and_then(|mut s| s.take()) {
                done(parse_eval_result(&text));
            }
        });
        if started.is_err() {
            if let Some(done) = slot.lock().ok().and_then(|mut s| s.take()) {
                done(Err(EngineFault::Unavailable));
            }
        }
    }

    fn capture_viewport(&self, limits: CaptureLimits, done: Done<CapturedPng>) {
        match self.view() {
            Ok(view) => native::snapshot(&view, limits, done),
            Err(_) => done(Err(EngineFault::Unavailable)),
        }
    }

    fn drain_watchdog(&self) -> Vec<WatchdogFact> {
        std::mem::take(&mut *self.hooks.pending.borrow_mut())
    }
}


pub(crate) fn parse_eval_result(text: &str) -> Result<Value, EngineFault> {
    if text.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(text).map_err(|_| EngineFault::Unavailable)
}

fn apply_geometry(view: &wry::WebView, g: &Geometry) -> Result<(), String> {
    if !geometry_valid(g) {
        return Err("Invalid browser geometry".into());
    }
    let desired = g.visible && g.width > 0. && g.height > 0.;
    if !desired {
        view.set_visible(false).map_err(|e| e.to_string())?;
    }
    view.set_bounds(wry::Rect {
        position: wry::dpi::PhysicalPosition::new((g.x * g.scale).round() as i32, (g.y * g.scale).round() as i32).into(),
        size: wry::dpi::PhysicalSize::new((g.width.max(1.) * g.scale).round() as u32, (g.height.max(1.) * g.scale).round() as u32).into(),
    })
    .map_err(|e| e.to_string())?;
    if desired {
        view.set_visible(true).map_err(|e| e.to_string())?;
    }
    Ok(())
}



pub(crate) struct MarshalHost {
    app: tauri::AppHandle,
    instance: String,
    document: SharedDocument,
    rx: std::sync::mpsc::Receiver<HostEvent>,
    tx: std::sync::mpsc::Sender<HostEvent>,
}

impl MarshalHost {
    fn new(app: tauri::AppHandle, instance: String, document: SharedDocument) -> Self {
        let (tx, rx) = std::sync::mpsc::channel();
        Self { app, instance, document, rx, tx }
    }
    fn sender(&self) -> HostSender {
        self.tx.clone()
    }
    fn on_surface(&self, work: impl FnOnce(&WrySurface) + Send + 'static) -> Result<(), EngineFault> {
        let instance = self.instance.clone();
        self.app
            .run_on_main_thread(move || {
                if let Some(surface) = REGISTRY.with(|all| all.borrow().get(&instance).cloned()) {
                    work(&surface);
                }
            })
            .map_err(|_| EngineFault::Unavailable)
    }
}

impl ScriptHost for MarshalHost {
    fn dispatch(&mut self, script: &str) -> Result<(), EngineFault> {
        while self.rx.try_recv().is_ok() {}
        let script = script.to_string();
        self.on_surface(move |surface| surface.evaluate(&script, Box::new(|_| {})))
    }
    fn recv(&mut self, deadline: Instant) -> HostEvent {
        match self.rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(event) => event,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => HostEvent::TimedOut,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => HostEvent::Interrupted,
        }
    }
    fn document(&self) -> DocumentFact {
        self.document.lock().map(|d| d.clone()).unwrap_or(DocumentFact { epoch: 0, url: String::new() })
    }
    fn capture(&mut self, limits: CaptureLimits) -> Result<CapturedPng, EngineFault> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.on_surface(move |surface| surface.capture_viewport(limits, Box::new(move |result| drop(tx.send(result)))))?;
        let png = rx.recv_timeout(CAPTURE_WAIT).map_err(|_| EngineFault::Timeout)??;
        if png.bytes.len() > limits.max_bytes || png.width > limits.max_width || png.height > limits.max_height {
            return Err(EngineFault::Unavailable);
        }
        Ok(png)
    }
    fn interrupt(&mut self) {
        let _ = self.tx.send(HostEvent::Interrupted);
    }
    fn close(&mut self) -> CleanupFact {
        let instance = self.instance.clone();
        let queued = self.app.run_on_main_thread(move || close_instance(&instance)).is_ok();
        CleanupFact { native_closed: queued, profile_released: queued }
    }
}

type SharedEngine = Arc<Mutex<InPageEngine<MarshalHost>>>;
static ENGINES: Mutex<BTreeMap<String, SharedEngine>> = Mutex::new(BTreeMap::new());



pub(crate) fn with_engine<R>(instance: &str, work: impl FnOnce(&mut InPageEngine<MarshalHost>) -> R) -> Option<R> {
    let engine = ENGINES.lock().ok()?.get(instance).cloned()?;
    let mut engine = engine.lock().ok()?;
    let origin = origin_of(&engine.host_mut().document().url);
    engine.allow_origins(if origin.is_empty() { Vec::new() } else { vec![origin] });
    Some(work(&mut engine))
}


thread_local! {
    static REGISTRY: RefCell<BTreeMap<String, Rc<WrySurface>>> = const { RefCell::new(BTreeMap::new()) };
    static CLOSED: RefCell<BTreeSet<String>> = const { RefCell::new(BTreeSet::new()) };
    static ADAPTER: RefCell<Option<(String, Channel<Value>)>> = const { RefCell::new(None) };
    static RETIRED: RefCell<BTreeSet<String>> = const { RefCell::new(BTreeSet::new()) };
}

pub(crate) fn connect(id: String, channel: Channel<Value>) -> Result<(), String> {
    if id.len() != 36 || RETIRED.with(|all| all.borrow().contains(&id)) {
        return Err("Invalid or retired browser adapter session".into());
    }
    if let Some((old, _)) = ADAPTER.with(|state| state.borrow_mut().take()) {
        RETIRED.with(|all| all.borrow_mut().insert(old));
    }
    close_all();
    ADAPTER.with(|state| *state.borrow_mut() = Some((id, channel)));
    Ok(())
}

pub(crate) fn session_channel(id: &str) -> Result<Channel<Value>, String> {
    ADAPTER.with(|state| match &*state.borrow() {
        Some((active, channel)) if active == id => Ok(channel.clone()),
        _ => Err("Stale browser adapter session".into()),
    })
}

fn close_instance(instance: &str) -> bool {
    let removed = REGISTRY.with(|all| all.borrow_mut().remove(instance));
    if let Ok(mut engines) = ENGINES.lock() {
        engines.remove(instance);
    }
    let Some(surface) = removed else { return false };
    CLOSED.with(|closed| closed.borrow_mut().insert(instance.to_string()));
    match Rc::try_unwrap(surface) {
        Ok(mut surface) => {
            surface.close();
        }
        Err(shared) => drop(shared.view.borrow_mut().take()),
    }
    true
}

fn close_all() {
    let all: Vec<String> = REGISTRY.with(|all| all.borrow().keys().cloned().collect());
    for instance in all {
        close_instance(&instance);
    }
}

fn fact_sink(channel: Channel<Value>, command: &Command) -> FactSink {
    let seq = Cell::new(0u64);
    let (scope, pane, instance) = (command.scope_key.clone(), command.pane_id.clone(), command.instance_id.clone());
    Rc::new(move |mut body: Value| {
        seq.set(seq.get() + 1);
        body["scopeKey"] = scope.clone().into();
        body["paneId"] = pane.clone().into();
        body["instanceId"] = instance.clone().into();
        body["seq"] = seq.get().into();
        let _ = channel.send(body);
    })
}


pub(crate) fn command(window: &tauri::Window, command: Command, channel: Channel<Value>) -> Result<(), String> {
    if let Action::Create { url, api_origin, geometry, automation_action_id, .. } = &command.action {
        if automation_action_id.is_some() || command.scope_key.starts_with("automation-") {
            return Err(code::NATIVE_UNAVAILABLE.into());
        }
        let api = tauri::Url::parse(api_origin).map_err(|e| e.to_string())?;
        if !super::loopback(&api) || !matches!(api.scheme(), "http" | "https") || !page_allowed(url, &api) {
            return Err("Protected or invalid browser address".into());
        }
        let duplicate = CLOSED.with(|closed| closed.borrow().contains(&command.instance_id))
            || REGISTRY.with(|all| {
                all.borrow().iter().any(|(id, s)| {
                    *id == command.instance_id || (s.command.scope_key == command.scope_key && s.command.pane_id == command.pane_id)
                })
            });
        if duplicate {
            return Err("Browser instance already exists or was disposed".into());
        }
        let plan = SurfacePlan::for_target(SurfaceTarget::current(native::os_major()), Some(EngineKind::InPage), ProfileMode::Site, None)
            .map_err(|refusal| refusal.code().to_string())?;
        let spec = SurfaceSpec { command: &command, plan: &plan, url, geometry };
        let surface = WrySurface::create(window, spec, fact_sink(channel, &command))?;
        REGISTRY.with(|all| all.borrow_mut().insert(command.instance_id.clone(), Rc::new(surface)));
        return Ok(());
    }
    let surface = REGISTRY.with(|all| all.borrow().get(&command.instance_id).cloned());
    if let Some(surface) = &surface {
        if surface.command.scope_key != command.scope_key || surface.command.pane_id != command.pane_id {
            return Err("Browser identity mismatch".into());
        }
    }
    if matches!(command.action, Action::Close) {
        drop(surface);
        if close_instance(&command.instance_id) {
            if let Ok(channel) = ADAPTER.with(|state| state.borrow().as_ref().map(|(_, c)| c.clone()).ok_or(())) {
                let sink = fact_sink(channel, &command);
                sink(json!({"kind":"closed"}));
            }
        } else {
            CLOSED.with(|closed| closed.borrow_mut().insert(command.instance_id.clone()));
        }
        return Ok(());
    }
    let surface = surface.ok_or("Stale or creating browser instance")?;
    match command.action {
        Action::FocusShell => window
            .app_handle()
            .get_webview_window("main")
            .ok_or("Trusted shell unavailable")?
            .as_ref()
            .set_focus()
            .map_err(|e| e.to_string()),
        Action::Keys { .. } => Ok(()),
        Action::Geometry { geometry } => surface.set_geometry(&geometry),
        Action::Navigate { url } => {
            let Action::Create { api_origin, .. } = &surface.command.action else { unreachable!() };
            let api = tauri::Url::parse(api_origin).map_err(|e| e.to_string())?;
            if !page_allowed(&url, &api) {
                return Err("Protected or invalid browser address".into());
            }
            surface.navigate(&url)
        }
        Action::Focus => surface.view()?.focus().map_err(|e| e.to_string()),
        Action::Back => surface.history("history.back()"),
        Action::Forward => surface.history("history.forward()"),
        Action::Reload => surface.view()?.reload().map_err(|e| e.to_string()),
        Action::Stop => surface.history("window.stop()"),
        Action::ResolveDownload { .. } | Action::ResolvePermission { .. } | Action::CancelRequest { .. } | Action::CancelDownload { .. } => {
            Err("This surface has no pending requests".into())
        }
        Action::Create { .. } | Action::Close => unreachable!(),
    }
}



pub(crate) fn control(operation: Value) -> Result<Value, String> {
    match operation.get("kind").and_then(Value::as_str) {
        Some("takeover" | "revoke_grant" | "cancel" | "reset") => Ok(Value::Null),
        _ => Err("Native browser control is unavailable on this platform".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eval_result_maps_the_macos_empty_string_to_null() {
        let cases = [("", Some(Value::Null)), ("null", Some(Value::Null)), ("{\"a\":1}", Some(json!({"a":1}))), ("not json", None)];
        for (text, want) in cases {
            assert_eq!(parse_eval_result(text).ok(), want, "{text:?}");
        }
    }

    #[test]
    fn dialog_script_posts_with_the_reserved_prefix() {
        assert!(dialog_script().contains("agent-harness.dialog\\t"));
    }
}
