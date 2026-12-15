//! Fixed visible-browser controller. Only the private parent's immutable claim
//! supplies authority. No page bridge, arbitrary evaluator, selector or debugger endpoint.
//! Input uses one fixed isolated-world DOM function; synthetic events grant no user activation.
//!
//! Page: absent -> loading(epoch) -> ready(epoch) -> revoked (terminal).
//! Action: claimed -> reserved -> dispatched -> completed OR uncertain.
//! Observation failures refuse; after first possible input, failures are uncertain.
//! Each action ID is consumed once. Navigation invalidates every element ref;
//! same-document input revalidates the original document/backend node immediately.
use super::{
    automation_cleanup::{self, Completion, CompletionState, PageCleanup},
    automation_contract::{Action, Identity, Request},
    automation_relay, windows,
};
use ::windows::core::HSTRING;
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    path::PathBuf,
    rc::Rc,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{self, SyncSender},
        Arc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};
use webview2_com::{
    CallDevToolsProtocolMethodCompletedHandler, Microsoft::Web::WebView2::Win32::*,
};

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Control {
    Reference,
    Prepare { action_id: String },
    Perform { action_id: String },
    Cancel { action_id: String },
    RevokeGrant { grant_id: String },
    Takeover { instance_id: String },
    Reset,
}
enum Page {
    Loading(u64),
    Ready(u64),
    Revoked,
}
#[derive(Clone)]
struct Element {
    backend: i64,
    document: i64,
    frame: String,
}
struct Snapshot {
    id: String,
    refs: BTreeMap<String, Element>,
}
enum Visibility {
    Unshown,
    Shown,
    Occluded,
}
struct Pane {
    identity: Identity,
    authority: super::automation_contract::Authority,
    scope: String,
    root: RefCell<Option<PathBuf>>,
    page: RefCell<Page>,
    visibility: RefCell<Visibility>,
    snapshot: RefCell<Option<Snapshot>>,
    sequence: Cell<u64>,
    active: RefCell<Option<Rc<Operation>>>,
    cleanup_operation_id: String,
    cleanup: RefCell<Option<PageCleanup>>,
    completion: Arc<Completion>,
    disposal: Cell<Disposal>,
    app: Option<tauri::AppHandle>,
    denied_navigation: Cell<u64>,
}
#[derive(Clone, Copy)]
enum Disposal {
    Open,
    Pending,
    Settled,
}
enum Claim {
    Prepared(Request),
    Consumed,
}
thread_local! {
    static CLAIMS:RefCell<BTreeMap<String,Claim>>=const{RefCell::new(BTreeMap::new())};
    static PANES:RefCell<BTreeMap<String,Rc<Pane>>>=const{RefCell::new(BTreeMap::new())};
}
static NONCE: AtomicU64 = AtomicU64::new(1);
#[cfg(debug_assertions)]
thread_local! {static FIXTURE_ATOMIC_DELAY:Cell<u64>=const{Cell::new(0)};}
fn pane(id: &str) -> Option<Rc<Pane>> {
    PANES.with(|p| p.borrow().get(id).cloned())
}
fn document(identity: &Identity, epoch: u64) -> String {
    format!(
        "d-{}-{epoch}",
        identity.instance_id.chars().take(100).collect::<String>()
    )
}
fn epoch(p: &Pane) -> Option<u64> {
    match *p.page.borrow() {
        Page::Ready(n) => Some(n),
        _ => None,
    }
}
fn store(request: Request, app: Option<tauri::AppHandle>) -> Result<Value, String> {
    request
        .validate(now())
        .map_err(|e| format!("Stale private claim: {e:?}"))?;
    CLAIMS.with(|c| -> Result<(), String> {
        if c.borrow().len() >= 256 || c.borrow().contains_key(&request.action_id) {
            return Err("Action already consumed or controller capacity exhausted".into());
        }
        Ok(())
    })?;
    let scope = if matches!(request.action, Action::Open { .. }) {
        if pane(&request.identity.instance_id).is_some() {
            return Err("Automation instance already exists".into());
        }
        let scope = format!(
            "automation-{}-{}-{}",
            std::process::id(),
            now(),
            NONCE.fetch_add(1, Ordering::Relaxed)
        );
        PANES.with(|p| {
            p.borrow_mut().insert(
                request.identity.instance_id.clone(),
                Rc::new(Pane {
                    identity: request.identity.clone(),
                    authority: request.authority.clone(),
                    scope: scope.clone(),
                    root: RefCell::new(None),
                    page: RefCell::new(Page::Loading(0)),
                    visibility: RefCell::new(Visibility::Unshown),
                    snapshot: RefCell::new(None),
                    sequence: Cell::new(0),
                    active: RefCell::new(None),
                    cleanup_operation_id: request.cleanup_operation_id.clone(),
                    cleanup: RefCell::new(None),
                    completion: Completion::new(),
                    disposal: Cell::new(Disposal::Open),
                    app,
                    denied_navigation: Cell::new(0),
                }),
            )
        });
        scope
    } else {
        let p = pane(&request.identity.instance_id).ok_or("Automation instance unavailable")?;
        if p.identity != request.identity
            || p.authority != request.authority
            || p.cleanup_operation_id != request.cleanup_operation_id
        {
            return Err("Automation identity/authority changed".into());
        }
        p.scope.clone()
    };
    let metadata = json!({"identity":request.identity,"action_id":request.action_id,"action":request.action,"scope_key":scope,"deadline_at":request.deadline_at});
    CLAIMS.with(|c| {
        c.borrow_mut()
            .insert(request.action_id.clone(), Claim::Prepared(request))
    });
    Ok(metadata)
}
pub(super) fn profile(
    instance: &str,
    action_id: &str,
    scope: &str,
    pane_id: &str,
    url: &str,
    base: PathBuf,
) -> Result<PathBuf, String> {
    let p = pane(instance).ok_or("Automation claim missing")?;
    let valid=CLAIMS.with(|c|matches!(c.borrow().get(action_id),Some(Claim::Prepared(r)) if r.identity==p.identity && r.deadline_at>now() && matches!(&r.action,Action::Open{url:target} if target==url)));
    if !valid
        || p.scope != scope
        || p.identity.pane_id != pane_id
        || now() >= p.identity.expires_at
        || p.root.borrow().is_some()
        || matches!(*p.page.borrow(), Page::Revoked)
    {
        return Err("Fresh automation allocation refused".into());
    }
    let parent = base.join("browser-automation");
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let root = parent.join(&p.scope);
    std::fs::create_dir(&root).map_err(|e| e.to_string())?;
    *p.root.borrow_mut() = Some(root.clone());
    Ok(root)
}
pub(super) fn allows(instance: &str, url: &str) -> bool {
    pane(instance).is_none_or(|p| {
        let allowed = !matches!(*p.page.borrow(), Page::Revoked)
            && now() < p.identity.expires_at
            && p.authority.navigation.allows(url, now());
        if !allowed {
            p.denied_navigation
                .set(p.denied_navigation.get().saturating_add(1));
        }
        allowed
    })
}
pub(super) fn visibility(instance: &str, shown: bool) {
    if let Some(p) = pane(instance) {
        let revoke = matches!(*p.visibility.borrow(), Visibility::Shown) && !shown;
        *p.visibility.borrow_mut() = if shown {
            Visibility::Shown
        } else if revoke {
            Visibility::Occluded
        } else {
            Visibility::Unshown
        };
        if revoke {
            revoke_pane(&p);
        }
        maybe_ready(&p);
    }
}
pub(super) fn navigating(instance: &str) {
    if let Some(p) = pane(instance) {
        let next = match *p.page.borrow() {
            Page::Loading(n) | Page::Ready(n) => {
                n.checked_add(1).filter(|n| *n <= 9_007_199_254_740_991)
            }
            Page::Revoked => None,
        };
        *p.snapshot.borrow_mut() = None;
        if let Some(n) = next {
            *p.page.borrow_mut() = Page::Loading(n);
        } else {
            revoke_pane(&p);
        }
        let active = p.active.borrow().clone();
        if let Some(op) = active {
            if !matches!(
                op.request.action,
                Action::Open { .. } | Action::Navigate { .. }
            ) {
                op.fail("stale_page");
            }
        }
    }
}
pub(super) fn ready(instance: &str, success: bool) {
    if let Some(p) = pane(instance) {
        let n = match *p.page.borrow() {
            Page::Loading(n) => Some(n),
            _ => None,
        };
        if success {
            if let Some(n) = n {
                *p.page.borrow_mut() = Page::Ready(n);
            }
        } else {
            revoke_pane(&p);
        }
        maybe_ready(&p);
    }
}
pub(super) fn navigation_blocked(instance: &str) {
    if let Some(p) = pane(instance) {
        *p.snapshot.borrow_mut() = None;
        let active = p.active.borrow().clone();
        if let Some(op) = active {
            op.fail("unsupported_target");
        }
    }
}
fn maybe_ready(p: &Rc<Pane>) {
    let op = p.active.borrow().clone();
    if let Some(op) = op {
        if matches!(
            op.request.action,
            Action::Open { .. } | Action::Navigate { .. }
        ) && epoch(p).is_some()
            && matches!(*p.visibility.borrow(), Visibility::Shown)
        {
            if let Err(code) = op.check() {
                op.fail(code);
                return;
            }
            if let Ok((url, title)) = windows::automation_location(&p.identity.instance_id) {
                if p.authority.navigation.allows(&url, now()) {
                    let receipt = json!({"kind":"opened","page_epoch":epoch(p).unwrap(),"document_id":document(&p.identity,epoch(p).unwrap()),"url":url,"title":bounded(&title,2000)});
                    op.finish(receipt, None);
                } else {
                    op.fail("unsupported_target");
                }
            }
        }
    }
}
fn revoke_pane(p: &Rc<Pane>) {
    *p.page.borrow_mut() = Page::Revoked;
    *p.snapshot.borrow_mut() = None;
    let op = p.active.borrow_mut().take();
    if let Some(op) = op {
        op.interrupt();
        op.fail("lease_revoked");
    }
}
pub(super) fn revoke(instance: &str) {
    if let Some(p) = pane(instance) {
        revoke_pane(&p);
    }
}
pub(super) fn cancel(action: &str) {
    let instance = CLAIMS.with(|c| match c.borrow().get(action) {
        Some(Claim::Prepared(r)) => Some(r.identity.instance_id.clone()),
        _ => None,
    });
    let all = PANES.with(|p| p.borrow().values().cloned().collect::<Vec<_>>());
    for p in all {
        if instance.as_deref() == Some(&p.identity.instance_id)
            || p.active
                .borrow()
                .as_ref()
                .is_some_and(|op| op.request.action_id == action)
        {
            revoke_pane(&p);
        }
    }
}
pub(super) fn reset() {
    let all = PANES.with(|p| p.borrow().values().cloned().collect::<Vec<_>>());
    for p in all {
        revoke_pane(&p);
    }
}
pub(super) fn retain(instance: &str, view: &wry::WebView,proof:super::automation_profile::BrowserViewAttestation) -> Result<(), String> {
    if let Some(p) = pane(instance) {
        #[cfg(debug_assertions)]
        let evidence=super::automation_evidence::AutomationEvidence::ProfileVerified {
            instance_id:instance.to_owned(),user_data_folder:proof.user_data_folder.clone(),process:proof.process.clone(),
        };
        *p.cleanup.borrow_mut() = Some(PageCleanup::retain(view,proof)?);
        #[cfg(debug_assertions)]
        super::automation_evidence::observe(evidence);
    }
    Ok(())
}
pub(super) fn closing(instance: &str, success: bool) {
    if let Some(p) = pane(instance) {
        if let Some(cleanup) = p.cleanup.borrow().as_ref() {
            cleanup.closed(success);
        }
    }
}
fn page_release(p: &Pane) -> Value {
    let fixture = match &p.authority.navigation {
        super::automation_contract::Navigation::OwnedLocalFixture {
            fixture_grant_id,
            listener_identity,
            listener_generation,
            ..
        } => {
            json!({"fixture_grant_id":fixture_grant_id,"listener_identity":listener_identity,"listener_generation":listener_generation})
        }
        _ => Value::Null,
    };
    json!({"identity":p.identity,"cleanup_operation_id":p.cleanup_operation_id,"fixture":fixture,"kind":"cleanup_unconfirmed"})
}
pub(super) fn cleanup_completed(
    instance: &str,
    completion: Arc<Completion>,
    native_closed: bool,
    published: bool,
) {
    if let Some(p) = pane(instance) {
        if native_closed {
            let resource = p.cleanup.borrow_mut().take();
            drop(resource);
        }
        p.disposal.set(Disposal::Settled);
    }
    if published && native_closed {
        PANES.with(|p| p.borrow_mut().remove(instance));
    }
    completion.finish(native_closed, published);
}
pub(super) fn disposed(instance: &str) {
    if let Some(p) = pane(instance) {
        revoke_pane(&p);
        if matches!(p.disposal.get(), Disposal::Pending) {
            return;
        }
        let proven = matches!(
            p.completion.wait(Instant::now()),
            CompletionState::Finished {
                native_closed: true,
                ..
            }
        );
        p.disposal.set(Disposal::Pending);
        p.completion.begin();
        let Some(app) = p.app.clone() else {
            p.completion.finish(false, false);
            return;
        };
        let root = p.root.borrow().clone();
        let receipt = page_release(&p);
        let relay = automation_relay::relay().ok();
        if let (Some(cleanup), Some(root)) = (p.cleanup.borrow().as_ref(), root.clone()) {
            cleanup.start(
                root,
                receipt,
                relay,
                p.completion.clone(),
                app,
                p.identity.instance_id.clone(),
            );
        } else {
            automation_cleanup::without_collection(
                receipt,
                root.is_none() || proven,
                relay,
                p.completion.clone(),
                app,
                p.identity.instance_id.clone(),
            );
        }
    }
}

