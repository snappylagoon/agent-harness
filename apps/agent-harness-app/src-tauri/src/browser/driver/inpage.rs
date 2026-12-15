//! Engine 2: the in-page driver script (`driver_script.js`) behind the `BrowserEngine` trait.
//!
//! The engine owns no DOM handle: refs live in the page (bundle ref table keyed by snapshot id).
//! A call sends one bridge command through `ScriptHost::dispatch` and then reads replies from the
//! host's IPC channel until the reply for that request id arrives, the deadline passes, the
//! document navigates or the call is interrupted. Every reply passes the `NonceGuard` first.
//!
//! | event while a call waits | result                                                              |
//! |--------------------------|---------------------------------------------------------------------|
//! | authenticated reply      | mapped outcome (driver code table in `engine.rs`)                   |
//! | rejected message         | counted, ignored, keep waiting                                      |
//! | deadline                 | `EngineFault::Timeout`; pending ids dropped                         |
//! | interrupt                | `EngineFault::Interrupted`; pending ids dropped (late reply unknown)|
//! | navigation               | refused `stale_page` (act: uncertain, it may have run)              |
//! | host dispatch failure    | that fault; nothing is replayed                                     |
//!
//! `interrupt()` before the next call cancels it before dispatch (`Interrupted`, no script sent).
//! Capabilities: only `screenshot` (through the host capture path).
use super::engine::*;
use super::nonce::{random_bytes, NonceGuard};
use serde_json::{json, Value};
use std::time::Instant;

/// Frame id of the top frame (`Bootstrap.ts`: `f0`).
const TOP_FRAME: &str = "f0";
/// `Symbol.for` key of the object the bridge installs on `window`.
const DRIVER_KEY: &str = "agent-harness.driver";
/// `Symbol.for` key under which the init script keeps a pre-page reference to the host IPC post function.
const IPC_KEY: &str = "agent-harness.ipc";
/// The bridge command whose reply may follow a mutation.
const ACT_COMMAND: &str = "act";

/// What a host reports while a call waits.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum HostEvent {
    /// An IPC message and who sent it.
    Message { view_id: String, origin: String, text: String },
    /// The document navigated.
    Navigated,
    /// The deadline passed with no event.
    TimedOut,
    /// `interrupt()` ran from another path.
    Interrupted,
}

/// The wry (or fake) side of one view.
pub(crate) trait ScriptHost {
    /// Run `script` in the top frame; the reply arrives later through `recv`.
    fn dispatch(&mut self, script: &str) -> Result<(), EngineFault>;
    /// Block (or poll) for the next event until `deadline`.
    fn recv(&mut self, deadline: Instant) -> HostEvent;
    fn document(&self) -> DocumentFact;
    fn capture(&mut self, limits: CaptureLimits) -> Result<CapturedPng, EngineFault>;
    fn interrupt(&mut self);
    fn close(&mut self) -> CleanupFact;
}

pub(crate) struct InPageEngine<H: ScriptHost> {
    host: H,
    guard: NonceGuard,
    view_id: String,
    next_request: u64,
    interrupted: bool,
    closed: bool,
}

impl<H: ScriptHost> InPageEngine<H> {
    pub fn new(host: H, view_id: impl Into<String>) -> Self {
        let view_id = view_id.into();
        Self { host, guard: NonceGuard::new(random_bytes(), view_id.clone()), view_id, next_request: 0, interrupted: false, closed: false }
    }
    /// Initialization script for every frame: IPC capture, nonce bootstrap, then the bundle.
    pub fn init_script(&self, bundle: &str) -> String {
        let capture = format!(
            "(()=>{{const p=window.ipc.postMessage.bind(window.ipc);Object.defineProperty(window,Symbol.for({}),{{value:p}});}})();\n",
            Value::String(IPC_KEY.into())
        );
        self.guard.init_script(&format!("{capture}{bundle}"))
    }
    /// The origins replies may come from (the current document's origin).
    pub fn allow_origins(&mut self, origins: Vec<String>) {
        self.guard.allow_origins(origins);
    }
    pub fn rejected_messages(&self) -> u64 {
        self.guard.rejected()
    }
    pub fn host_mut(&mut self) -> &mut H {
        &mut self.host
    }

