//! Computer use, native side: the engine seam, the real Windows read engine and the three fixed commands.
//! Slice c4 adds click, type and key behind the grant mode. Slice c6 adds the screenshot of the attached window: the receipt carries the manifest,
//! the shell holds the PNG until the app takes it (`capture`) and releases it (`release_capture`).
//! Every refusal is a receipt, never a Rust error. The decisions are pure and run over any `ComputerEngine`; the OS calls are thin.
pub(crate) mod capture;
#[cfg(windows)]
mod capture_win;
pub(crate) mod engine;
#[cfg(test)]
pub(crate) mod fake;
pub(crate) mod input;
pub(crate) mod takeover;
pub(crate) mod uia;
#[cfg(windows)]
mod uia_win;
pub(crate) mod windows;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use capture::{encode_capture, zeroise, MAX_CAPTURE_BYTES, MAX_CAPTURE_DIM, MAX_CAPTURE_PIXELS};
use engine::*;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{ipc::Channel, WebviewWindow};

/// The engine of a target without native code: every call is unavailable.
pub(crate) struct NoneEngine;

impl ComputerEngine for NoneEngine {
    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities::NONE
    }
    fn list_windows(&self) -> EngineResult<Vec<WindowInfo>> {
        Err(EngineError::NativeUnavailable)
    }
    fn attach(&mut self, _: &WindowIdentity) -> EngineResult<WindowInfo> {
        Err(EngineError::NativeUnavailable)
    }
    fn snapshot(&mut self) -> EngineResult<Snapshot> {
        Err(EngineError::NativeUnavailable)
    }
    fn close(&mut self) -> EngineResult<()> {
        Err(EngineError::NativeUnavailable)
    }
}

#[derive(Deserialize)]
struct WindowWire {
    window_id: String,
    process_id: u32,
    process_creation_time: u64,
}

impl WindowWire {
    fn identity(&self) -> WindowIdentity {
        WindowIdentity { window_id: self.window_id.clone(), process_id: self.process_id, process_creation_time: self.process_creation_time }
    }
}

/// The grant mode of the wire (`ComputerGrantMode`).
#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum GrantMode {
    Observe,
    Drive,
}

#[derive(Deserialize)]
struct AuthorityWire {
    mode: GrantMode,
    window: WindowWire,
}

/// The actions of the wire (`ComputerActionKind`). Fields an action does not read are ignored.
/// There is no `Debug` on purpose: a `type` action carries text that must not reach a log.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ActionWire {
    Apps,
    Attach { window_id: String },
    Snapshot { expected_target_epoch: u64, max_nodes: usize, max_text_chars: usize },
    Click { expected_target_epoch: u64, element_ref: String },
    Type { expected_target_epoch: u64, element_ref: String, text: String },
    Key { expected_target_epoch: u64, key: String },
    Screenshot { expected_target_epoch: u64 },
    Close,
}

#[derive(Deserialize)]
struct RequestWire {
    identity: Value,
    action_id: String,
    deadline_at: u64,
    authority: AuthorityWire,
    action: ActionWire,
}

fn receipt(request: &RequestWire, kind: &str, body: Value) -> Value {
    let mut out = json!({ "identity": request.identity, "action_id": request.action_id, "kind": kind });
    if let (Some(target), Value::Object(extra)) = (out.as_object_mut(), body) {
        target.extend(extra);
    }
    out
}

/// The artifact id of the capture of one action (the wire pattern is `[A-Za-z0-9][A-Za-z0-9_-]*`; action ids are such words).
fn capture_artifact_id(action_id: &str) -> String {
    format!("cc_{action_id}")
}

fn refused(request: &RequestWire, code: &str) -> Value {
    receipt(request, "refused", json!({ "code": code }))
}

/// The wire flags of an engine (`ComputerCapabilityFlags`). Takeover detection is reported by the engines that listen for the person's input (`takeover.rs`).
pub(crate) fn capability_flags(caps: EngineCapabilities) -> Value {
    json!({
        "snapshot": caps.can_observe,
        "click": caps.can_drive,
        "type": caps.can_drive,
        "key": caps.can_drive,
        "screenshot": caps.can_screenshot,
        "elevated_detection": caps.reports_elevated,
        "takeover_detection": caps.reports_takeover,
    })
}

/// Cut a snapshot to the limits of one request (the engine cuts to its own larger limits first).
fn limit_snapshot(snapshot: Snapshot, max_nodes: usize, max_text_chars: usize) -> Snapshot {
    let was_truncated = snapshot.truncated;
    let raw = snapshot
        .nodes
        .into_iter()
        .map(|n| RawNode { element_ref: n.element_ref, role: n.role, name: n.name, value: n.value, is_password: false })
        .collect();
    let mut limited = build_snapshot(raw, max_nodes, max_text_chars);
    limited.truncated |= was_truncated;
    limited
}

fn snapshot_nodes(snapshot: &Snapshot) -> Value {
    Value::Array(
        snapshot
            .nodes
            .iter()
            .map(|n| {
                let mut node = json!({ "element_ref": n.element_ref, "role": n.role, "name": n.name });
                if let (Some(v), Some(map)) = (&n.value, node.as_object_mut()) {
                    map.insert("value".into(), json!(v));
                }
                node
            })
            .collect(),
    )
}

