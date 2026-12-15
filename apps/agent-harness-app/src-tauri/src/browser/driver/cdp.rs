//! Engine 1: Windows WebView2 over the DevTools protocol (CDP). Windows only.
//!
//! `automation.rs` keeps the pane/operation state, the relay attestation and the reply chain
//! (`advance`) on the UI thread: WebView2 replies arrive as callbacks there, so the chain can
//! never block. This module owns everything engine specific: the step list, the exact CDP
//! `(method, params)` of every step, the reply ceilings, the send helper, object release,
//! execution termination, the engine facts (`CdpEngine`) and the opt-in network observer.
//!
//! CDP method names, params and order are part of the golden request fixture and must not
//! change. `CdpEngine::evaluate_script` and `capture_viewport` are synchronous trait methods and
//! WebView2 only answers on the UI thread, so they return `EngineFault::Unavailable`; the Windows
//! path keeps using the callback chain. `CdpEngineFactory` / `BrowserProfileGuard` are not
//! implemented here: profile attestation is tied to a live wry view (`automation_profile.rs`)
//! and the pane registry in `automation.rs`, neither of which is reachable from this module.
//!
//! Observe-after-act is internal and off by default: only an `Operation` carrying an
//! `ObserveRequest` starts a `CdpNetworkObserver` (`Network.enable` + `Runtime.enable`), and no
//! current code path sets one. Page-derived strings are bounded by `NetworkLedger`.
use super::engine::*;
use super::observe::{diff_lines, NetworkEvent, NetworkLedger};
use ::windows::core::{HSTRING, PWSTR};
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler,
    DevToolsProtocolEventReceivedEventHandler, Microsoft::Web::WebView2::Win32::*,
};

pub(crate) const REPLY_CEILING_BYTES: usize = 1024 * 1024;
pub(crate) const CAPTURE_REPLY_CEILING_BYTES: usize = 24 * 1024 * 1024;

#[derive(Clone, Copy)]
pub(crate) enum Step {
    Ax,
    SnapshotDocument,
    InputDocument,
    World,
    Resolve,
    Atomic,
    Capture,
}

/// Inputs of the atomic input step (`automation_dom.js`).
pub(crate) struct AtomicInput<'a> {
    pub native_interior: [f64; 4],
    pub object: Option<&'a str>,
    /// `(kind, text)`; `None` when the action is not a click or a type.
    pub input: Option<(&'a str, &'a str)>,
    /// `None`: any public http(s) origin.
    pub origins: Option<Vec<String>>,
    pub deadline_at: u64,
}

pub(crate) struct StepInput<'a> {
    /// Backend node and frame of the selected element.
    pub selected: Option<(i64, &'a str)>,
    pub scope: &'a str,
    pub context: i64,
    pub object_group: &'a str,
    pub atomic: Option<AtomicInput<'a>>,
}

/// The CDP call of a step. Errors are internal result codes.
pub(crate) fn step_call(step: Step, input: &StepInput) -> Result<(&'static str, Value), String> {
    let backend = input.selected.map(|(b, _)| b).unwrap_or(0);
    Ok(match step {
        Step::Ax => ("Accessibility.getFullAXTree", json!({"depth":12})),
        Step::SnapshotDocument | Step::InputDocument => {
            ("DOMSnapshot.captureSnapshot", json!({"computedStyles":[]}))
        }
        Step::World => {
            let (_, frame) = input.selected.ok_or("stale_element")?;
            (
                "Page.createIsolatedWorld",
                json!({"frameId":frame,"worldName":format!("browser-native-{}",input.scope),"grantUniveralAccess":false}),
            )
        }
        Step::Resolve => (
            "DOM.resolveNode",
            json!({"backendNodeId":backend,"executionContextId":input.context,"objectGroup":input.object_group}),
        ),
        Step::Atomic => {
            let atomic = input.atomic.as_ref().ok_or("unsupported_target")?;
            let object = atomic.object.ok_or("stale_element")?;
            let (kind, text) = atomic.input.ok_or("unsupported_target")?;
            (
                "Runtime.callFunctionOn",
                json!({"objectId":object,"functionDeclaration":include_str!("../automation_dom.js"),"arguments":[{"value":kind},{"value":text},{"value":atomic.origins},{"value":atomic.deadline_at},{"value":atomic.native_interior}],"returnByValue":true,"awaitPromise":false,"userGesture":false,"objectGroup":input.object_group}),
            )
        }
        Step::Capture => (
            "Page.captureScreenshot",
            json!({"format":"png","captureBeyondViewport":false}),
        ),
    })
}