struct Completed {
    receipt: Value,
    png: Option<super::automation_capture::CaptureBytes>,
}
enum Phase {
    Reserved,
    Dispatched,
    Done,
}
#[derive(Clone, Copy)]
enum AuthoritySource {
    RetainedParent,
    #[cfg(debug_assertions)]
    #[allow(dead_code)]
    OwnedFixture,
}
struct Operation {
    request: Request,
    pane: Rc<Pane>,
    core: ICoreWebView2,
    deadline: Instant,
    phase: RefCell<Phase>,
    tx: RefCell<Option<SyncSender<Completed>>>,
    page_epoch: Cell<u64>,
    selected: RefCell<Option<Element>>,
    ax: RefCell<Vec<Value>>,
    app: tauri::AppHandle,
    source: AuthoritySource,
    object_group: String,
    context: Cell<i64>,
    object: RefCell<Option<String>>,
}
impl Operation {
    fn check(&self) -> Result<(), &'static str> {
        if matches!(*self.phase.borrow(), Phase::Done) {
            return Err("cancelled_before_dispatch");
        }
        if Instant::now() >= self.deadline || now() >= self.request.identity.expires_at {
            return Err("expired");
        }
        if matches!(*self.pane.page.borrow(), Page::Revoked) {
            return Err("lease_revoked");
        }
        if !matches!(
            self.request.action,
            Action::Open { .. } | Action::Navigate { .. }
        ) && epoch(&self.pane) != Some(self.page_epoch.get())
        {
            return Err("stale_page");
        }
        Ok(())
    }
    fn finish(&self, mut body: Value, png: Option<super::automation_capture::CaptureBytes>) {
        if matches!(*self.phase.borrow(), Phase::Done) {
            return;
        }
        *self.phase.borrow_mut() = Phase::Done;
        body["identity"] = json!(self.request.identity);
        body["action_id"] = json!(self.request.action_id);
        self.pane.active.borrow_mut().take();
        self.release_objects();
        if let Some(tx) = self.tx.borrow_mut().take() {
            let _ = tx.send(Completed { receipt: body, png });
        }
    }
    fn release_objects(&self) {
        unsafe {
            let _ = self.core.CallDevToolsProtocolMethod(
                &HSTRING::from("Runtime.releaseObjectGroup"),
                &HSTRING::from(json!({"objectGroup":self.object_group}).to_string()),
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
            );
        }
    }
    fn interrupt(&self) {
        if matches!(*self.phase.borrow(), Phase::Dispatched) && self.object.borrow().is_some() {
            // Cancel only the already-dispatched operation in this exclusive
            // page. This cannot undo prior effects and never produces success.
            unsafe {
                let _ = self.core.CallDevToolsProtocolMethod(
                    &HSTRING::from("Runtime.terminateExecution"),
                    &HSTRING::from("{}"),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
                );
            }
        }
    }
    fn fail(&self, code: &str) {
        if matches!(*self.phase.borrow(), Phase::Dispatched) {
            self.finish(
                json!({"kind":"uncertain","code":"mutation_outcome_unknown"}),
                None,
            );
        } else {
            let mut receipt = json!({"kind":"refused","code":code});
            if code == "stale_page" {
                if let Some(n) = epoch(&self.pane) {
                    receipt["current_page"] =
                        json!({"page_epoch":n,"document_id":document(&self.pane.identity,n)});
                }
            }
            self.finish(receipt, None);
        }
    }
    fn acted(&self) {
        if let Err(code) = self.check() {
            self.fail(code);
            return;
        }
        if let Some(n) = epoch(&self.pane) {
            self.finish(json!({"kind":"acted","page_epoch":n,"document_id":document(&self.pane.identity,n)}),None);
        } else {
            self.fail("stale_page");
        }
    }
}
#[derive(Clone, Copy)]
enum Step {
    Ax,
    SnapshotDocument,
    InputDocument,
    World,
    Resolve,
    Atomic,
    Capture,
}
fn call(op: Rc<Operation>, step: Step) -> Result<(), String> {
    let delay = 0;
    #[cfg(debug_assertions)]
    let delay =
        if matches!(step, Step::Atomic) && matches!(op.source, AuthoritySource::OwnedFixture) {
            FIXTURE_ATOMIC_DELAY.with(|n| n.replace(0))
        } else {
            delay
        };
    if matches!(step, Step::Atomic)
        && (matches!(op.source, AuthoritySource::RetainedParent) || delay > 0)
    {
        op.check().map_err(str::to_string)?;
        let relay = match op.source {
            AuthoritySource::RetainedParent => Some(automation_relay::relay()?),
            #[cfg(debug_assertions)]
            AuthoritySource::OwnedFixture => None,
        };
        let app = op.app.clone();
        let reference = op.request.reference();
        let instance = op.request.identity.instance_id.clone();
        let action = op.request.action_id.clone();
        let deadline = op.deadline;
        std::thread::spawn(move || {
            if delay > 0 {
                std::thread::sleep(Duration::from_millis(delay));
            }
            let live =
                relay.is_none_or(|relay| relay.assert(&reference, deadline).unwrap_or(false));
            let _ = app.run_on_main_thread(move || {
                if let Some(p) = pane(&instance) {
                    let active = p.active.borrow().clone();
                    if let Some(active) = active {
                        if active.request.action_id != action {
                            return;
                        }
                        if !live {
                            revoke_pane(&p);
                            return;
                        }
                        if let Err(code) = call_attested(active.clone(), step) {
                            active.fail(if code == "stale_page" {
                                "stale_page"
                            } else {
                                "unsupported_target"
                            });
                        }
                    }
                }
            });
        });
        return Ok(());
    }
    call_attested(op, step)
}
fn call_attested(op: Rc<Operation>, step: Step) -> Result<(), String> {
    op.check().map_err(str::to_string)?;
    let selected = op.selected.borrow().clone();
    let backend = selected.as_ref().map(|e| e.backend).unwrap_or(0);
    let (method, params) = match step {
        Step::Ax => ("Accessibility.getFullAXTree", json!({"depth":12})),
        Step::SnapshotDocument | Step::InputDocument => {
            ("DOMSnapshot.captureSnapshot", json!({"computedStyles":[]}))
        }
        Step::World => {
            let selected = selected.as_ref().ok_or("stale_element")?;
            (
                "Page.createIsolatedWorld",
                json!({"frameId":selected.frame,"worldName":format!("browser-native-{}",op.pane.scope),"grantUniveralAccess":false}),
            )
        }
        Step::Resolve => (
            "DOM.resolveNode",
            json!({"backendNodeId":backend,"executionContextId":op.context.get(),"objectGroup":op.object_group}),
        ),
        Step::Atomic => {
            let native_interior =
                windows::automation_input_bounds(&op.request.identity.instance_id)?;
            let object = op.object.borrow().clone().ok_or("stale_element")?;
            let (kind, text) = match &op.request.action {
                Action::Type { text, .. } => ("type", text.as_str()),
                Action::Click { .. } => ("click", ""),
                _ => return Err("unsupported_target".into()),
            };
            // null: any public http(s) origin (the page script then checks only the scheme)
            let origins = match &op.pane.authority.navigation {
                super::automation_contract::Navigation::ApprovedOrigins { origins } => {
                    Some(origins.clone())
                }
                super::automation_contract::Navigation::AnyPublic => None,
                super::automation_contract::Navigation::OwnedLocalFixture { origin, .. } => {
                    Some(vec![origin.clone()])
                }
            };
            (
                "Runtime.callFunctionOn",
                json!({"objectId":object,"functionDeclaration":include_str!("automation_dom.js"),"arguments":[{"value":kind},{"value":text},{"value":origins},{"value":op.request.deadline_at},{"value":native_interior}],"returnByValue":true,"awaitPromise":false,"userGesture":false,"objectGroup":op.object_group}),
            )
        }
        Step::Capture => (
            "Page.captureScreenshot",
            json!({"format":"png","captureBeyondViewport":false}),
        ),
    };
    // One fixed node-bound synchronous DOM operation may run reentrant handlers.
    op.check().map_err(str::to_string)?;
    if matches!(step, Step::Atomic) {
        *op.phase.borrow_mut() = Phase::Dispatched;
        *op.pane.snapshot.borrow_mut() = None;
    }
    let owner = op.clone();
    unsafe {
        op.core
            .CallDevToolsProtocolMethod(
                &HSTRING::from(method),
                &HSTRING::from(params.to_string()),
                &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, output| {
                        let result = (|| -> Result<(), String> {
                            status.map_err(|e| e.to_string())?;
                            owner.check().map_err(str::to_string)?;
                            let ceiling = if matches!(step, Step::Capture) {
                                24 * 1024 * 1024
                            } else {
                                1024 * 1024
                            };
                            if output.len() > ceiling {
                                return Err("unsupported_target".into());
                            }
                            let value: Value =
                                serde_json::from_str(&output).map_err(|_| "unsupported_target")?;
                            advance(owner.clone(), step, value)
                        })();
                        if let Err(code) = result {
                            owner.release_objects();
                            owner.fail(
                                if matches!(
                                    code.as_str(),
                                    "stale_page"
                                        | "stale_element"
                                        | "stale_snapshot"
                                        | "lease_revoked"
                                        | "expired"
                                ) {
                                    &code
                                } else {
                                    "unsupported_target"
                                },
                            );
                        }
                        Ok(())
                    },
                )),
            )
            .map_err(|e| e.to_string())
    }
}
fn bounded(text: &str, limit: usize) -> String {
    let mut count = 0;
    text.chars()
        .take_while(|c| {
            count += c.len_utf16();
            count <= limit
        })
        .collect()
}
fn next_id(p: &Pane, prefix: &str) -> String {
    let n = p.sequence.get() + 1;
    p.sequence.set(n);
    format!("{prefix}-{n}")
}
fn advance(op: Rc<Operation>, step: Step, value: Value) -> Result<(), String> {
    let bad = || "unsupported_target".to_string();
    match step {
        Step::Ax => {
            let nodes = value["nodes"].as_array().ok_or_else(bad)?;
            if nodes.len() > 5000 {
                return Err(bad());
            }
            *op.ax.borrow_mut() = nodes.clone();
            call(op, Step::SnapshotDocument)
        }
        Step::SnapshotDocument | Step::InputDocument => {
            let d = value["documents"]
                .as_array()
                .and_then(|d| d.first())
                .ok_or_else(bad)?;
            let strings = value["strings"].as_array().ok_or_else(bad)?;
            let string = |key: &str| {
                d[key]
                    .as_u64()
                    .and_then(|n| strings.get(n as usize))
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            let url = string("documentURL").ok_or_else(bad)?;
            if !op.pane.authority.navigation.allows(&url, now()) {
                return Err("stale_page".into());
            }
            let frame = string("frameId").ok_or_else(bad)?;
            let connected = d["nodes"]["backendNodeId"].as_array().ok_or_else(bad)?;
            let root = connected.first().and_then(Value::as_i64).ok_or_else(bad)?;
            if connected.len() > 50000 {
                return Err(bad());
            }
            if matches!(step, Step::InputDocument) {
                let selected = op.selected.borrow().clone().ok_or_else(bad)?;
                if selected.document != root
                    || selected.frame != frame
                    || !connected
                        .iter()
                        .any(|id| id.as_i64() == Some(selected.backend))
                {
                    return Err("stale_element".into());
                }
                return call(op, Step::World);
            }
            let Action::Snapshot {
                max_nodes,
                max_text_chars,
                ..
            } = op.request.action
            else {
                unreachable!()
            };
            let mut chars = 0;
            let mut nodes = Vec::new();
            let mut refs = BTreeMap::new();
            let mut truncated = false;
            for node in op.ax.borrow().iter() {
                if node["ignored"].as_bool() == Some(true) {
                    continue;
                }
                let Some(backend) = node["backendDOMNodeId"].as_i64() else {
                    continue;
                };
                if !connected.iter().any(|id| id.as_i64() == Some(backend)) {
                    continue;
                }
                if node
                    .get("frameId")
                    .and_then(Value::as_str)
                    .is_some_and(|id| id != frame)
                {
                    continue;
                }
                let role = bounded(node["role"]["value"].as_str().unwrap_or("generic"), 64);
                let name = bounded(node["name"]["value"].as_str().unwrap_or(""), 2000);
                let text_chars = name.encode_utf16().count() + role.encode_utf16().count();
                if nodes.len() >= max_nodes as usize || chars + text_chars > max_text_chars as usize
                {
                    truncated = true;
                    break;
                }
                chars += text_chars;
                let element_ref = next_id(&op.pane, "e");
                refs.insert(
                    element_ref.clone(),
                    Element {
                        backend,
                        document: root,
                        frame: frame.clone(),
                    },
                );
                nodes.push(json!({"element_ref":element_ref,"role":role,"name":name}));
            }
            let id = next_id(&op.pane, "s");
            *op.pane.snapshot.borrow_mut() = Some(Snapshot {
                id: id.clone(),
                refs,
            });
            op.finish(json!({"kind":"snapshot","page_epoch":op.page_epoch.get(),"document_id":document(&op.pane.identity,op.page_epoch.get()),"snapshot_id":id,"nodes":nodes,"truncated":truncated}),None);
            Ok(())
        }
        Step::World => {
            let context = value["executionContextId"]
                .as_i64()
                .filter(|n| *n > 0)
                .ok_or_else(bad)?;
            op.context.set(context);
            call(op, Step::Resolve)
        }
        Step::Resolve => {
            let object = value["object"]["objectId"]
                .as_str()
                .filter(|id| !id.is_empty() && id.len() <= 4096)
                .ok_or_else(bad)?;
            *op.object.borrow_mut() = Some(object.into());
            call(op, Step::Atomic)
        }
        Step::Atomic => {
            if value.get("exceptionDetails").is_some() {
                op.fail("unsupported_target");
                return Ok(());
            }
            let outcome = &value["result"]["value"];
            match outcome["status"].as_str() {
                Some("acted") if outcome["mutated"] == true => op.acted(),
                Some("refused") if outcome["mutated"] == false => {
                    let code = match outcome["code"].as_str() {
                        Some("stale_element") => "stale_element",
                        Some("expired") => "expired",
                        _ => "unsupported_target",
                    };
                    op.finish(json!({"kind":"refused","code":code}), None);
                }
                _ => op.fail("unsupported_target"),
            }
            Ok(())
        }
        Step::Capture => {
            let encoded = value["data"].as_str().ok_or_else(bad)?;
            if encoded.len() > 22_369_624 {
                return Err(bad());
            }
            let png = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| bad())?;
            if png.len() > automation_relay::CAPTURE_MAX_BYTES
                || png.len() < 24
                || &png[..8] != b"\x89PNG\r\n\x1a\n"
            {
                return Err(bad());
            }
            let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
            let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
            if width == 0
                || height == 0
                || width > 8192
                || height > 8192
                || u64::from(width) * u64::from(height) > 16_777_216
            {
                return Err(bad());
            }
            let artifact_id = format!(
                "browser-{}-{}",
                std::process::id(),
                NONCE.fetch_add(1, Ordering::Relaxed)
            );
            let capture=super::automation_capture::CaptureBytes::retain(&op.request,&artifact_id,png)?;
            op.finish(json!({"kind":"screenshot","page_epoch":op.page_epoch.get(),"document_id":document(&op.pane.identity,op.page_epoch.get()),"capture":{"artifact_id":artifact_id,"sha256":"pending","bytes":capture.bytes().len(),"width":width,"height":height,"media_type":"image/png"}}),Some(capture));
            Ok(())
        }
    }
}
fn begin(
    action_id: &str,
    deadline: Instant,
    tx: SyncSender<Completed>,
    app: tauri::AppHandle,
    source: AuthoritySource,
) -> Result<(), String> {
    let request =
        CLAIMS.with(
            |c| match c.borrow_mut().insert(action_id.into(), Claim::Consumed) {
                Some(Claim::Prepared(r)) => Ok(r),
                _ => Err("Missing or consumed action"),
            },
        )?;
    let p = pane(&request.identity.instance_id).ok_or("Automation pane unavailable")?;
    if p.identity != request.identity {
        return Err("Automation identity mismatch".into());
    }
    let core = windows::automation_core(&p.identity.instance_id)?;
    let op = Rc::new(Operation {
        request,
        pane: p.clone(),
        core,
        deadline,
        phase: RefCell::new(Phase::Reserved),
        tx: RefCell::new(Some(tx)),
        page_epoch: Cell::new(epoch(&p).unwrap_or(0)),
        selected: RefCell::new(None),
        ax: RefCell::new(Vec::new()),
        app,
        source,
        object_group: format!(
            "browser-native-{}-{}",
            std::process::id(),
            NONCE.fetch_add(1, Ordering::Relaxed)
        ),
        context: Cell::new(0),
        object: RefCell::new(None),
    });
    let prior = p.active.borrow().clone();
    if prior.is_some_and(|old| !matches!(*old.phase.borrow(), Phase::Done)) {
        op.fail("authority_unavailable");
        return Ok(());
    }
    *p.active.borrow_mut() = Some(op.clone());
    if let Err(code) = op.check() {
        op.fail(code);
        return Ok(());
    }
    let action = op.request.action.clone();
    if !matches!(action, Action::Open { .. }) {
        let expected = match action {
            Action::Navigate {
                expected_page_epoch,
                ..
            }
            | Action::Snapshot {
                expected_page_epoch,
                ..
            }
            | Action::Click {
                expected_page_epoch,
                ..
            }
            | Action::Type {
                expected_page_epoch,
                ..
            }
            | Action::Screenshot {
                expected_page_epoch,
                ..
            }
            | Action::Close {
                expected_page_epoch,
            } => expected_page_epoch,
            _ => 0,
        };
        if epoch(&p) != Some(expected) {
            op.fail("stale_page");
            return Ok(());
        }
        let doc = match &action {
            Action::Click { document_id, .. }
            | Action::Type { document_id, .. }
            | Action::Screenshot { document_id, .. } => Some(document_id),
            _ => None,
        };
        if doc.is_some_and(|id| *id != document(&p.identity, expected)) {
            op.fail("stale_page");
            return Ok(());
        }
    }
    let result = match action {
        Action::Open { .. } => {
            maybe_ready(&p);
            Ok(())
        }
        Action::Navigate { url, .. } => {
            *op.phase.borrow_mut() = Phase::Dispatched;
            unsafe {
                op.core
                    .Navigate(&HSTRING::from(url))
                    .map_err(|e| e.to_string())
            }
        }
        Action::Snapshot { .. } => call(op.clone(), Step::Ax),
        Action::Click {
            snapshot_id,
            element_ref,
            ..
        }
        | Action::Type {
            snapshot_id,
            element_ref,
            ..
        } => {
            let selected = {
                let snapshot = p.snapshot.borrow();
                snapshot
                    .as_ref()
                    .filter(|s| s.id == snapshot_id)
                    .and_then(|s| s.refs.get(&element_ref))
                    .cloned()
            };
            if let Some(selected) = selected {
                *op.selected.borrow_mut() = Some(selected);
                call(op.clone(), Step::InputDocument)
            } else {
                Err("stale_snapshot".into())
            }
        }
        Action::Screenshot { .. } => call(op.clone(), Step::Capture),
        Action::Close { .. } => {
            p.active.borrow_mut().take();
            *op.phase.borrow_mut() = Phase::Dispatched;
            let result = windows::automation_close(&p.identity.instance_id);
            if result.is_ok() {
                op.finish(json!({"kind":"closed"}), None);
            }
            result
        }
    };
    if let Err(code) = result {
        op.fail(if code == "stale_snapshot" {
            "stale_snapshot"
        } else {
            "unsupported_target"
        });
    }
    Ok(())
}
async fn ui<T: Send + 'static>(
    window: &WebviewWindow,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    app_ui(window.app_handle(), f).await
}
async fn app_ui<T: Send + 'static>(
    app: &tauri::AppHandle,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|e| e.to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug)]