    fn dispatch_script(request: &str) -> String {
        format!(
            "(async()=>{{let t=\"null\";try{{t=await window[Symbol.for({})].handleJson({});}}catch(e){{}}window[Symbol.for({})](t);}})()",
            Value::String(DRIVER_KEY.into()),
            Value::String(request.into()),
            Value::String(IPC_KEY.into())
        )
    }

    fn stale_page(command: &str) -> ScriptOutcome {
        let act = command == ACT_COMMAND;
        let (status, code) = if act { (ScriptStatus::Uncertain, code::MUTATION_OUTCOME_UNKNOWN) } else { (ScriptStatus::Refused, code::STALE_PAGE) };
        ScriptOutcome { status, code: Some(code.into()), mutated: act, value: Value::Null, observation: None }
    }

    /// Refuse `stale_page` before dispatch when the document is not the one the caller saw.
    pub fn evaluate_at_epoch(&mut self, expected_epoch: u64, call: ScriptCall) -> Result<ScriptOutcome, EngineFault> {
        if self.host.document().epoch != expected_epoch {
            return Ok(ScriptOutcome { status: ScriptStatus::Refused, code: Some(code::STALE_PAGE.into()), mutated: false, value: Value::Null, observation: None });
        }
        self.evaluate_script(call)
    }
}

/// Map a verified bridge outcome to a script outcome.
fn outcome_of(result: Result<Value, super::nonce::DriverFault>) -> ScriptOutcome {
    match result {
        Err(fault) => {
            let (status, code) = receipt_for_driver_code(&fault.code).unwrap_or((ScriptStatus::Uncertain, code::MUTATION_OUTCOME_UNKNOWN));
            ScriptOutcome { status: status.clone(), code: Some(code.into()), mutated: status == ScriptStatus::Uncertain, value: Value::Null, observation: None }
        }
        Ok(value) => {
            let mutated = value.get("mutated").and_then(Value::as_bool).unwrap_or(false);
            match value.get("status").and_then(Value::as_str) {
                Some("refused" | "uncertain") => {
                    let driver = value.get("code").and_then(Value::as_str).unwrap_or("");
                    let (status, code) = receipt_for_driver_code(driver).unwrap_or((ScriptStatus::Uncertain, code::MUTATION_OUTCOME_UNKNOWN));
                    ScriptOutcome { status, code: Some(code.into()), mutated, value: Value::Null, observation: None }
                }
                _ => ScriptOutcome { status: ScriptStatus::Ok, code: None, mutated, value, observation: None },
            }
        }
    }
}

impl<H: ScriptHost> BrowserEngine for InPageEngine<H> {
    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities { screenshot: true, ..Default::default() }
    }

    fn evaluate_script(&mut self, call: ScriptCall) -> Result<ScriptOutcome, EngineFault> {
        if self.closed {
            return Err(EngineFault::Unavailable);
        }
        if std::mem::take(&mut self.interrupted) {
            return Err(EngineFault::Interrupted);
        }
        if Instant::now() >= call.deadline {
            return Err(EngineFault::Timeout);
        }
        self.next_request += 1;
        let request_id = format!("r{}", self.next_request);
        let envelope = json!({
            "nonce": self.guard.nonce(),
            "requestId": request_id,
            "frameId": TOP_FRAME,
            "command": call.command,
            "payload": call.args,
        });
        self.guard.issue(&request_id);
        if let Err(fault) = self.host.dispatch(&Self::dispatch_script(&envelope.to_string())) {
            self.guard.cancel_all();
            return Err(fault);
        }
        loop {
            if Instant::now() >= call.deadline {
                self.guard.cancel_all();
                return Err(EngineFault::Timeout);
            }
            match self.host.recv(call.deadline) {
                HostEvent::Message { view_id, origin, text } => {
                    if let Ok(inner) = self.guard.verify(&view_id, &origin, &text) {
                        if inner.request_id == request_id {
                            return Ok(outcome_of(inner.outcome));
                        }
                    }
                }
                HostEvent::Navigated => {
                    self.guard.cancel_all();
                    return Ok(Self::stale_page(&call.command));
                }
                HostEvent::TimedOut => {
                    self.guard.cancel_all();
                    return Err(EngineFault::Timeout);
                }
                HostEvent::Interrupted => {
                    self.guard.cancel_all();
                    return Err(EngineFault::Interrupted);
                }
            }
        }
    }

    fn capture_viewport(&mut self, limits: CaptureLimits) -> Result<CapturedPng, EngineFault> {
        if self.closed {
            return Err(EngineFault::Unavailable);
        }
        self.host.capture(limits)
    }

    fn current_document(&self) -> DocumentFact {
        self.host.document()
    }

    fn interrupt(&mut self) {
        self.interrupted = true;
        self.guard.cancel_all();
        self.host.interrupt();
    }

    fn close(&mut self) -> CleanupFact {
        self.closed = true;
        self.guard.clear();
        self.host.close()
    }
}

