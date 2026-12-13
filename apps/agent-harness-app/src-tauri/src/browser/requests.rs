//! Deferred native requests. Content supplies neither a destination path nor a permission decision.
use super::windows::Facts;
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    path::Path,
    rc::Rc,
};
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*, StateChangedEventHandler};
use windows::core::{HSTRING, PWSTR};

enum Operation {
    Download(
        ICoreWebView2DownloadStartingEventArgs,
        ICoreWebView2Deferral,
    ),
    Permission(
        ICoreWebView2PermissionRequestedEventArgs,
        ICoreWebView2Deferral,
    ),
}
struct Deferred {
    id: String,
    navigation_id: u64,
    operation: Option<Operation>,
}
impl Operation {
    unsafe fn deny(&self) {
        match self {
            Self::Download(args, deferral) => {
                let _ = args.SetCancel(true);
                let _ = deferral.Complete();
            }
            Self::Permission(args, deferral) => {
                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                let _ = deferral.Complete();
            }
        }
    }
}
impl Drop for Deferred {
    fn drop(&mut self) {
        if let Some(operation) = self.operation.take() {
            unsafe {
                operation.deny();
            }
        }
    }
}
#[derive(Default)]
pub(super) struct Requests {
    next: Cell<u64>,
    pending: RefCell<Option<Deferred>>,
    active: RefCell<BTreeMap<String, ICoreWebView2DownloadOperation>>,
    expiry: RefCell<Option<tauri::async_runtime::JoinHandle<()>>>,
}
impl Requests {
    fn begin(
        &self,
        facts: &Rc<Facts>,
        app: &tauri::AppHandle,
        operation: Operation,
        mut prompt: serde_json::Value,
    ) -> bool {
        if self.pending.borrow().is_some() {
            unsafe {
                operation.deny();
            }
            return false;
        }
        self.next.set(self.next.get() + 1);
        let id = self.next.get().to_string();
        *self.pending.borrow_mut() = Some(Deferred {
            id: id.clone(),
            navigation_id: facts.navigation_id(),
            operation: Some(operation),
        });
        prompt["requestId"] = id.clone().into();
        let instance = facts.instance_id().to_string();
        let app = app.clone();
        let expiry = tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let dispatch = app.clone();
            let _ =
                dispatch.run_on_main_thread(move || super::windows::expire_request(&instance, &id));
        });
        *self.expiry.borrow_mut() = Some(expiry);
        facts.send(serde_json::json!({"kind":"prompt","prompt":prompt}));
        true
    }
    pub(super) unsafe fn download(
        &self,
        facts: &Rc<Facts>,
        app: &tauri::AppHandle,
        args: ICoreWebView2DownloadStartingEventArgs,
    ) -> windows::core::Result<()> {
        args.SetCancel(true)?;
        args.SetHandled(true)?;
        if !self.active.borrow().is_empty() {
            facts.send(serde_json::json!({"kind":"notice","message":"Wait for this pane's active download or cancel it first"}));
            return Ok(());
        }
        let operation = args.DownloadOperation()?;
        let mut uri = PWSTR::null();
        operation.Uri(&mut uri)?;
        let url = take_pwstr(uri);
        let mut path = PWSTR::null();
        args.ResultFilePath(&mut path)?;
        let filename = Path::new(&take_pwstr(path))
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("download")
            .chars()
            .filter(|ch| !ch.is_control() && !matches!(ch, '/' | '\\' | ':'))
            .take(150)
            .collect::<String>();
        let deferral = args.GetDeferral()?;
        self.begin(
            facts,
            app,
            Operation::Download(args, deferral),
            serde_json::json!({"kind":"download","url":url,"filename":filename}),
        );
        Ok(())
    }
    pub(super) unsafe fn permission(
        &self,
        facts: &Rc<Facts>,
        app: &tauri::AppHandle,
        args: ICoreWebView2PermissionRequestedEventArgs,
    ) -> windows::core::Result<()> {
        use windows::core::Interface;
        args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
        args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()?
            .SetSavesInProfile(false)?;
        let mut uri = PWSTR::null();
        args.Uri(&mut uri)?;
        let url = take_pwstr(uri);
        let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
        args.PermissionKind(&mut kind)?;
        let permission = match kind {
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE => "microphone",
            COREWEBVIEW2_PERMISSION_KIND_CAMERA => "camera",
            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION => "location",
            COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS => "notifications",
            _ => "unsupported",
        };
        // Unknown/clipboard/file-system permissions never become a generic capability grant.
        if permission == "unsupported" {
            facts.send(serde_json::json!({"kind":"notice","message":"This permission is not supported and was denied"}));
            return Ok(());
        }
        let deferral = args.GetDeferral()?;
        self.begin(
            facts,
            app,
            Operation::Permission(args, deferral),
            serde_json::json!({"kind":"permission","url":url,"permission":permission}),
        );
        Ok(())
    }
    pub(super) fn cancel_pending(&self, facts: &Facts, only: Option<&str>) {
        let pending = {
            let mut slot = self.pending.borrow_mut();
            if slot
                .as_ref()
                .is_some_and(|request| only.is_none_or(|id| id == request.id))
            {
                slot.take()
            } else {
                None
            }
        };
        if let Some(request) = pending {
            self.stop_expiry();
            let id = request.id.clone();
            drop(request);
            facts.send(serde_json::json!({"kind":"request_closed","requestId":id}));
        }
    }
    fn stop_expiry(&self) {
        let expiry = self.expiry.borrow_mut().take();
        if let Some(expiry) = expiry {
            expiry.abort();
        }
    }
    pub(super) fn close(&self, facts: &Facts) {
        self.cancel_pending(facts, None);
        let active = std::mem::take(&mut *self.active.borrow_mut());
        for operation in active.values() {
            unsafe {
                let _ = operation.Cancel();
            }
        }
    }
    pub(super) fn cancel_download(&self, id: &str) -> Result<(), String> {
        let operation = self
            .active
            .borrow()
            .get(id)
            .cloned()
            .ok_or("Download already ended")?;
        unsafe { operation.Cancel().map_err(|error| error.to_string()) }
    }
    pub(super) fn resolve(
        &self,
        facts: &Rc<Facts>,
        id: &str,
        path: Option<Option<String>>,
        allow: Option<bool>,
    ) -> Result<(), String> {
        let request = {
            let mut slot = self.pending.borrow_mut();
            let request = slot.as_ref().ok_or("Browser request already closed")?;
            if request.id != id || request.navigation_id != facts.navigation_id() {
                return Err("Stale browser request".into());
            }
            match (&request.operation, path.as_ref(), allow) {
                (Some(Operation::Download(..)), Some(_), None)
                | (Some(Operation::Permission(..)), None, Some(_)) => {}
                _ => return Err("Browser request decision kind mismatch".into()),
            }
            slot.take().unwrap()
        };
        let mut request = request;
        self.stop_expiry();
        let operation = request.operation.take().unwrap();
        let result = unsafe {
            match &operation {
                Operation::Download(args, deferral) => {
                    let result = (|| -> windows::core::Result<()> {
                        if let Some(Some(path)) = path {
                            if !Path::new(&path).is_absolute()
                                || path.starts_with("\\\\")
                                || path.contains('\0')
                            {
                                return Err(windows::core::Error::from_thread());
                            }
                            args.SetResultFilePath(&HSTRING::from(path))?;
                            let download = args.DownloadOperation()?;
                            let weak = Rc::downgrade(facts);
                            let request_id = id.to_string();
                            let mut token = 0;
                            download.add_StateChanged(&StateChangedEventHandler::create(Box::new(move|operation,_|{
                            if let(Some(facts),Some(operation))=(weak.upgrade(),operation){
                                let mut state=COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS;operation.State(&mut state)?;
                                let phase=match state {COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED=>"completed",COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED=>"interrupted",_=>"running"};
                                facts.send(serde_json::json!({"kind":"download","requestId":request_id,"phase":phase}));
                                if phase!="running"{let removed=facts.requests.active.borrow_mut().remove(&request_id);drop(removed);}
                            } Ok(())
                        })),&mut token)?;
                            self.active.borrow_mut().insert(id.to_string(), download);
                            args.SetCancel(false)?;
                            facts.send(serde_json::json!({"kind":"download","requestId":id,"phase":"running"}));
                        }
                        Ok(())
                    })();
                    if result.is_err() {
                        let _ = args.SetCancel(true);
                    }
                    let complete = deferral.Complete();
                    result.and(complete)
                }
                Operation::Permission(args, deferral) => {
                    let result = args.SetState(if allow == Some(true) {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    });
                    if result.is_err() {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                    }
                    let complete = deferral.Complete();
                    result.and(complete)
                }
            }
        };
        facts.send(serde_json::json!({"kind":"request_closed","requestId":id}));
        result.map_err(|error| error.to_string())
    }
}