/// The decisions of one controller over one engine: attach state, target epoch, receipts. No OS call lives here.
pub(crate) struct Controller {
    engine: Box<dyn ComputerEngine>,
    attached: Option<WindowIdentity>,
    target_epoch: u64,
    snapshots: u64,
    cancelled: Arc<Mutex<HashSet<String>>>,
    /// Action ids whose input went out with an unknown outcome, and the code of it. The same id is answered from here and never run again.
    uncertain: Vec<(String, &'static str)>,
    /// The PNG of the latest screenshot, until the app takes it and releases it. At most one is held.
    held: Option<HeldCapture>,
}

/// The bytes of one screenshot that the app has not released yet.
struct HeldCapture {
    action_id: String,
    png: Vec<u8>,
}

/// How many uncertain action ids the controller remembers.
const MAX_UNCERTAIN: usize = 64;

impl Controller {
    pub(crate) fn new(engine: Box<dyn ComputerEngine>) -> Self {
        Self::with_cancel(engine, Arc::default())
    }

    /// `cancelled` is shared with the caller: an action id put there is refused before it reaches the engine.
    pub(crate) fn with_cancel(engine: Box<dyn ComputerEngine>, cancelled: Arc<Mutex<HashSet<String>>>) -> Self {
        Controller { engine, attached: None, target_epoch: 0, snapshots: 0, cancelled, uncertain: Vec::new(), held: None }
    }

    /// Drop the held capture and overwrite its bytes.
    fn drop_capture(&mut self) {
        if let Some(held) = self.held.take() {
            zeroise(held.png);
        }
    }

    /// The held PNG of this action as base64. Reading does not release it: a failed upload can read it again.
    pub(crate) fn capture_base64(&self, action_id: &str) -> Option<String> {
        self.held.as_ref().filter(|h| h.action_id == action_id).map(|h| STANDARD.encode(&h.png))
    }

    /// The app is done with the capture of this action (uploaded, failed or cancelled). Another action's capture stays.
    pub(crate) fn release_capture(&mut self, action_id: &str) {
        if self.held.as_ref().is_some_and(|h| h.action_id == action_id) {
            self.drop_capture();
        }
    }

    /// The screenshot of the attached window: stale target and unsupported engine first, then the engine, then the limits.
    fn screenshot(&mut self, req: &RequestWire, expected_epoch: u64) -> Value {
        if !self.engine.capabilities().can_screenshot {
            return refused(req, refusal::UNSUPPORTED_TARGET);
        }
        if !self.attached_matches(req) || expected_epoch != self.target_epoch {
            return refused(req, refusal::STALE_TARGET);
        }
        let encoded = self.engine.screenshot().and_then(|frame| encode_capture(&frame, MAX_CAPTURE_DIM, MAX_CAPTURE_PIXELS, MAX_CAPTURE_BYTES));
        match encoded {
            Ok(capture) => {
                self.drop_capture();
                let manifest = json!({ "artifact_id": capture_artifact_id(&req.action_id), "sha256": capture.sha256, "bytes": capture.png.len(), "width": capture.width, "height": capture.height, "media_type": "image/png" });
                self.held = Some(HeldCapture { action_id: req.action_id.clone(), png: capture.png });
                receipt(req, "screenshot", json!({ "target_epoch": self.target_epoch, "capture": manifest }))
            }
            Err(e) => refused(req, e.code()),
        }
    }

    /// The receipt of a drive action: refusals first (mode, drive support, stale target), then the engine call.
    /// A fault after dispatch is remembered and answered as `uncertain`; the action is never run twice.
    fn drive(&mut self, req: &RequestWire, expected_epoch: u64, call: impl FnOnce(&mut dyn ComputerEngine) -> EngineResult<()>) -> Value {
        if req.authority.mode != GrantMode::Drive {
            return refused(req, refusal::MODE_OBSERVE_ONLY);
        }
        if !self.engine.capabilities().can_drive {
            return refused(req, refusal::NATIVE_UNAVAILABLE);
        }
        if !self.attached_matches(req) || expected_epoch != self.target_epoch {
            return refused(req, refusal::STALE_TARGET);
        }
        if let Some((_, code)) = self.uncertain.iter().find(|(id, _)| *id == req.action_id) {
            return receipt(req, "uncertain", json!({ "code": code }));
        }
        match call(self.engine.as_mut()) {
            Ok(()) => receipt(req, "acted", json!({ "target_epoch": self.target_epoch })),
            Err(EngineError::Uncertain(code)) => {
                if self.uncertain.len() >= MAX_UNCERTAIN {
                    self.uncertain.remove(0);
                }
                self.uncertain.push((req.action_id.clone(), code));
                receipt(req, "uncertain", json!({ "code": code }))
            }
            Err(e) => refused(req, e.code()),
        }
    }

    /// The person gave the window back: listen for takeover again.
    pub(crate) fn resume(&mut self) {
        self.engine.resume_takeover();
    }

    pub(crate) fn capability_flags(&self) -> Value {
        capability_flags(self.engine.capabilities())
    }

    /// Release held input and drop the attached window. Not an error when nothing is attached or the engine is unavailable.
    pub(crate) fn reset(&mut self) {
        self.drop_capture();
        let _ = self.engine.release_input();
        self.attached = None;
        let _ = self.engine.close();
    }

    fn attached_matches(&self, request: &RequestWire) -> bool {
        self.attached.as_ref().is_some_and(|a| same_window(a, &request.authority.window.identity()))
    }

