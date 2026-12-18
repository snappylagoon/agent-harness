//! Computer use, native side: the engine seam, the real Windows read engine and the three fixed commands.
//! Slice c3 observes only (apps, attach, snapshot, close). Click, type, key and screenshot are refused as `unsupported_target`.
//! Every refusal is a receipt, never a Rust error. The decisions are pure and run over any `ComputerEngine`; the OS calls are thin.
pub(crate) mod engine;
#[cfg(test)]
pub(crate) mod fake;
pub(crate) mod uia;
#[cfg(windows)]
mod uia_win;
pub(crate) mod windows;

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

#[derive(Deserialize)]
struct AuthorityWire {
    window: WindowWire,
}

/// The actions of the wire (`ComputerActionKind`). Fields the observe slice does not read are ignored.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ActionWire {
    Apps,
    Attach { window_id: String },
    Snapshot { expected_target_epoch: u64, max_nodes: usize, max_text_chars: usize },
    Click,
    Type,
    Key,
    Screenshot,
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

fn refused(request: &RequestWire, code: &str) -> Value {
    receipt(request, "refused", json!({ "code": code }))
}

/// The wire flags of an engine (`ComputerCapabilityFlags`). Takeover detection is not built.
pub(crate) fn capability_flags(caps: EngineCapabilities) -> Value {
    json!({
        "snapshot": caps.can_observe,
        "click": caps.can_drive,
        "type": caps.can_drive,
        "key": caps.can_drive,
        "screenshot": caps.can_screenshot,
        "elevated_detection": caps.reports_elevated,
        "takeover_detection": false,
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
}

impl Controller {
    pub(crate) fn new(engine: Box<dyn ComputerEngine>) -> Self {
        Self::with_cancel(engine, Arc::default())
    }

    /// `cancelled` is shared with the caller: an action id put there is refused before it reaches the engine.
    pub(crate) fn with_cancel(engine: Box<dyn ComputerEngine>, cancelled: Arc<Mutex<HashSet<String>>>) -> Self {
        Controller { engine, attached: None, target_epoch: 0, snapshots: 0, cancelled }
    }

    pub(crate) fn capability_flags(&self) -> Value {
        capability_flags(self.engine.capabilities())
    }

    /// Drop the attached window. Not an error when nothing is attached or the engine is unavailable.
    pub(crate) fn reset(&mut self) {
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
                    let apps: Vec<Value> = windows
                        .iter()
                        .map(|w| json!({ "window_id": w.identity.window_id, "process_id": w.identity.process_id, "title": clamp_chars(&strip_format_chars(&w.title), MAX_NAME_CHARS), "process_name": clamp_chars(&w.process_name, 256) }))
                        .collect();
                    receipt(&req, "apps", json!({ "apps": apps }))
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
                        self.attached = Some(identity.clone());
                        self.target_epoch += 1;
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
            ActionWire::Close => {
                self.attached = None;
                match self.engine.close() {
                    Ok(()) => receipt(&req, "closed", json!({})),
                    Err(e) => refused(&req, e.code()),
                }
            }
            ActionWire::Click | ActionWire::Type | ActionWire::Key | ActionWire::Screenshot => refused(&req, refusal::UNSUPPORTED_TARGET),
        })
    }
}

enum Job {
    Perform { request: Value, reply: Sender<Result<Value, String>> },
    Reset { reply: Sender<()> },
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
    Reset,
}

/// What the main shell sends to `computer_command`.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum CommandWire {
    ReleaseAll,
}

#[tauri::command]
pub async fn computer_connect(window: WebviewWindow, adapter_id: String, facts: Channel<Value>) -> Result<(), String> {
    trusted(&window)?;
    let flags = tauri::async_runtime::spawn_blocking(|| worker().flags()).await.map_err(|e| e.to_string())?;
    facts.send(json!({ "kind": "connected", "adapter_id": adapter_id, "capabilities": flags })).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn computer_command(window: WebviewWindow, adapter_id: String, command: Value) -> Result<(), String> {
    trusted(&window)?;
    let _ = adapter_id;
    match serde_json::from_value::<CommandWire>(command).map_err(|e| format!("unknown computer command: {e}"))? {
        CommandWire::ReleaseAll => tauri::async_runtime::spawn_blocking(|| worker().reset()).await.map_err(|e| e.to_string())?,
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
        WindowInfo { identity: identity(window, pid), title: format!("title {window}"), process_name: "app.exe".into(), visible: true, elevated }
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

    #[test]
    fn drive_and_screenshot_actions_are_unsupported_in_this_slice() {
        let table = [
            json!({ "kind": "click", "expected_target_epoch": 1, "snapshot_id": "s", "element_ref": "e1-1" }),
            json!({ "kind": "type", "expected_target_epoch": 1, "snapshot_id": "s", "element_ref": "e1-1", "text": "x" }),
            json!({ "kind": "key", "expected_target_epoch": 1, "key": "Enter" }),
            json!({ "kind": "screenshot", "expected_target_epoch": 1 }),
        ];
        for action in table {
            assert_eq!(code(&run(&mut controller(), action)), ("refused", "unsupported_target"));
        }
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
        let observe = EngineCapabilities { can_observe: true, can_drive: false, can_screenshot: false, reports_elevated: true };
        assert_eq!(
            capability_flags(observe),
            json!({ "snapshot": true, "click": false, "type": false, "key": false, "screenshot": false, "elevated_detection": true, "takeover_detection": false })
        );
        assert_eq!(capability_flags(EngineCapabilities::NONE)["snapshot"], false);
    }

    #[test]
    fn the_worker_runs_requests_on_its_thread() {
        let worker = Worker::spawn(|| Box::new(FakeEngine::new(99, vec![info("w1", 1, false)], vec![node(1, "OK")])));
        assert_eq!(worker.flags()["snapshot"], true);
        let far = now_ms() + 60_000;
        let receipt = worker.perform(request(json!({ "kind": "apps" }), "w1", 1, far)).unwrap();
        assert_eq!(receipt["kind"], "apps");
        worker.reset().unwrap();
        assert!(worker.perform(json!({})).is_err());
    }
}
