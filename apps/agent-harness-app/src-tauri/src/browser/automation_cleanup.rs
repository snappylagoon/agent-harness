//! Exact fresh-UDF browser collection ownership. Controller drop is not an exit
//! receipt: wait for Environment5, retained process birth/handle, then UDF removal.
use super::automation_relay::BrowserRelay;
use crate::supervisor::windows_owner::{process_identity, ProcessIdentity};
use ::windows::{
    core::Interface,
    Win32::{
        Foundation::{HANDLE, WAIT_OBJECT_0},
        System::Threading::{
            WaitForSingleObject,
        },
    },
};
use serde_json::Value;
use std::{
    cell::Cell,
    fs::File,
    os::windows::io::AsRawHandle,
    path::PathBuf,
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};
use webview2_com::{BrowserProcessExitedEventHandler, Microsoft::Web::WebView2::Win32::*};

#[derive(Clone, Copy)]
enum Collection {
    Waiting,
    Exited,
}
#[derive(Clone, Copy)]
pub(super) enum CompletionState {
    Pending,
    Finished {
        native_closed: bool,
        published: bool,
    },
}
pub(super) struct Completion {
    state: Mutex<CompletionState>,
    changed: Condvar,
}
impl Completion {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(CompletionState::Pending),
            changed: Condvar::new(),
        })
    }
    pub(super) fn begin(&self) {
        if let Ok(mut state) = self.state.lock() {
            *state = CompletionState::Pending;
        }
    }
    pub(super) fn finish(&self, native_closed: bool, published: bool) {
        if let Ok(mut state) = self.state.lock() {
            *state = CompletionState::Finished {
                native_closed,
                published,
            };
            self.changed.notify_all();
        }
    }
    pub(super) fn wait(&self, deadline: Instant) -> CompletionState {
        let Ok(mut state) = self.state.lock() else {
            return CompletionState::Finished {
                native_closed: false,
                published: false,
            };
        };
        while matches!(*state, CompletionState::Pending) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            match self.changed.wait_timeout(state, remaining) {
                Ok((next, result)) => {
                    state = next;
                    if result.timed_out() {
                        break;
                    }
                }
                Err(_) => {
                    return CompletionState::Finished {
                        native_closed: false,
                        published: false,
                    }
                }
            }
        }
        *state
    }
}
#[derive(Clone, Copy)]
enum Close {
    Open,
    Confirmed,
    Failed,
}
pub(super) struct PageCleanup {
    process: Arc<File>,
    identity: ProcessIdentity,
    collection: Arc<(Mutex<Collection>, Condvar)>,
    _environment: ICoreWebView2Environment5,
    _token: i64,
    close: Cell<Close>,
}
impl Drop for PageCleanup {
    fn drop(&mut self) {
        unsafe {
            let _ = self._environment.remove_BrowserProcessExited(self._token);
        }
    }
}
impl PageCleanup {
    pub(super) fn retain(view: &wry::WebView,proof:super::automation_profile::BrowserViewAttestation) -> Result<Self, String> {
        use wry::WebViewExtWindows;
        unsafe {
            let mut version = ::windows::core::PWSTR::null();
            view.environment()
                .BrowserVersionString(&mut version)
                .map_err(|e| e.to_string())?;
            let version = webview2_com::take_pwstr(version);
            if version.len() <= 128
                && version
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ' ' | '-'))
            {
                eprintln!("BROWSER_PAGE_CLEANUP runtime={version}");
            }
            let pid=proof.process.pid;
            let process=proof.process_handle;
            let identity=proof.process;
            let environment = view
                .environment()
                .cast::<ICoreWebView2Environment5>()
                .map_err(|e| e.to_string())?;
            let collection = Arc::new((Mutex::new(Collection::Waiting), Condvar::new()));
            let signal = collection.clone();
            let mut token = 0;
            environment
                .add_BrowserProcessExited(
                    &BrowserProcessExitedEventHandler::create(Box::new(move |_, args| {
                        if let Some(args) = args {
                            let mut exited = 0;
                            args.BrowserProcessId(&mut exited)?;
                            if exited == pid {
                                if let Ok(mut state) = signal.0.lock() {
                                    *state = Collection::Exited;
                                    signal.1.notify_all();
                                }
                            }
                        }
                        Ok(())
                    })),
                    &mut token,
                )
                .map_err(|e| e.to_string())?;
            Ok(Self {
                process,
                identity,
                collection,
                _environment: environment,
                _token: token,
                close: Cell::new(Close::Open),
            })
        }
    }
    pub(super) fn closed(&self, success: bool) {
        self.close.set(if success {
            Close::Confirmed
        } else {
            Close::Failed
        });
    }
    pub(super) fn start(
        &self,
        root: PathBuf,
        mut receipt: Value,
        relay: Option<Arc<dyn BrowserRelay>>,
        completion: Arc<Completion>,
        app: tauri::AppHandle,
        instance: String,
    ) {
        let process = self.process.clone();
        let identity = self.identity.clone();
        let collection = self.collection.clone();
        let closed = matches!(self.close.get(), Close::Confirmed);
        std::thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(30);
            eprintln!("BROWSER_PAGE_CLEANUP waiting for exact retained browser collection and UDF release; deadline=30s");
            let result = (|| -> Result<(), String> {
                if !closed {
                    return Err("controller_close_unconfirmed".into());
                }
                let mut state = collection
                    .0
                    .lock()
                    .map_err(|_| "collection_wait_unavailable")?;
                while matches!(*state, Collection::Waiting) {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return Err("browser_collection_exit_unconfirmed".into());
                    }
                    let (next, result) = collection
                        .1
                        .wait_timeout(state, remaining)
                        .map_err(|_| "collection_wait_unavailable")?;
                    state = next;
                    if result.timed_out() {
                        return Err("browser_collection_exit_unconfirmed".into());
                    }
                }
                drop(state);
                if process_identity(identity.pid, process.as_raw_handle())
                    .map_err(|_| "retained_browser_birth_unavailable")?
                    != identity
                {
                    return Err("retained_browser_birth_mismatch".into());
                }
                if unsafe { WaitForSingleObject(HANDLE(process.as_raw_handle()), 0) }
                    != WAIT_OBJECT_0
                {
                    return Err("retained_browser_exit_unconfirmed".into());
                }
                // The path was exclusively created by this allocation, never a
                // shell/model path. The browser collection has released its UDF.
                settle_profile(super::driver::profile::ProfileMode::Fresh, &root, deadline)?;
                Ok(())
            })();
            if let Err(code) = &result {
                eprintln!("BROWSER_PAGE_CLEANUP unconfirmed: {code}");
            }
            let native_closed = result.is_ok();
            receipt["kind"] = Value::String(
                if native_closed {
                    "closed"
                } else {
                    "cleanup_unconfirmed"
                }
                .into(),
            );
            let published = relay.is_some_and(|r| {
                r.page_release(&receipt, Instant::now() + Duration::from_secs(5))
                    .is_ok()
            });
            eprintln!("BROWSER_PAGE_CLEANUP native_closed={native_closed} parent_acknowledged={published}; retained process birth checked");
            #[cfg(debug_assertions)]
            super::automation_evidence::observe(super::automation_evidence::AutomationEvidence::CleanupFinished {
                instance_id:instance.clone(),process:identity,native_closed,parent_acknowledged:published,
            });
            drop(process);
            let _ = app.run_on_main_thread(move || {
                super::automation::cleanup_completed(
                    &instance,
                    completion,
                    native_closed,
                    published,
                )
            });
        });
    }
}
/// Apply the profile lifecycle after the browser released its folder: a fresh root is deleted
/// (retrying until `deadline`); a site root is kept, so it is only released, never deleted here.
pub(super) fn settle_profile(
    mode: super::driver::profile::ProfileMode,
    root: &std::path::Path,
    deadline: Instant,
) -> Result<(), String> {
    use super::driver::profile::{cleanup_action, CleanupAction};
    if cleanup_action(mode) == CleanupAction::ReleaseOnly {
        return Ok(());
    }
    loop {
        match std::fs::remove_dir_all(root) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => {
                if Instant::now() >= deadline {
                    return Err("profile_cleanup_unconfirmed".into());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }
}
/// A claim that never allocated any view can attest absence, but an allocated
/// profile without retained collection ownership must remain unconfirmed.
pub(super) fn without_collection(
    mut receipt: Value,
    native_closed: bool,
    relay: Option<Arc<dyn BrowserRelay>>,
    completion: Arc<Completion>,
    app: tauri::AppHandle,
    instance: String,
) {
    std::thread::spawn(move || {
        receipt["kind"] = Value::String(
            if native_closed {
                "closed"
            } else {
                "cleanup_unconfirmed"
            }
            .into(),
        );
        let published = relay.is_some_and(|r| {
            r.page_release(&receipt, Instant::now() + Duration::from_secs(5))
                .is_ok()
        });
        let _ = app.run_on_main_thread(move || {
            super::automation::cleanup_completed(&instance, completion, native_closed, published)
        });
    });
}