    /// Run one request. `Err` only for a request that is not a request; every other outcome is a receipt.
    pub(crate) fn perform(&mut self, request: &Value, now_ms: u64) -> Result<Value, String> {
        let req: RequestWire = serde_json::from_value(request.clone()).map_err(|e| format!("malformed computer request: {e}"))?;
        if !self.engine.capabilities().can_observe {
            return Ok(refused(&req, refusal::NATIVE_UNAVAILABLE));
        }
        if self.cancelled.lock().map(|mut set| set.remove(&req.action_id)).unwrap_or(false) {
            return Ok(refused(&req, refusal::CANCELLED_BEFORE_DISPATCH));
        }
        if now_ms >= req.deadline_at {
            return Ok(refused(&req, refusal::EXPIRED));
        }
        Ok(match &req.action {
            ActionWire::Apps => match self.engine.list_windows() {
                Ok(windows) => {
                    let displays: Vec<Value> = self
                        .engine
                        .list_displays()
                        .unwrap_or_default()
                        .iter()
                        .map(|d| json!({ "display_id": d.display_id, "index": d.index, "x": d.x, "y": d.y, "width": d.width, "height": d.height, "is_primary": d.is_primary }))
                        .collect();
                    let apps: Vec<Value> = windows
                        .iter()
                        .map(|w| {
                            let mut entry = json!({ "window_id": w.identity.window_id, "process_id": w.identity.process_id, "process_creation_time": w.identity.process_creation_time, "title": clamp_chars(&strip_format_chars(&w.title), MAX_NAME_CHARS), "process_name": clamp_chars(&w.process_name, 256) });
                            if let (Some(did), Some(map)) = (w.display_id, entry.as_object_mut()) {
                                map.insert("display_id".into(), json!(did));
                            }
                            entry
                        })
                        .collect();
                    let mut body = json!({ "apps": apps });
                    if !displays.is_empty() {
                        if let Some(map) = body.as_object_mut() {
                            map.insert("displays".into(), Value::Array(displays));
                        }
                    }
                    receipt(&req, "apps", body)
                }
                Err(e) => refused(&req, e.code()),
            },
            ActionWire::Attach { window_id } => {
                let identity = req.authority.window.identity();
                if *window_id != identity.window_id {
                    return Ok(refused(&req, refusal::STALE_TARGET));
                }
                match self.engine.attach(&identity) {
                    Ok(info) => {
                        self.drop_capture();
                        self.attached = Some(identity.clone());
                        self.target_epoch += 1;
                        self.engine.set_takeover_detection(req.authority.mode == GrantMode::Drive);
                        let title = clamp_chars(&strip_format_chars(&info.title), MAX_NAME_CHARS);
                        let window = json!({ "window_id": identity.window_id, "process_id": identity.process_id, "process_creation_time": identity.process_creation_time });
                        receipt(&req, "attached", json!({ "target_epoch": self.target_epoch, "window": window, "title": title }))
                    }
                    Err(e) => refused(&req, e.code()),
                }
            }
            ActionWire::Snapshot { expected_target_epoch, max_nodes, max_text_chars } => {
                if !self.attached_matches(&req) || *expected_target_epoch != self.target_epoch {
                    return Ok(refused(&req, refusal::STALE_TARGET));
                }
                match self.engine.snapshot() {
                    Ok(snapshot) => {
                        let snapshot = limit_snapshot(snapshot, *max_nodes, *max_text_chars);
                        self.snapshots += 1;
                        let snapshot_id = format!("s{}-{}", self.target_epoch, self.snapshots);
                        receipt(&req, "snapshot", json!({ "target_epoch": self.target_epoch, "snapshot_id": snapshot_id, "nodes": snapshot_nodes(&snapshot), "truncated": snapshot.truncated }))
                    }
                    Err(e) => refused(&req, e.code()),
                }
            }
            ActionWire::Click { expected_target_epoch, element_ref } => self.drive(&req, *expected_target_epoch, |e| e.click(element_ref)),
            ActionWire::Type { expected_target_epoch, element_ref, text } => self.drive(&req, *expected_target_epoch, |e| e.type_text(element_ref, text)),
            ActionWire::Key { expected_target_epoch, key } => self.drive(&req, *expected_target_epoch, |e| e.press_key(key)),
            ActionWire::Close => {
                self.drop_capture();
                let _ = self.engine.release_input();
                self.attached = None;
                match self.engine.close() {
                    Ok(()) => receipt(&req, "closed", json!({})),
                    Err(e) => refused(&req, e.code()),
                }
            }
            ActionWire::Screenshot { expected_target_epoch } => self.screenshot(&req, *expected_target_epoch),
        })
    }
}

impl Drop for Controller {
    /// Whatever ends the controller (a closed channel, a panic that unwinds), nothing stays pressed.
    fn drop(&mut self) {
        self.drop_capture();
        let _ = self.engine.release_input();
    }
}

enum Job {
    Perform { request: Value, reply: Sender<Result<Value, String>> },
    Reset { reply: Sender<()> },
    Resume { reply: Sender<()> },
    Capture { action_id: String, reply: Sender<Option<String>> },
    ReleaseCapture { action_id: String, reply: Sender<()> },
}

/// One thread that owns the engine (COM wants one apartment) and runs the jobs in order.
pub(crate) struct Worker {
    jobs: Sender<Job>,
    flags: Value,
    cancelled: Arc<Mutex<HashSet<String>>>,
}

const MAX_CANCELLED: usize = 256;
const JOB_TIMEOUT: Duration = Duration::from_secs(40);

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl Worker {
    /// Start the thread. `make` runs on it, so a COM object it creates stays on that thread.
    pub(crate) fn spawn(make: impl FnOnce() -> Box<dyn ComputerEngine> + Send + 'static) -> Worker {
        let cancelled: Arc<Mutex<HashSet<String>>> = Arc::default();
        let (jobs, inbox) = channel::<Job>();
        let (ready, ready_rx) = channel::<Value>();
        let shared = cancelled.clone();
        std::thread::Builder::new()
            .name("computer-engine".into())
            .spawn(move || {
                let mut controller = Controller::with_cancel(make(), shared);
                let _ = ready.send(controller.capability_flags());
                while let Ok(job) = inbox.recv() {
                    match job {
                        Job::Perform { request, reply } => {
                            let _ = reply.send(controller.perform(&request, now_ms()));
                        }
                        Job::Reset { reply } => {
                            controller.reset();
                            let _ = reply.send(());
                        }
                        Job::Resume { reply } => {
                            controller.resume();
                            let _ = reply.send(());
                        }
                        Job::Capture { action_id, reply } => {
                            let _ = reply.send(controller.capture_base64(&action_id));
                        }
                        Job::ReleaseCapture { action_id, reply } => {
                            controller.release_capture(&action_id);
                            let _ = reply.send(());
                        }
                    }
                }
            })
            .expect("computer engine thread");
        let flags = ready_rx.recv_timeout(Duration::from_secs(10)).unwrap_or_else(|_| capability_flags(EngineCapabilities::NONE));
        Worker { jobs, flags, cancelled }
    }

    pub(crate) fn flags(&self) -> Value {
        self.flags.clone()
    }

    pub(crate) fn perform(&self, request: Value) -> Result<Value, String> {
        let (reply, answer) = channel();
        self.jobs.send(Job::Perform { request, reply }).map_err(|e| e.to_string())?;
        answer.recv_timeout(JOB_TIMEOUT).map_err(|e| e.to_string())?
    }

    pub(crate) fn cancel(&self, action_id: String) {
        if let Ok(mut set) = self.cancelled.lock() {
            if set.len() >= MAX_CANCELLED {
                set.clear();
            }
            set.insert(action_id);
        }
    }

    pub(crate) fn resume(&self) -> Result<(), String> {
        let (reply, answer) = channel();
        self.jobs.send(Job::Resume { reply }).map_err(|e| e.to_string())?;
        answer.recv_timeout(JOB_TIMEOUT).map_err(|e| e.to_string())
    }

    /// The PNG of a screenshot action as base64, or `None` when nothing is held for it.
    pub(crate) fn capture(&self, action_id: String) -> Result<Option<String>, String> {
        let (reply, answer) = channel();
        self.jobs.send(Job::Capture { action_id, reply }).map_err(|e| e.to_string())?;
        answer.recv_timeout(JOB_TIMEOUT).map_err(|e| e.to_string())
    }

    pub(crate) fn release_capture(&self, action_id: String) -> Result<(), String> {
        let (reply, answer) = channel();
        self.jobs.send(Job::ReleaseCapture { action_id, reply }).map_err(|e| e.to_string())?;
        answer.recv_timeout(JOB_TIMEOUT).map_err(|e| e.to_string())
    }

    pub(crate) fn reset(&self) -> Result<(), String> {
        let (reply, answer) = channel();
        self.jobs.send(Job::Reset { reply }).map_err(|e| e.to_string())?;
        answer.recv_timeout(JOB_TIMEOUT).map_err(|e| e.to_string())
    }
}

#[cfg(windows)]
fn make_engine() -> Box<dyn ComputerEngine> {
    match windows::WindowsEngine::new() {
        Ok(engine) => Box::new(engine),
        Err(_) => Box::new(NoneEngine),
    }
}

#[cfg(not(windows))]
fn make_engine() -> Box<dyn ComputerEngine> {
    Box::new(NoneEngine)
}

fn worker() -> &'static Worker {
    static WORKER: OnceLock<Worker> = OnceLock::new();
    WORKER.get_or_init(|| Worker::spawn(make_engine))
}