/// Used by `view_id` checks in the Windows host; kept here so the engine and host agree on one id.
impl<H: ScriptHost> InPageEngine<H> {
    pub fn view_id(&self) -> &str {
        &self.view_id
    }
}


/// A `ScriptHost` built from closures and a channel, so the UI-thread owner of a view supplies the
/// thread-bound parts: `post` runs the script on the view, the IPC handler and navigation handler
/// send `HostEvent`s through `HostSender`. Engine calls must run off the UI thread (they block in `recv`).
pub(crate) struct ChannelHost {
    post: Box<dyn FnMut(&str) -> Result<(), EngineFault>>,
    capture: Box<dyn FnMut(CaptureLimits) -> Result<CapturedPng, EngineFault>>,
    document: Box<dyn Fn() -> DocumentFact>,
    close: Box<dyn FnMut() -> CleanupFact>,
    rx: std::sync::mpsc::Receiver<HostEvent>,
    tx: std::sync::mpsc::Sender<HostEvent>,
}
pub(crate) type HostSender = std::sync::mpsc::Sender<HostEvent>;

impl ChannelHost {
    pub fn new(
        post: Box<dyn FnMut(&str) -> Result<(), EngineFault>>,
        capture: Box<dyn FnMut(CaptureLimits) -> Result<CapturedPng, EngineFault>>,
        document: Box<dyn Fn() -> DocumentFact>,
        close: Box<dyn FnMut() -> CleanupFact>,
    ) -> Self {
        let (tx, rx) = std::sync::mpsc::channel();
        Self { post, capture, document, close, rx, tx }
    }
    /// Handle for the IPC handler (messages), the navigation handler (`Navigated`) and cancellation.
    pub fn sender(&self) -> HostSender {
        self.tx.clone()
    }
}
impl ScriptHost for ChannelHost {
    fn dispatch(&mut self, script: &str) -> Result<(), EngineFault> {
        // everything queued so far belongs to an earlier call: it is stale by construction
        while self.rx.try_recv().is_ok() {}
        (self.post)(script)
    }
    fn recv(&mut self, deadline: Instant) -> HostEvent {
        let wait = deadline.saturating_duration_since(Instant::now());
        match self.rx.recv_timeout(wait) {
            Ok(event) => event,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => HostEvent::TimedOut,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => HostEvent::Interrupted,
        }
    }
    fn document(&self) -> DocumentFact {
        (self.document)()
    }
    fn capture(&mut self, limits: CaptureLimits) -> Result<CapturedPng, EngineFault> {
        (self.capture)(limits)
    }
    fn interrupt(&mut self) {
        let _ = self.tx.send(HostEvent::Interrupted);
    }
    fn close(&mut self) -> CleanupFact {
        (self.close)()
    }
}

#[cfg(test)]
mod tests {
    use super::super::state::{step, OperationEvent, OperationState, Outcome, Phase};
    use super::*;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::rc::Rc;
    use std::time::Duration;