#[allow(dead_code)]
pub(crate) enum BrowserPageDrain {
    Closed { pages: usize },
    CleanupUnconfirmed { pages: usize, remaining: usize },
}
async fn close_set(
    app: &tauri::AppHandle,
    deadline: Instant,
) -> Result<Vec<Arc<Completion>>, String> {
    if Instant::now() >= deadline {
        return Err("Browser cleanup deadline expired".into());
    }
    app_ui(app, move || {
        if Instant::now() >= deadline {
            return Err("Browser cleanup deadline expired".into());
        }
        let all = PANES.with(|p| p.borrow().values().cloned().collect::<Vec<_>>());
        for p in &all {
            let _ = windows::automation_close(&p.identity.instance_id);
        }
        Ok(all.iter().map(|p| p.completion.clone()).collect::<Vec<_>>())
    })
    .await
}
/// Native-parent-only drain; no shell/JS receipt or completion input exists.
pub(crate) async fn close_automation(
    app: &tauri::AppHandle,
    deadline: Instant,
) -> Result<BrowserPageDrain, String> {
    let completions = close_set(app, deadline).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let pages = completions.len();
        let remaining = completions
            .iter()
            .filter(|c| {
                !matches!(
                    c.wait(deadline),
                    CompletionState::Finished {
                        native_closed: true,
                        published: true
                    }
                )
            })
            .count();
        let remaining_captures=super::automation_capture::drain(deadline);
        let remaining=remaining+remaining_captures;
        Ok(if remaining == 0 {
            BrowserPageDrain::Closed { pages }
        } else {
            BrowserPageDrain::CleanupUnconfirmed { pages, remaining }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) async fn fixture_cleanup(
    app: &tauri::AppHandle,
    deadline: Instant,
) -> Result<Value, String> {
    let completions = close_set(app, deadline).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let pages = completions.len();
        let mut native = 0;
        let mut published = 0;
        for c in completions {
            if let CompletionState::Finished {
                native_closed,
                published: ack,
            } = c.wait(deadline)
            {
                if native_closed {
                    native += 1;
                }
                if ack {
                    published += 1;
                }
            }
        }
        Ok(json!({"pages":pages,"nativeClosed":native,"parentAcknowledged":published}))
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(super) async fn control(window: WebviewWindow, value: Value) -> Result<Value, String> {
    let operation: Control =
        serde_json::from_value(value).map_err(|_| "Invalid native browser operation")?;
    if let Control::Takeover { instance_id } = operation {
        return ui(&window, move || {
            revoke(&instance_id);
            Ok(Value::Null)
        })
        .await;
    }
    if let Control::RevokeGrant { grant_id } = operation {
        return ui(&window, move || {
            let all = PANES.with(|p| {
                p.borrow()
                    .values()
                    .filter(|p| p.identity.grant_id == grant_id)
                    .cloned()
                    .collect::<Vec<_>>()
            });
            for p in all {
                revoke_pane(&p);
            }
            Ok(Value::Null)
        })
        .await;
    }
    if let Control::Cancel { action_id } = operation {
        return ui(&window, move || {
            cancel(&action_id);
            Ok(Value::Null)
        })
        .await;
    }
    if matches!(operation, Control::Reset) {
        return ui(&window, move || {
            reset();
            Ok(Value::Null)
        })
        .await;
    }
    let relay = automation_relay::relay()?;
    let relay_deadline = Instant::now() + Duration::from_secs(5);
    let r = relay.clone();
    let reference = tauri::async_runtime::spawn_blocking(move || r.reference(relay_deadline))
        .await
        .map_err(|e| e.to_string())??
        .ok_or("Native browser controller unavailable")?;
    if !reference.valid() {
        return Err("Invalid native controller reference".into());
    }
    if matches!(operation, Control::Reference) {
        return serde_json::to_value(reference).map_err(|e| e.to_string());
    }
    match operation {
        Control::Prepare { action_id } => {
            if action_id.is_empty() || action_id.len() > 256 {
                return Err("Invalid action ID".into());
            }
            let r = relay.clone();
            let reference = reference.clone();
            let request =
                tauri::async_runtime::spawn_blocking(move || -> Result<Request, String> {
                    if !r.assert(&reference, relay_deadline)? {
                        return Err("Native controller revoked".into());
                    }
                    let value = r
                        .claim(&reference, &action_id, relay_deadline)?
                        .ok_or("No current native browser claim")?;
                    let request = Request::parse(value, now())
                        .map_err(|e| format!("Invalid private claim: {e:?}"))?;
                    if request.reference() != reference {
                        return Err("Private claim controller mismatch".into());
                    }
                    Ok(request)
                })
                .await
                .map_err(|e| e.to_string())??;
            let app = window.app_handle().clone();
            ui(&window, move || store(request, Some(app))).await
        }
        Control::Perform { action_id } => {
            let id = action_id.clone();
            let request = ui(&window, move || {
                CLAIMS.with(|c| match c.borrow().get(&id) {
                    Some(Claim::Prepared(r)) => Ok(r.clone()),
                    _ => Err("Missing or consumed browser action".into()),
                })
            })
            .await?;
            if request.reference() != reference {
                return Err("Native controller rotated".into());
            }
            let remaining = request.deadline_at.saturating_sub(now()).min(30_000);
            let deadline = Instant::now() + Duration::from_millis(remaining);
            let r = relay.clone();
            let rf = reference.clone();
            if !tauri::async_runtime::spawn_blocking(move || r.assert(&rf, deadline))
                .await
                .map_err(|e| e.to_string())??
            {
                return Err("Native controller no longer live".into());
            }
            let (tx, rx) = mpsc::sync_channel(1);
            let id = action_id.clone();
            let app = window.app_handle().clone();
            ui(&window, move || {
                begin(&id, deadline, tx, app, AuthoritySource::RetainedParent)
            })
            .await?;
            let (completed, rx) = tauri::async_runtime::spawn_blocking(move || {
                let result = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()));
                (result, rx)
            })
            .await
            .map_err(|e| e.to_string())?;
            let mut completed = match completed {
                Ok(c) => c,
                Err(_) => {
                    let id = action_id.clone();
                    ui(&window, move || {
                        cancel(&id);
                        Ok(())
                    })
                    .await?;
                    rx.try_recv().unwrap_or_else(|_|Completed {
                        receipt: json!({"identity":request.identity,"action_id":request.action_id,"kind":"uncertain","code":"mutation_outcome_unknown"}),
                        png: None,
                    })
                }
            };
            // Posting is separate from effects. A failed publication never retries
            // an operation; retained host action state records uncertainty.
            let r = relay.clone();
            tauri::async_runtime::spawn_blocking(move||{
                if let Some(png)=completed.png.take(){
                    completed.receipt["capture"]["sha256"]=json!(r.digest_png(png.bytes(),deadline)?);
                    let artifact=completed.receipt["capture"]["artifact_id"].as_str().ok_or("Missing native capture ID")?.to_string();
                    png.publishing()?;
                    r.receipt(&completed.receipt,deadline)?;
                    let upload=r.capture(&reference,&action_id,&artifact,png.bytes(),deadline);
                    let released=png.release(r.as_ref(),deadline);upload?;released?;
                }else{r.receipt(&completed.receipt,deadline)?;}
                Ok::<Value,String>(completed.receipt)
            }).await.map_err(|e|e.to_string())?
        }
        _ => unreachable!(),
    }
}

/// Fixed owned native fixture only; never registered in the product IPC table.
/// It exercises the same claim store and COM operations, without representing
/// a retained parent or model-driven tool acceptance.
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) async fn fixture_prepare(window: &WebviewWindow, value: Value) -> Result<Value, String> {
    let request = Request::parse(value, now()).map_err(|e| format!("Fixture request: {e:?}"))?;
    let app = window.app_handle().clone();
    ui(window, move || store(request, Some(app))).await
}
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) async fn fixture_atomic_delay(window: &WebviewWindow, ms: u64) -> Result<(), String> {
    if ms > 1000 {
        return Err("Owned fixture delay ceiling".into());
    }
    ui(window, move || {
        FIXTURE_ATOMIC_DELAY.with(|n| n.set(ms));
        Ok(())
    })
    .await
}
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) async fn fixture_denied(
    window: &WebviewWindow,
    instance: String,
) -> Result<u64, String> {
    ui(window, move || {
        pane(&instance)
            .map(|p| p.denied_navigation.get())
            .ok_or("Owned fixture pane unavailable".into())
    })
    .await
}
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) async fn fixture_perform(
    window: &WebviewWindow,
    action_id: String,
) -> Result<(Value, Option<Vec<u8>>), String> {
    let deadline = Instant::now() + Duration::from_secs(8);
    let (tx, rx) = mpsc::sync_channel(1);
    let app = window.app_handle().clone();
    ui(window, move || {
        begin(&action_id, deadline, tx, app, AuthoritySource::OwnedFixture)
    })
    .await?;
    let c = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(deadline.saturating_duration_since(Instant::now()))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    Ok((c.receipt, c.png.map(|png|png.fixture_bytes())))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Request {
        let mut v: Value =
            serde_json::from_str(include_str!("automation-request.fixture.json")).unwrap();
        v["identity"]["expires_at"] = json!(now() + 60000);
        v["deadline_at"] = json!(now() + 5000);
        v["authority"]["navigation"]["expires_at"] = json!(now() + 60000);
        v["action"] = json!({"kind":"open","url":"http://127.0.0.1:49321/"});
        Request::parse(v, now()).unwrap()
    }
    fn clear() {
        CLAIMS.with(|c| c.borrow_mut().clear());
        PANES.with(|p| p.borrow_mut().clear());
    }
    #[test]
    fn automation_owner_consumes_claim_identity_without_accepting_rebinding() {
        clear();
        let r = request();
        let metadata = store(r.clone(), None).unwrap();
        assert!(metadata["scope_key"]
            .as_str()
            .unwrap()
            .starts_with("automation-"));
        assert!(store(r.clone(), None).is_err());
        let mut foreign = r.clone();
        foreign.action_id = "foreign".into();
        foreign.identity.tenant = "another-tenant".into();
        foreign.action = Action::Snapshot {
            expected_page_epoch: 1,
            max_nodes: 20,
            max_text_chars: 1000,
        };
        assert!(store(foreign, None).is_err());
        clear();
    }
    #[test]
    fn automation_owner_initial_hidden_allocation_is_not_a_revocation_but_overlay_is_terminal() {
        clear();
        let r = request();
        store(r.clone(), None).unwrap();
        let p = pane(&r.identity.instance_id).unwrap();
        visibility(&r.identity.instance_id, false);
        assert!(matches!(*p.page.borrow(), Page::Loading(0)));
        navigating(&r.identity.instance_id);
        ready(&r.identity.instance_id, true);
        assert_eq!(epoch(&p), Some(1));
        visibility(&r.identity.instance_id, true);
        visibility(&r.identity.instance_id, false);
        visibility(&r.identity.instance_id, true);
        ready(&r.identity.instance_id, true);
        assert!(matches!(*p.page.borrow(), Page::Revoked));
        clear();
    }
    #[test]
    fn automation_owner_navigation_drops_refs_and_never_resurrects_cancelled_authority() {
        clear();
        let r = request();
        store(r.clone(), None).unwrap();
        let p = pane(&r.identity.instance_id).unwrap();
        p.snapshot.borrow_mut().replace(Snapshot {
            id: "old".into(),
            refs: BTreeMap::new(),
        });
        navigating(&r.identity.instance_id);
        assert!(p.snapshot.borrow().is_none());
        cancel(&r.action_id);
        navigating(&r.identity.instance_id);
        ready(&r.identity.instance_id, true);
        assert!(matches!(*p.page.borrow(), Page::Revoked));
        clear();
    }
    #[test]
    fn automation_owner_bounds_unicode_by_wire_utf16_units() {
        assert_eq!(bounded("a😀b", 3), "a😀");
        assert_eq!(bounded("😀", 1), "");
    }
    #[test]
    fn automation_owner_cleanup_operation_and_listener_generation_cannot_rebind_an_existing_page() {
        for change in ["cleanup", "listener"] {
            clear();
            let r = request();
            store(r.clone(), None).unwrap();
            let mut later = r.clone();
            later.action_id = "later".into();
            later.action = Action::Snapshot {
                expected_page_epoch: 1,
                max_nodes: 20,
                max_text_chars: 1000,
            };
            if change == "cleanup" {
                later.cleanup_operation_id = "another-cleanup".into();
            } else if let super::super::automation_contract::Navigation::OwnedLocalFixture {
                listener_generation,
                ..
            } = &mut later.authority.navigation
            {
                *listener_generation += 1;
            }
            assert!(store(later, None).is_err());
            clear();
        }
    }
}