fn trusted(window: &WebviewWindow) -> Result<(), String> {
    let origin = window.url().map_err(|e| e.to_string())?;
    if window.label() != "main" || !crate::main_origin_allowed(origin.origin().ascii_serialization().as_str()) {
        return Err("Computer commands require the trusted main shell".into());
    }
    Ok(())
}

/// What the main shell sends to `computer_control` (`kind` and its fields).
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Operation {
    Capabilities,
    Perform { request: Value },
    Cancel { action_id: String },
    /// The held PNG of a screenshot action: `{ data_base64 }`, or an error when nothing is held.
    Capture { action_id: String },
    /// The app is done with the PNG: the shell overwrites and drops it.
    ReleaseCapture { action_id: String },
    Reset,
}

/// What the main shell sends to `computer_command`.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum CommandWire {
    ReleaseAll,
    /// The person gave the window back: re-arm the takeover detector.
    Resume,
}

#[tauri::command]
pub async fn computer_connect(window: WebviewWindow, adapter_id: String, facts: Channel<Value>) -> Result<(), String> {
    trusted(&window)?;
    let sink = facts.clone();
    takeover::set_fact_sink(move |fact| {
        let _ = sink.send(fact);
    });
    let flags = tauri::async_runtime::spawn_blocking(|| worker().flags()).await.map_err(|e| e.to_string())?;
    facts.send(json!({ "kind": "connected", "adapter_id": adapter_id, "capabilities": flags })).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn computer_command(window: WebviewWindow, adapter_id: String, command: Value) -> Result<(), String> {
    trusted(&window)?;
    let _ = adapter_id;
    match serde_json::from_value::<CommandWire>(command).map_err(|e| format!("unknown computer command: {e}"))? {
        CommandWire::ReleaseAll => tauri::async_runtime::spawn_blocking(|| worker().reset()).await.map_err(|e| e.to_string())?,
        CommandWire::Resume => tauri::async_runtime::spawn_blocking(|| worker().resume()).await.map_err(|e| e.to_string())?,
    }
}

#[tauri::command]
pub async fn computer_control(window: WebviewWindow, operation: Value) -> Result<Value, String> {
    trusted(&window)?;
    let operation: Operation = serde_json::from_value(operation).map_err(|e| format!("unknown computer operation: {e}"))?;
    tauri::async_runtime::spawn_blocking(move || match operation {
        Operation::Capabilities => Ok(worker().flags()),
        Operation::Perform { request } => worker().perform(request),
        Operation::Cancel { action_id } => {
            worker().cancel(action_id);
            Ok(json!({}))
        }
        Operation::Capture { action_id } => match worker().capture(action_id)? {
            Some(data) => Ok(json!({ "data_base64": data })),
            None => Err("no capture is held for this action".to_string()),
        },
        Operation::ReleaseCapture { action_id } => worker().release_capture(action_id).map(|()| json!({})),
        Operation::Reset => worker().reset().map(|()| json!({})),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::fake::FakeEngine;
    use super::*;

    const NOW: u64 = 1_000;

    fn identity(window: &str, pid: u32) -> WindowIdentity {
        WindowIdentity { window_id: window.into(), process_id: pid, process_creation_time: 10 }
    }
    fn info(window: &str, pid: u32, elevated: bool) -> WindowInfo {
        WindowInfo { identity: identity(window, pid), title: format!("title {window}"), process_name: "app.exe".into(), visible: true, elevated, display_id: None }
    }
    fn node(n: u32, name: &str) -> RawNode {
        RawNode { element_ref: format!("e1-{n}"), role: "button".into(), name: name.into(), value: None, is_password: false }
    }
    fn controller() -> Controller {
        let engine = FakeEngine::new(99, vec![info("w1", 1, false), info("adm", 2, true)], vec![node(1, "OK"), node(2, "Cancel")]);
        Controller::new(Box::new(engine))
    }
    fn request(action: Value, window: &str, pid: u32, deadline: u64) -> Value {
        json!({
            "identity": { "tenant": "t", "session_id": "s", "target_id": "g", "controller_instance_id": "c", "controller_epoch": 1, "lease_epoch": 1, "grant_id": "gr", "expires_at": 5000 },
            "action_id": "a1",
            "deadline_at": deadline,
            "authority": { "mode": "observe", "screenshots": false, "window": { "window_id": window, "process_id": pid, "process_creation_time": 10 } },
            "action": action,
        })
    }
    fn run(c: &mut Controller, action: Value) -> Value {
        c.perform(&request(action, "w1", 1, 2000), NOW).unwrap()
    }
    fn attach(c: &mut Controller) -> Value {
        run(c, json!({ "kind": "attach", "window_id": "w1", "mode": "observe" }))
    }
    fn snapshot_action(epoch: u64) -> Value {
        json!({ "kind": "snapshot", "expected_target_epoch": epoch, "max_nodes": 100, "max_text_chars": 1000 })
    }
    fn code(receipt: &Value) -> (&str, &str) {
        (receipt["kind"].as_str().unwrap(), receipt["code"].as_str().unwrap_or(""))
    }

    #[test]
    fn apps_lists_windows_with_process_names() {
        let receipt = run(&mut controller(), json!({ "kind": "apps" }));
        assert_eq!(receipt["kind"], "apps");
        assert_eq!(receipt["action_id"], "a1");
        assert_eq!(receipt["identity"]["tenant"], "t");
        assert_eq!(receipt["apps"][0]["window_id"], "w1");
        assert_eq!(receipt["apps"][0]["process_creation_time"], 10);
        assert_eq!(receipt["apps"][0]["process_name"], "app.exe");
        assert_eq!(receipt["apps"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn attach_epoch_starts_at_one_and_grows_on_every_attach() {
        let mut c = controller();
        assert_eq!(attach(&mut c)["target_epoch"], 1);
        let again = attach(&mut c);
        assert_eq!(again["kind"], "attached");
        assert_eq!(again["target_epoch"], 2);
        assert_eq!(again["window"]["process_creation_time"], 10);
        assert_eq!(again["title"], "title w1");
    }

    #[test]
    fn attach_refusals_are_receipts() {
        let mut c = controller();
        let elevated = c.perform(&request(json!({ "kind": "attach", "window_id": "adm", "mode": "observe" }), "adm", 2, 2000), NOW).unwrap();
        assert_eq!(code(&elevated), ("refused", "elevated_window"));
        let reused = c.perform(&request(json!({ "kind": "attach", "window_id": "w1", "mode": "observe" }), "w1", 7, 2000), NOW).unwrap();
        assert_eq!(code(&reused), ("refused", "stale_target"));
        let other = c.perform(&request(json!({ "kind": "attach", "window_id": "w2", "mode": "observe" }), "w1", 1, 2000), NOW).unwrap();
        assert_eq!(code(&other), ("refused", "stale_target"));
    }

    #[test]
    fn snapshot_returns_nodes_and_an_id() {
        let mut c = controller();
        attach(&mut c);
        let receipt = run(&mut c, snapshot_action(1));
        assert_eq!(receipt["kind"], "snapshot");
        assert_eq!(receipt["snapshot_id"], "s1-1");
        assert_eq!(receipt["target_epoch"], 1);
        assert_eq!(receipt["truncated"], false);
        assert_eq!(receipt["nodes"][1]["name"], "Cancel");
        assert_eq!(run(&mut c, snapshot_action(1))["snapshot_id"], "s1-2");
    }

    #[test]
    fn snapshot_obeys_the_request_limits() {
        let mut c = controller();
        attach(&mut c);
        let receipt = run(&mut c, json!({ "kind": "snapshot", "expected_target_epoch": 1, "max_nodes": 1, "max_text_chars": 1000 }));
        assert_eq!(receipt["nodes"].as_array().unwrap().len(), 1);
        assert_eq!(receipt["truncated"], true);
    }

    #[test]
    fn snapshot_with_the_wrong_epoch_or_window_or_nothing_attached_is_stale() {
        let mut c = controller();
        assert_eq!(code(&run(&mut c, snapshot_action(1))), ("refused", "stale_target"));
        attach(&mut c);
        assert_eq!(code(&run(&mut c, snapshot_action(2))), ("refused", "stale_target"));
        let other = c.perform(&request(snapshot_action(1), "w2", 1, 2000), NOW).unwrap();
        assert_eq!(code(&other), ("refused", "stale_target"));
    }

    #[test]
    fn close_detaches_and_is_repeatable() {
        let mut c = controller();
        attach(&mut c);
        assert_eq!(run(&mut c, json!({ "kind": "close", "expected_target_epoch": 1 }))["kind"], "closed");
        assert_eq!(code(&run(&mut c, snapshot_action(1))), ("refused", "stale_target"));
        assert_eq!(run(&mut c, json!({ "kind": "close", "expected_target_epoch": 1 }))["kind"], "closed");
    }

    fn shot(epoch: u64) -> Value {
        json!({ "kind": "screenshot", "expected_target_epoch": epoch })
    }

    #[test]
    fn screenshot_answers_a_manifest_that_matches_the_held_bytes() {
        let mut c = controller();
        attach(&mut c);
        let receipt = run(&mut c, shot(1));
        assert_eq!(receipt["kind"], "screenshot");
        assert_eq!(receipt["target_epoch"], 1);
        let capture = &receipt["capture"];
        assert_eq!(capture["artifact_id"], "cc_a1");
        assert_eq!(capture["media_type"], "image/png");
        assert_eq!((capture["width"].as_u64(), capture["height"].as_u64()), (Some(8), Some(6)));
        let png = STANDARD.decode(c.capture_base64("a1").unwrap()).unwrap();
        assert_eq!(capture["bytes"].as_u64(), Some(png.len() as u64));
        assert_eq!(capture["sha256"], capture::sha256_hex(&png));
        assert_eq!(&png[1..4], b"PNG");
    }

    #[test]
    fn screenshot_refusals() {
        let mut c = controller();
        assert_eq!(code(&run(&mut c, shot(0))), ("refused", "stale_target"));
        attach(&mut c);
        assert_eq!(code(&run(&mut c, shot(9))), ("refused", "stale_target"));
        let other = c.perform(&request(shot(1), "w2", 2, 2000), NOW).unwrap();
        assert_eq!(code(&other), ("refused", "stale_target"));
        assert!(c.capture_base64("a1").is_none());
    }

    #[test]
    fn an_engine_without_screenshot_support_refuses_as_unsupported_target() {
        struct NoShots(FakeEngine);
        impl ComputerEngine for NoShots {
            fn capabilities(&self) -> EngineCapabilities {
                EngineCapabilities { can_screenshot: false, ..self.0.capabilities() }
            }
            fn list_windows(&self) -> EngineResult<Vec<WindowInfo>> {
                self.0.list_windows()
            }
            fn attach(&mut self, i: &WindowIdentity) -> EngineResult<WindowInfo> {
                self.0.attach(i)
            }
            fn snapshot(&mut self) -> EngineResult<Snapshot> {
                self.0.snapshot()
            }
            fn close(&mut self) -> EngineResult<()> {
                self.0.close()
            }
        }
        let mut c = Controller::new(Box::new(NoShots(FakeEngine::new(99, vec![info("w1", 1, false)], vec![]))));
        attach(&mut c);
        assert_eq!(code(&run(&mut c, shot(1))), ("refused", "unsupported_target"));
    }

    #[test]
    fn an_engine_fault_is_a_refusal_and_holds_nothing() {
        let mut engine = FakeEngine::new(99, vec![info("w1", 1, false)], vec![]);
        engine.inject(fake::Failure::Unavailable);
        let mut c = Controller::new(Box::new(engine));
        // the first failing call is the attach: it is refused, so nothing is attached and a screenshot is stale
        assert_eq!(code(&attach(&mut c)), ("refused", "native_unavailable"));
        assert_eq!(code(&run(&mut c, shot(0))), ("refused", "stale_target"));
        assert!(c.held.is_none());
    }

    #[test]
    fn release_drops_only_the_named_capture() {
        let mut c = controller();
        attach(&mut c);
        run(&mut c, shot(1));
        c.release_capture("other");
        assert!(c.capture_base64("a1").is_some());
        assert!(c.capture_base64("other").is_none());
        c.release_capture("a1");
        assert!(c.capture_base64("a1").is_none());
    }

    #[test]
    fn at_most_one_capture_is_held() {
        let mut c = controller();
        attach(&mut c);
        run(&mut c, shot(1));
        let mut second = request(shot(1), "w1", 1, 2000);
        second["action_id"] = json!("a2");
        c.perform(&second, NOW).unwrap();
        assert!(c.capture_base64("a1").is_none());
        assert!(c.capture_base64("a2").is_some());
    }

    #[test]
    fn reset_close_and_a_new_attach_drop_the_capture() {
        let table: [fn(&mut Controller); 3] = [|c| c.reset(), |c| { run(c, json!({ "kind": "close", "expected_target_epoch": 1 })); }, |c| { attach(c); }];
        for end in table {
            let mut c = controller();
            attach(&mut c);
            run(&mut c, shot(1));
            assert!(c.capture_base64("a1").is_some());
            end(&mut c);
            assert!(c.capture_base64("a1").is_none());
        }
    }

    #[test]
    fn the_worker_serves_and_releases_a_capture() {
        let worker = Worker::spawn(|| Box::new(FakeEngine::new(99, vec![info("w1", 1, false)], vec![])));
        let far = now_ms() + 60_000;
        worker.perform(request(json!({ "kind": "attach", "window_id": "w1", "mode": "observe" }), "w1", 1, far)).unwrap();
        assert_eq!(worker.perform(request(shot(1), "w1", 1, far)).unwrap()["kind"], "screenshot");
        assert!(worker.capture("a1".into()).unwrap().is_some());
        worker.release_capture("a1".into()).unwrap();
        assert!(worker.capture("a1".into()).unwrap().is_none());
    }

    fn drive_controller() -> (Controller, Arc<Mutex<Vec<String>>>) {
        let mut tree = vec![node(1, "OK"), node(2, "Cancel")];
        tree.push(RawNode { element_ref: "e1-pw".into(), role: "edit".into(), name: "Secret".into(), value: None, is_password: true });
        let engine = FakeEngine::new(99, vec![info("w1", 1, false)], tree);
        let log = engine.log();
        (Controller::new(Box::new(engine)), log)
    }
    fn drive_as(c: &mut Controller, action: Value, mode: &str, action_id: &str) -> Value {
        let mut req = request(action, "w1", 1, 2000);
        req["authority"]["mode"] = json!(mode);
        req["action_id"] = json!(action_id);
        c.perform(&req, NOW).unwrap()
    }
    fn drive(c: &mut Controller, action: Value) -> Value {
        drive_as(c, action, "drive", "a1")
    }
    fn click(epoch: u64, element: &str) -> Value {
        json!({ "kind": "click", "expected_target_epoch": epoch, "snapshot_id": "s", "element_ref": element })
    }
    fn type_in(epoch: u64, element: &str, text: &str) -> Value {
        json!({ "kind": "type", "expected_target_epoch": epoch, "snapshot_id": "s", "element_ref": element, "text": text })
    }
    fn key(epoch: u64, key: &str) -> Value {
        json!({ "kind": "key", "expected_target_epoch": epoch, "key": key })
    }

    #[test]
    fn a_drive_action_on_the_attached_window_is_acted_with_the_target_epoch() {
        for action in [click(1, "e1-1"), type_in(1, "e1-1", "hello"), key(1, "Ctrl+A")] {
            let (mut c, _) = drive_controller();
            attach(&mut c);
            let receipt = drive(&mut c, action);
            assert_eq!(receipt["kind"], "acted");
            assert_eq!(receipt["target_epoch"], 1);
            assert_eq!(receipt["action_id"], "a1");
        }
    }

    #[test]
    fn drive_refusals_are_receipts_with_a_code() {
        let table = [
            ("observe grant", "observe", click(1, "e1-1"), "mode_observe_only"),
            ("observe grant, type", "observe", type_in(1, "e1-1", "x"), "mode_observe_only"),
            ("observe grant, key", "observe", key(1, "Enter"), "mode_observe_only"),
            ("password field", "drive", type_in(1, "e1-pw", "x"), "password_field"),
            ("stale epoch", "drive", click(2, "e1-1"), "stale_target"),
            ("unknown element", "drive", click(1, "e9-9"), "stale_element"),
            ("bad key", "drive", key(1, "Ctrl+Nope"), "not_actionable"),
            ("empty text", "drive", type_in(1, "e1-1", ""), "not_actionable"),
        ];
        for (name, mode, action, want) in table {
            let (mut c, _) = drive_controller();
            attach(&mut c);
            assert_eq!(code(&drive_as(&mut c, action, mode, "a1")), ("refused", want), "{name}");
        }
    }

    #[test]
    fn drive_without_an_attach_or_on_another_window_is_stale() {
        let (mut c, _) = drive_controller();
        assert_eq!(code(&drive(&mut c, key(1, "Enter"))), ("refused", "stale_target"));
        attach(&mut c);
        let mut other = request(key(1, "Enter"), "w2", 1, 2000);
        other["authority"]["mode"] = json!("drive");
        assert_eq!(code(&c.perform(&other, NOW).unwrap()), ("refused", "stale_target"));
    }

    #[test]
    fn a_refused_drive_action_does_no_input() {
        let (mut c, log) = drive_controller();
        attach(&mut c);
        drive_as(&mut c, click(1, "e1-1"), "observe", "a1");
        drive(&mut c, type_in(1, "e1-pw", "x"));
        drive(&mut c, click(2, "e1-1"));
        assert!(log.lock().unwrap().is_empty());
    }

    #[test]
    fn an_uncertain_action_is_answered_again_and_never_replayed() {
        let mut engine = FakeEngine::new(99, vec![info("w1", 1, false)], vec![node(1, "OK")]);
        engine.inject_drive(fake::DriveFault::DispatchFails);
        let log = engine.log();
        let mut c = Controller::new(Box::new(engine));
        attach(&mut c);
        let first = drive(&mut c, click(1, "e1-1"));
        assert_eq!(code(&first), ("uncertain", "mutation_outcome_unknown"));
        let steps = log.lock().unwrap().len();
        assert!(steps > 0);
        let second = drive(&mut c, click(1, "e1-1"));
        assert_eq!(code(&second), ("uncertain", "mutation_outcome_unknown"));
        assert_eq!(log.lock().unwrap().len(), steps);
        // Another action id is a new action and runs.
        assert_eq!(drive_as(&mut c, click(1, "e1-1"), "drive", "a2")["kind"], "acted");
    }

    #[test]
    fn a_secure_desktop_refuses_input() {
        let mut engine = FakeEngine::new(99, vec![info("w1", 1, false)], vec![node(1, "OK")]);
        engine.inject_drive(fake::DriveFault::SecureInput);
        let mut c = Controller::new(Box::new(engine));
        attach(&mut c);
        assert_eq!(code(&drive(&mut c, key(1, "Enter"))), ("refused", "secure_input"));
    }

    #[test]
    fn held_input_is_released_on_reset_close_and_drop() {
        let (mut c, log) = drive_controller();
        attach(&mut c);
        c.reset();
        assert!(log.lock().unwrap().iter().any(|s| s == "release_input"));
        let (mut c, log) = drive_controller();
        attach(&mut c);
        run(&mut c, json!({ "kind": "close", "expected_target_epoch": 1 }));
        assert!(log.lock().unwrap().iter().any(|s| s == "release_input"));
        let (c, log) = drive_controller();
        drop(c);
        assert!(log.lock().unwrap().iter().any(|s| s == "release_input"));
    }

    #[test]
    fn an_engine_without_drive_support_refuses_drive_as_unavailable() {
        struct ObserveOnly(FakeEngine);
        impl ComputerEngine for ObserveOnly {
            fn capabilities(&self) -> EngineCapabilities {
                EngineCapabilities { can_drive: false, ..self.0.capabilities() }
            }
            fn list_windows(&self) -> EngineResult<Vec<WindowInfo>> {
                self.0.list_windows()
            }
            fn attach(&mut self, identity: &WindowIdentity) -> EngineResult<WindowInfo> {
                self.0.attach(identity)
            }
            fn snapshot(&mut self) -> EngineResult<Snapshot> {
                self.0.snapshot()
            }
            fn close(&mut self) -> EngineResult<()> {
                self.0.close()
            }
        }
        let mut c = Controller::new(Box::new(ObserveOnly(FakeEngine::new(99, vec![info("w1", 1, false)], vec![node(1, "OK")]))));
        attach(&mut c);
        assert_eq!(code(&drive(&mut c, click(1, "e1-1"))), ("refused", "native_unavailable"));
    }

    #[test]
    fn a_passed_deadline_is_expired() {
        let mut c = controller();
        let late = c.perform(&request(json!({ "kind": "apps" }), "w1", 1, NOW), NOW).unwrap();
        assert_eq!(code(&late), ("refused", "expired"));
    }

    #[test]
    fn a_cancelled_action_is_refused_once() {
        let cancelled: Arc<Mutex<HashSet<String>>> = Arc::default();
        let mut c = Controller::with_cancel(Box::new(FakeEngine::new(99, vec![info("w1", 1, false)], vec![])), cancelled.clone());
        cancelled.lock().unwrap().insert("a1".into());
        assert_eq!(code(&run(&mut c, json!({ "kind": "apps" }))), ("refused", "cancelled_before_dispatch"));
        assert_eq!(run(&mut c, json!({ "kind": "apps" }))["kind"], "apps");
    }

    #[test]
    fn an_engine_without_native_code_refuses_everything_as_unavailable() {
        let mut c = Controller::new(Box::new(NoneEngine));
        for action in [json!({ "kind": "apps" }), json!({ "kind": "close", "expected_target_epoch": 1 }), json!({ "kind": "screenshot", "expected_target_epoch": 1 })] {
            assert_eq!(code(&run(&mut c, action)), ("refused", "native_unavailable"));
        }
    }

    #[test]
    fn a_malformed_request_is_an_error_not_a_receipt() {
        let mut c = controller();
        assert!(c.perform(&json!({ "action_id": "a1" }), NOW).is_err());
        assert!(c.perform(&request(json!({ "kind": "teleport" }), "w1", 1, 2000), NOW).is_err());
    }

    #[test]
    fn reset_drops_the_attached_window() {
        let mut c = controller();
        attach(&mut c);
        c.reset();
        assert_eq!(code(&run(&mut c, snapshot_action(1))), ("refused", "stale_target"));
        c.reset();
    }

    #[test]
    fn capability_flags_have_the_wire_shape() {
        let observe = EngineCapabilities { can_observe: true, can_drive: false, can_screenshot: false, reports_elevated: true, reports_takeover: false };
        assert_eq!(
            capability_flags(observe),
            json!({ "snapshot": true, "click": false, "type": false, "key": false, "screenshot": false, "elevated_detection": true, "takeover_detection": false })
        );
        assert_eq!(capability_flags(EngineCapabilities { reports_takeover: true, ..observe })["takeover_detection"], true);
        assert_eq!(capability_flags(EngineCapabilities::NONE)["snapshot"], false);
    }

    #[test]
    fn the_worker_runs_requests_on_its_thread() {
        let worker = Worker::spawn(|| Box::new(FakeEngine::new(99, vec![info("w1", 1, false)], vec![node(1, "OK")])));
        assert_eq!(worker.flags()["snapshot"], true);
        let far = now_ms() + 60_000;
        let receipt = worker.perform(request(json!({ "kind": "apps" }), "w1", 1, far)).unwrap();
        assert_eq!(receipt["kind"], "apps");
        worker.resume().unwrap();
        worker.reset().unwrap();
        assert!(worker.perform(json!({})).is_err());
    }
}