    const ORIGIN: &str = "https://example.com";
    const VIEW: &str = "view-1";

    #[derive(Default)]
    struct Shared {
        events: VecDeque<HostEvent>,
        sent: Vec<String>,
        interrupted: bool,
        closed: bool,
        epoch: u64,
        dispatch_fault: Option<EngineFault>,
    }
    struct FakeHost(Rc<RefCell<Shared>>);
    impl ScriptHost for FakeHost {
        fn dispatch(&mut self, script: &str) -> Result<(), EngineFault> {
            let mut s = self.0.borrow_mut();
            s.sent.push(script.to_string());
            s.dispatch_fault.take().map_or(Ok(()), Err)
        }
        fn recv(&mut self, _deadline: Instant) -> HostEvent {
            self.0.borrow_mut().events.pop_front().unwrap_or(HostEvent::TimedOut)
        }
        fn document(&self) -> DocumentFact {
            DocumentFact { epoch: self.0.borrow().epoch, url: ORIGIN.into() }
        }
        fn capture(&mut self, _limits: CaptureLimits) -> Result<CapturedPng, EngineFault> {
            Ok(CapturedPng { bytes: vec![1], width: 1, height: 1 })
        }
        fn interrupt(&mut self) {
            self.0.borrow_mut().interrupted = true;
        }
        fn close(&mut self) -> CleanupFact {
            self.0.borrow_mut().closed = true;
            CleanupFact { native_closed: true, profile_released: true }
        }
    }