pub(crate) fn reply_ceiling(step: Step) -> usize {
    if matches!(step, Step::Capture) {
        CAPTURE_REPLY_CEILING_BYTES
    } else {
        REPLY_CEILING_BYTES
    }
}

/// Size-check and parse a reply. Errors are internal result codes.
pub(crate) fn parse_reply(step: Step, output: &str) -> Result<Value, String> {
    if output.len() > reply_ceiling(step) {
        return Err("unsupported_target".into());
    }
    serde_json::from_str(output).map_err(|_| "unsupported_target".to_string())
}

/// Send one CDP call. `on_reply` runs on the UI thread with the status error or the raw reply.
pub(crate) fn cdp_send(
    core: &ICoreWebView2,
    method: &str,
    params: &Value,
    on_reply: impl FnOnce(Result<String, String>) + 'static,
) -> Result<(), String> {
    unsafe {
        core.CallDevToolsProtocolMethod(
            &HSTRING::from(method),
            &HSTRING::from(params.to_string()),
            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |status, output| {
                    on_reply(status.map(|_| output).map_err(|e| e.to_string()));
                    Ok(())
                },
            )),
        )
        .map_err(|e| e.to_string())
    }
}

fn cdp_fire(core: &ICoreWebView2, method: &str, params: &Value) {
    let _ = cdp_send(core, method, params, |_| {});
}

pub(crate) fn release_objects(core: &ICoreWebView2, object_group: &str) {
    cdp_fire(core, "Runtime.releaseObjectGroup", &json!({"objectGroup":object_group}));
}

/// Cancels only the already-dispatched operation in this exclusive page. It cannot undo prior
/// effects and never produces success.
pub(crate) fn terminate_execution(core: &ICoreWebView2) {
    cdp_fire(core, "Runtime.terminateExecution", &json!({}));
}

/// Engine facts of one WebView2 pane.
pub(crate) struct CdpEngine {
    core: ICoreWebView2,
    instance_id: String,
    document: DocumentFact,
    dispatched: bool,
}

impl CdpEngine {
    pub(crate) fn new(core: ICoreWebView2, instance_id: String, document: DocumentFact) -> Self {
        Self { core, instance_id, document, dispatched: false }
    }
    pub(crate) fn mark_dispatched(&mut self) {
        self.dispatched = true;
    }
}

pub(crate) const CDP_CAPABILITIES: EngineCapabilities = EngineCapabilities {
    trusted_input: true,
    ax_tree: true,
    cross_origin_frames: true,
    network_observe: true,
    dialogs: false,
    downloads: false,
    file_upload: false,
    screenshot: true,
};

impl BrowserEngine for CdpEngine {
    fn capabilities(&self) -> EngineCapabilities {
        CDP_CAPABILITIES
    }
    fn evaluate_script(&mut self, _call: ScriptCall) -> Result<ScriptOutcome, EngineFault> {
        Err(EngineFault::Unavailable)
    }
    fn capture_viewport(&mut self, _limits: CaptureLimits) -> Result<CapturedPng, EngineFault> {
        Err(EngineFault::Unavailable)
    }
    fn current_document(&self) -> DocumentFact {
        self.document.clone()
    }
    fn interrupt(&mut self) {
        if self.dispatched {
            terminate_execution(&self.core);
        }
    }
    fn close(&mut self) -> CleanupFact {
        let native_closed = super::super::windows::automation_close(&self.instance_id).is_ok();
        CleanupFact { native_closed, profile_released: false }
    }
}

/// Map one CDP event to a ledger event. Pure.
pub(crate) fn network_event(method: &str, params: &Value) -> Option<NetworkEvent> {
    let id = || params["requestId"].as_str().map(str::to_string);
    match method {
        "Network.requestWillBeSent" => Some(NetworkEvent::RequestStarted {
            id: id()?,
            url: params["request"]["url"].as_str()?.to_string(),
            method: params["request"]["method"].as_str().unwrap_or("GET").to_string(),
        }),
        "Network.loadingFinished" => Some(NetworkEvent::RequestFinished { id: id()? }),
        "Network.loadingFailed" => Some(NetworkEvent::RequestFailed {
            id: id()?,
            reason: params["errorText"].as_str().unwrap_or("failed").to_string(),
        }),
        "Runtime.exceptionThrown" => {
            let details = &params["exceptionDetails"];
            let message = details["exception"]["description"]
                .as_str()
                .or_else(|| details["text"].as_str())?;
            Some(NetworkEvent::PageError { message: message.to_string() })
        }
        _ => None,
    }
}

const OBSERVED_EVENTS: [&str; 4] = [
    "Network.requestWillBeSent",
    "Network.loadingFinished",
    "Network.loadingFailed",
    "Runtime.exceptionThrown",
];

/// True when no event arrived for `settle_ms`.
pub(crate) fn is_quiet(last_event: Instant, now: Instant, settle_ms: u64) -> bool {
    now.saturating_duration_since(last_event) >= Duration::from_millis(settle_ms)
}

/// Observation of one act: lines of `after` not in `before` plus the ledger report.
pub(crate) fn assemble_observation(
    before: &str,
    after: &str,
    ledger: &NetworkLedger,
    quiet: bool,
    diff: bool,
) -> Observation {
    let (changed_lines, changed_lines_truncated) =
        if diff { diff_lines(before, after, MAX_CHANGED_LINES) } else { (Vec::new(), false) };
    Observation { changed_lines, changed_lines_truncated, network: ledger.report(quiet) }
}

/// Feeds a `NetworkLedger` from CDP events while it lives. The caller waits for the settle
/// window on the UI thread (a timer, never a blocking sleep) and reads `observation`.
pub(crate) struct CdpNetworkObserver {
    core: ICoreWebView2,
    ledger: Rc<RefCell<NetworkLedger>>,
    last_event: Rc<Cell<Instant>>,
    subscriptions: Vec<(ICoreWebView2DevToolsProtocolEventReceiver, i64)>,
}

impl CdpNetworkObserver {
    /// Enables the CDP domains and subscribes. Only called for an operation with an
    /// `ObserveRequest`.
    pub(crate) fn start(core: &ICoreWebView2) -> Result<Self, String> {
        let ledger = Rc::new(RefCell::new(NetworkLedger::default()));
        let last_event = Rc::new(Cell::new(Instant::now()));
        let mut observer = Self {
            core: core.clone(),
            ledger: ledger.clone(),
            last_event: last_event.clone(),
            subscriptions: Vec::new(),
        };
        for name in OBSERVED_EVENTS {
            let (ledger, last_event) = (ledger.clone(), last_event.clone());
            unsafe {
                let receiver =
                    core.GetDevToolsProtocolEventReceiver(&HSTRING::from(name)).map_err(|e| e.to_string())?;
                let mut token = 0;
                receiver
                    .add_DevToolsProtocolEventReceived(
                        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                            move |_, args| {
                                if let Some(args) = args {
                                    let mut json = PWSTR::null();
                                    args.ParameterObjectAsJson(&mut json)?;
                                    let json = take_pwstr(json);
                                    if let Ok(params) = serde_json::from_str::<Value>(&json) {
                                        if let Some(event) = network_event(name, &params) {
                                            ledger.borrow_mut().apply(event);
                                            last_event.set(Instant::now());
                                        }
                                    }
                                }
                                Ok(())
                            },
                        )),
                        &mut token,
                    )
                    .map_err(|e| e.to_string())?;
                observer.subscriptions.push((receiver, token));
            }
        }
        cdp_fire(core, "Network.enable", &json!({}));
        cdp_fire(core, "Runtime.enable", &json!({}));
        Ok(observer)
    }
    pub(crate) fn navigated(&self) {
        self.ledger.borrow_mut().apply(NetworkEvent::Navigated);
        self.last_event.set(Instant::now());
    }
    pub(crate) fn observation(&self, before: &str, after: &str, settle_ms: u64, diff: bool) -> Observation {
        let quiet = is_quiet(self.last_event.get(), Instant::now(), settle_ms);
        assemble_observation(before, after, &self.ledger.borrow(), quiet, diff)
    }
}