    fn engine() -> (InPageEngine<FakeHost>, Rc<RefCell<Shared>>) {
        let shared = Rc::new(RefCell::new(Shared::default()));
        let mut e = InPageEngine::new(FakeHost(shared.clone()), VIEW);
        e.allow_origins(vec![ORIGIN.into()]);
        (e, shared)
    }
    fn call(command: &str) -> ScriptCall {
        ScriptCall { command: command.into(), args: json!({}), deadline: Instant::now() + Duration::from_secs(30), observe: None }
    }
    fn message(e: &InPageEngine<FakeHost>, id: &str, body: &str) -> HostEvent {
        HostEvent::Message {
            view_id: VIEW.into(),
            origin: ORIGIN.into(),
            text: format!(r#"{{"nonce":"{}","requestId":"{id}","frameId":"f0",{body}}}"#, e.guard.nonce()),
        }
    }
    fn ok_result(e: &InPageEngine<FakeHost>, id: &str, result: &str) -> HostEvent {
        message(e, id, &format!(r#""ok":true,"result":{result}"#))
    }

    #[test]
    fn capability_flags() {
        let (e, _) = engine();
        assert_eq!(e.capabilities(), EngineCapabilities { screenshot: true, ..Default::default() });
    }

    #[test]
    fn ok_reply_returns_the_value() {
        let (mut e, s) = engine();
        let m = ok_result(&e, "r1", r#"{"snapshot_id":"s1"}"#);
        s.borrow_mut().events.push_back(m);
        let out = e.evaluate_script(call("snapshot")).unwrap();
        assert_eq!((out.status, out.code, out.mutated), (ScriptStatus::Ok, None, false));
        assert_eq!(out.value["snapshot_id"], "s1");
        assert!(s.borrow().sent[0].contains("handleJson"));
    }

    #[test]
    fn nonce_never_reaches_a_page_visible_script_except_inside_the_request() {
        let (e, _) = engine();
        assert!(!InPageEngine::<FakeHost>::dispatch_script("{}").contains(e.guard.nonce()));
        assert!(e.init_script("B").contains(e.guard.nonce()));
    }

    #[test]
    fn refused_and_fault_codes_map_through_the_table() {
        let table = [
            ("stale_element", ScriptStatus::Refused, "stale_element"),
            ("not_found", ScriptStatus::Refused, "stale_element"),
            ("detached", ScriptStatus::Refused, "stale_element"),
            ("not_visible", ScriptStatus::Refused, "not_actionable"),
            ("not_enabled", ScriptStatus::Refused, "not_actionable"),
            ("occluded", ScriptStatus::Refused, "occluded"),
            ("not_stable", ScriptStatus::Refused, "not_stable"),
            ("unsupported_kind", ScriptStatus::Refused, "unsupported_target"),
            ("invalid_request", ScriptStatus::Refused, "invalid_request"),
            ("timeout", ScriptStatus::Uncertain, "mutation_outcome_unknown"),
            ("outcome_unknown", ScriptStatus::Uncertain, "mutation_outcome_unknown"),
            ("cancelled", ScriptStatus::Uncertain, "cancelled_after_dispatch"),
            ("never_heard_of_it", ScriptStatus::Uncertain, "mutation_outcome_unknown"),
        ];
        for (driver, status, receipt) in table {
            for as_fault in [true, false] {
                let (mut e, s) = engine();
                let body = if as_fault {
                    format!(r#""ok":false,"fault":{{"code":"{driver}","message":"m"}}"#)
                } else {
                    format!(r#""ok":true,"result":{{"status":"refused","code":"{driver}","mutated":false}}"#)
                };
                let m = message(&e, "r1", &body);
                s.borrow_mut().events.push_back(m);
                let out = e.evaluate_script(call("act")).unwrap();
                assert_eq!((out.status, out.code.as_deref()), (status.clone(), Some(receipt)), "{driver} fault={as_fault}");
            }
        }
    }

    #[test]
    fn timeout_is_a_fault() {
        let (mut e, _) = engine();
        assert_eq!(e.evaluate_script(call("snapshot")).unwrap_err(), EngineFault::Timeout);
    }

    #[test]
    fn expired_deadline_sends_nothing() {
        let (mut e, s) = engine();
        let mut c = call("snapshot");
        c.deadline = Instant::now();
        assert_eq!(e.evaluate_script(c).unwrap_err(), EngineFault::Timeout);
        assert!(s.borrow().sent.is_empty());
    }

    #[test]
    fn stale_epoch_refuses_before_dispatch() {
        let (mut e, s) = engine();
        s.borrow_mut().epoch = 2;
        let out = e.evaluate_at_epoch(1, call("act")).unwrap();
        assert_eq!((out.status, out.code.as_deref()), (ScriptStatus::Refused, Some("stale_page")));
        assert!(s.borrow().sent.is_empty());
    }

    #[test]
    fn navigation_during_a_call_is_stale_page_or_uncertain_for_act() {
        for (command, status, code, mutated) in [
            ("snapshot", ScriptStatus::Refused, "stale_page", false),
            ("act", ScriptStatus::Uncertain, "mutation_outcome_unknown", true),
        ] {
            let (mut e, s) = engine();
            s.borrow_mut().events.push_back(HostEvent::Navigated);
            let out = e.evaluate_script(call(command)).unwrap();
            assert_eq!((out.status, out.code.as_deref(), out.mutated), (status, Some(code), mutated), "{command}");
        }
    }

    #[test]
    fn cancel_before_dispatch_sends_nothing_and_refuses() {
        let (mut e, s) = engine();
        e.interrupt();
        let fault = e.evaluate_script(call("act")).unwrap_err();
        assert_eq!(fault, EngineFault::Interrupted);
        assert!(s.borrow().sent.is_empty() && s.borrow().interrupted);
        let (_, outcome) = step(OperationState::reserved(false), OperationEvent::Cancel);
        assert_eq!(outcome, Outcome::Refused(code::CANCELLED_BEFORE_DISPATCH));
        // the cancel is consumed: the next call goes out
        let m = ok_result(&e, "r1", "{}");
        s.borrow_mut().events.push_back(m);
        assert!(e.evaluate_script(call("snapshot")).is_ok());
    }

    #[test]
    fn cancel_after_dispatch_is_uncertain_and_never_replayed() {
        let (mut e, s) = engine();
        s.borrow_mut().events.push_back(HostEvent::Interrupted);
        let fault = e.evaluate_script(call("act")).unwrap_err();
        assert_eq!(fault, EngineFault::Interrupted);
        let state = step(OperationState::reserved(false), OperationEvent::Dispatch).0;
        let (state, outcome) = step(state, OperationEvent::EngineFault(fault));
        assert_eq!((state.phase, outcome), (Phase::Done, Outcome::Uncertain(code::MUTATION_OUTCOME_UNKNOWN)));
        assert_eq!(s.borrow().sent.len(), 1);
    }

    #[test]
    fn late_reply_after_interrupt_is_ignored() {
        let (mut e, s) = engine();
        s.borrow_mut().events.push_back(HostEvent::Interrupted);
        assert!(e.evaluate_script(call("act")).is_err());
        // the late reply to r1 arrives during the next call r2, followed by the real r2 reply
        let late = ok_result(&e, "r1", r#"{"status":"ok","mutated":true}"#);
        let real = ok_result(&e, "r2", r#"{"n":2}"#);
        s.borrow_mut().events.extend([late, real]);
        let out = e.evaluate_script(call("snapshot")).unwrap();
        assert_eq!(out.value["n"], 2);
        assert_eq!(e.rejected_messages(), 1);
    }

    #[test]
    fn hostile_messages_are_counted_and_do_not_end_the_call() {
        let (mut e, s) = engine();
        let forged = HostEvent::Message { view_id: VIEW.into(), origin: ORIGIN.into(), text: r#"{"nonce":"guess","requestId":"r1","frameId":"f0","ok":true,"result":{}}"#.into() };
        let other_origin = HostEvent::Message { view_id: VIEW.into(), origin: "https://evil.example".into(), text: "{}".into() };
        let real = ok_result(&e, "r1", "{}");
        s.borrow_mut().events.extend([forged, other_origin, real]);
        assert!(e.evaluate_script(call("snapshot")).is_ok());
        assert_eq!(e.rejected_messages(), 2);
    }

    #[test]
    fn dispatch_failure_is_returned_and_not_retried() {
        let (mut e, s) = engine();
        s.borrow_mut().dispatch_fault = Some(EngineFault::Crashed);
        assert_eq!(e.evaluate_script(call("act")).unwrap_err(), EngineFault::Crashed);
        assert_eq!(s.borrow().sent.len(), 1);
    }

    #[test]
    fn close_clears_state_and_blocks_further_calls() {
        let (mut e, s) = engine();
        assert!(e.close().native_closed && s.borrow().closed);
        assert_eq!(e.evaluate_script(call("snapshot")).unwrap_err(), EngineFault::Unavailable);
        assert_eq!(e.capture_viewport(CaptureLimits { max_bytes: 1, max_width: 1, max_height: 1 }).unwrap_err(), EngineFault::Unavailable);
    }

    #[test]
    fn capture_goes_through_the_host() {
        let (mut e, _) = engine();
        assert_eq!(e.capture_viewport(CaptureLimits { max_bytes: 1, max_width: 1, max_height: 1 }).unwrap().bytes, vec![1]);
    }
}

#[cfg(test)]
mod channel_tests {
    use super::*;
    use std::time::Duration;
    fn host() -> ChannelHost {
        ChannelHost::new(
            Box::new(|_| Ok(())),
            Box::new(|_| Err(EngineFault::Unavailable)),
            Box::new(|| DocumentFact { epoch: 1, url: String::new() }),
            Box::new(|| CleanupFact { native_closed: true, profile_released: true }),
        )
    }
    #[test]
    fn recv_times_out_and_forwards_events() {
        let mut h = host();
        let tx = h.sender();
        assert_eq!(h.recv(Instant::now() + Duration::from_millis(5)), HostEvent::TimedOut);
        tx.send(HostEvent::Navigated).unwrap();
        assert_eq!(h.recv(Instant::now() + Duration::from_secs(1)), HostEvent::Navigated);
    }
    #[test]
    fn dispatch_drops_stale_events() {
        let mut h = host();
        h.sender().send(HostEvent::Interrupted).unwrap();
        h.dispatch("x").unwrap();
        assert_eq!(h.recv(Instant::now()), HostEvent::TimedOut);
    }
}