impl Drop for CdpNetworkObserver {
    fn drop(&mut self) {
        for (receiver, token) in self.subscriptions.drain(..) {
            unsafe {
                let _ = receiver.remove_DevToolsProtocolEventReceived(token);
            }
        }
        cdp_fire(&self.core, "Network.disable", &json!({}));
        cdp_fire(&self.core, "Runtime.disable", &json!({}));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input<'a>() -> StepInput<'a> {
        StepInput {
            selected: Some((7, "F1")),
            scope: "s",
            context: 3,
            object_group: "g",
            atomic: Some(AtomicInput {
                native_interior: [1.0, 2.0, 3.0, 4.0],
                object: Some("obj"),
                input: Some(("click", "")),
                origins: None,
                deadline_at: 9,
            }),
        }
    }

    #[test]
    fn driver_cdp_step_method_table() {
        let cases: [(Step, &str); 7] = [
            (Step::Ax, "Accessibility.getFullAXTree"),
            (Step::SnapshotDocument, "DOMSnapshot.captureSnapshot"),
            (Step::InputDocument, "DOMSnapshot.captureSnapshot"),
            (Step::World, "Page.createIsolatedWorld"),
            (Step::Resolve, "DOM.resolveNode"),
            (Step::Atomic, "Runtime.callFunctionOn"),
            (Step::Capture, "Page.captureScreenshot"),
        ];
        for (step, want) in cases {
            assert_eq!(step_call(step, &input()).unwrap().0, want);
        }
    }

    #[test]
    fn driver_cdp_step_params_and_refusals() {
        let (_, p) = step_call(Step::World, &input()).unwrap();
        assert_eq!(p["frameId"], "F1");
        assert_eq!(p["worldName"], "browser-native-s");
        let (_, p) = step_call(Step::Resolve, &input()).unwrap();
        assert_eq!((p["backendNodeId"].as_i64(), p["executionContextId"].as_i64()), (Some(7), Some(3)));
        let (_, p) = step_call(Step::Atomic, &input()).unwrap();
        assert_eq!(p["arguments"][0]["value"], "click");
        assert_eq!(p["arguments"][2]["value"], Value::Null);
        assert_eq!(p["userGesture"], false);
        let mut none = input();
        none.selected = None;
        assert_eq!(step_call(Step::World, &none).unwrap_err(), "stale_element");
        let mut no_object = input();
        no_object.atomic.as_mut().unwrap().object = None;
        assert_eq!(step_call(Step::Atomic, &no_object).unwrap_err(), "stale_element");
        let mut no_kind = input();
        no_kind.atomic.as_mut().unwrap().input = None;
        assert_eq!(step_call(Step::Atomic, &no_kind).unwrap_err(), "unsupported_target");
    }

    #[test]
    fn driver_cdp_reply_ceilings() {
        let big = format!("\"{}\"", "a".repeat(REPLY_CEILING_BYTES));
        assert!(parse_reply(Step::Ax, &big).is_err());
        assert!(parse_reply(Step::Capture, &big).is_ok());
        assert!(parse_reply(Step::Ax, "{").is_err());
    }

    #[test]
    fn driver_cdp_capabilities_table() {
        let c = CDP_CAPABILITIES;
        assert_eq!(
            [c.trusted_input, c.ax_tree, c.cross_origin_frames, c.network_observe, c.screenshot],
            [true; 5]
        );
        assert_eq!([c.dialogs, c.downloads, c.file_upload], [false; 3]);
    }

    #[test]
    fn driver_cdp_network_event_table() {
        let cases: [(&str, Value, Option<NetworkEvent>); 6] = [
            (
                "Network.requestWillBeSent",
                json!({"requestId":"1","request":{"url":"https://x/","method":"POST"}}),
                Some(NetworkEvent::RequestStarted { id: "1".into(), url: "https://x/".into(), method: "POST".into() }),
            ),
            ("Network.loadingFinished", json!({"requestId":"1"}), Some(NetworkEvent::RequestFinished { id: "1".into() })),
            (
                "Network.loadingFailed",
                json!({"requestId":"1","errorText":"net::ERR"}),
                Some(NetworkEvent::RequestFailed { id: "1".into(), reason: "net::ERR".into() }),
            ),
            (
                "Runtime.exceptionThrown",
                json!({"exceptionDetails":{"text":"Uncaught","exception":{"description":"Error: boom"}}}),
                Some(NetworkEvent::PageError { message: "Error: boom".into() }),
            ),
            ("Network.loadingFinished", json!({}), None),
            ("Page.other", json!({"requestId":"1"}), None),
        ];
        for (method, params, want) in cases {
            assert_eq!(network_event(method, &params), want, "{method}");
        }
    }

    #[test]
    fn driver_cdp_observation_assembly_and_quiet() {
        let mut ledger = NetworkLedger::default();
        ledger.apply(NetworkEvent::RequestStarted { id: "1".into(), url: "https://x/".into(), method: "GET".into() });
        let o = assemble_observation("a\nb", "a\nc", &ledger, true, true);
        assert_eq!(o.changed_lines, ["c"]);
        assert!(!o.network.settled);
        assert_eq!(o.network.pending.len(), 1);
        let o = assemble_observation("a", "b", &ledger, true, false);
        assert!(o.changed_lines.is_empty());
        let t = Instant::now();
        assert!(!is_quiet(t, t, 50));
        assert!(is_quiet(t, t + Duration::from_millis(50), 50));
    }
}
