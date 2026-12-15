use super::{Action, Command, Geometry};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    rc::Rc,
};
use tauri::{ipc::Channel, Manager};
use webview2_com::{
    take_pwstr, AcceleratorKeyPressedEventHandler, DocumentTitleChangedEventHandler,
    DownloadStartingEventHandler, FocusChangedEventHandler, HistoryChangedEventHandler,
    LaunchingExternalUriSchemeEventHandler, Microsoft::Web::WebView2::Win32::*,
    NavigationCompletedEventHandler, NavigationStartingEventHandler,
    NewWindowRequestedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
    SourceChangedEventHandler, WebResourceRequestedEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};
use wry::{WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};
thread_local! { static CLOSED: RefCell<BTreeSet<String>> = const { RefCell::new(BTreeSet::new()) }; }
thread_local! { static REGISTRY: RefCell<BTreeMap<String, Slot>> = const { RefCell::new(BTreeMap::new()) }; }
enum AdapterSession {
    Unbound,
    Connected {
        id: String,
        channel: Channel<serde_json::Value>,
    },
}
thread_local! { static ADAPTER:RefCell<AdapterSession>=const{RefCell::new(AdapterSession::Unbound)};static RETIRED_ADAPTERS:RefCell<BTreeSet<String>>=const{RefCell::new(BTreeSet::new())}; }
pub(crate) fn connect(id: String, channel: Channel<serde_json::Value>) -> Result<(), String> {
    if id.len() != 36 || RETIRED_ADAPTERS.with(|all| all.borrow().contains(&id)) {
        return Err("Invalid or retired browser adapter session".into());
    }
    let old =
        ADAPTER.with(|state| std::mem::replace(&mut *state.borrow_mut(), AdapterSession::Unbound));
    if let AdapterSession::Connected { id: old_id, .. } = &old {
        RETIRED_ADAPTERS.with(|all| {
            all.borrow_mut().insert(old_id.clone());
        });
    }
    close_all();
    drop(old);
    ADAPTER.with(|state| {
        *state.borrow_mut() = AdapterSession::Connected { id, channel };
    });
    Ok(())
}
pub(crate) fn session_channel(id: &str) -> Result<Channel<serde_json::Value>, String> {
    ADAPTER.with(|state| match &*state.borrow() {
        AdapterSession::Connected {
            id: active,
            channel,
        } if active == id => Ok(channel.clone()),
        _ => Err("Stale browser adapter session".into()),
    })
}
pub(crate) fn reset_renderer() {
    let old =
        ADAPTER.with(|state| std::mem::replace(&mut *state.borrow_mut(), AdapterSession::Unbound));
    if let AdapterSession::Connected { id, .. } = &old {
        RETIRED_ADAPTERS.with(|all| {
            all.borrow_mut().insert(id.clone());
        });
    }
    close_all();
    drop(old);
}
enum Slot {
    Creating(Command),
    Live(Rc<Surface>),
}
impl Slot {
    fn command(&self) -> &Command {
        match self {
            Self::Creating(command) => command,
            Self::Live(surface) => &surface.command,
        }
    }
}
struct Surface {
    view: wry::WebView,
    command: Command,
    revision: Cell<u64>,
    facts: Rc<Facts>,
    close_status:Cell<ControllerClosure>,
    input_bounds:Cell<Option<[f64;4]>>,
}
#[derive(Clone,Copy)]
enum ControllerClosure { Open, Closed, Unconfirmed }
impl Surface{
    fn close_automation(&self)->bool{
        if !matches!(&self.command.action,Action::Create{automation_action_id:Some(_),..}){return true;}
        let closed=match self.close_status.get(){
            ControllerClosure::Closed=>true,ControllerClosure::Unconfirmed=>false,
            ControllerClosure::Open=>{self.close_status.set(ControllerClosure::Unconfirmed);let closed=unsafe{self.view.controller().Close().is_ok()};if closed{self.close_status.set(ControllerClosure::Closed);}closed}
        };
        super::automation::closing(&self.command.instance_id,closed);closed
    }
}
impl Drop for Surface{
    fn drop(&mut self){
        if matches!(&self.command.action,Action::Create{automation_action_id:Some(_),..}){
            self.close_automation();
            super::automation::disposed(&self.command.instance_id);
        }
    }
}
struct CreatingAutomation {instance:Option<String>,controller:ICoreWebView2Controller}
impl Drop for CreatingAutomation{
    fn drop(&mut self){if let Some(instance)=&self.instance{
        let closed=unsafe{self.controller.Close().is_ok()};super::automation::closing(instance,closed);super::automation::disposed(instance);
    }}
}
#[derive(Clone, Debug)]
enum Navigation {
    Loading { id: u64 },
    Ready { id: u64 },
    Failed { id: u64, error: String },
}
impl Navigation {
    fn id(&self) -> u64 {
        match self {
            Self::Loading { id } | Self::Ready { id } | Self::Failed { id, .. } => *id,
        }
    }
    fn phase(&self) -> &'static str {
        match self {
            Self::Loading { .. } => "loading",
            Self::Ready { .. } => "ready",
            Self::Failed { .. } => "error",
        }
    }
    fn error(&self) -> Option<&str> {
        match self {
            Self::Failed { error, .. } => Some(error),
            _ => None,
        }
    }
}
pub(super) struct Facts {
    command: Command,
    channel: Channel<serde_json::Value>,
    seq: Cell<u64>,
    focused: Cell<bool>,
    navigation: RefCell<Navigation>,
    blocked: Cell<usize>,
    cancelled: Cell<usize>,
    committed: Cell<usize>,
    frame_ids: RefCell<BTreeSet<u64>>,
    pub(super) requests: super::requests::Requests,
    favicon: RefCell<Option<String>>,
    favicon_request: Cell<u64>,
    shell_keys: RefCell<BTreeSet<String>>,
}
impl Facts {
    pub(super) fn navigation_id(&self) -> u64 {
        self.navigation.borrow().id()
    }
    pub(super) fn instance_id(&self) -> &str {
        &self.command.instance_id
    }
    pub(super) fn send(&self, mut body: serde_json::Value) {
        self.seq.set(self.seq.get() + 1);
        body["scopeKey"] = self.command.scope_key.clone().into();
        body["paneId"] = self.command.pane_id.clone().into();
        body["instanceId"] = self.command.instance_id.clone().into();
        body["seq"] = self.seq.get().into();
        let _ = self.channel.send(body);
    }
    unsafe fn snapshot(&self, core: &ICoreWebView2) -> windows::core::Result<()> {
        let mut source = PWSTR::null();
        core.Source(&mut source)?;
        let url = take_pwstr(source);
        let mut title = PWSTR::null();
        core.DocumentTitle(&mut title)?;
        let title = take_pwstr(title);
        let mut back = Default::default();
        let mut forward = Default::default();
        core.CanGoBack(&mut back)?;
        core.CanGoForward(&mut forward)?;
        let navigation = self.navigation.borrow().clone();
        self.send(serde_json::json!({"kind":"snapshot","snapshot":{"url":url,"title":title,"favicon":*self.favicon.borrow(),"canBack":back.as_bool(),"canForward":forward.as_bool(),"phase":navigation.phase(),"navigationId":navigation.id(),"error":navigation.error()}}));
        Ok(())
    }
}
fn request_favicon(f: &Rc<Facts>, core: &ICoreWebView2) -> windows::core::Result<()> {
    let f = f.clone();
    let id = f.navigation_id();
    let callback_core = core.clone();
    f.favicon_request.set(f.favicon_request.get() + 1);
    let request = f.favicon_request.get();
    unsafe {
        core.cast::<ICoreWebView2_15>()?.GetFavicon(
            COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
            &webview2_com::GetFaviconCompletedHandler::create(Box::new(move |result, stream| {
                result?;
                if f.navigation_id() != id || f.favicon_request.get() != request {
                    return Ok(());
                }
                *f.favicon.borrow_mut() = None;
                if let Some(stream) = stream {
                    let mut bytes = vec![0u8; 65537];
                    let mut read = 0;
                    stream
                        .Read(
                            bytes.as_mut_ptr().cast(),
                            bytes.len() as u32,
                            Some(&mut read),
                        )
                        .ok()?;
                    if read > 0 && read <= 65536 {
                        use base64::Engine;
                        *f.favicon.borrow_mut() = Some(format!(
                            "data:image/png;base64,{}",
                            base64::engine::general_purpose::STANDARD
                                .encode(&bytes[..read as usize])
                        ));
                    }
                }
                f.snapshot(&callback_core)
            })),
        )
    }
}
fn loopback(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or("");
    host=="localhost"||host.ends_with(".localhost")||host.trim_matches(['[',']']).parse::<std::net::IpAddr>().is_ok_and(|ip|ip.is_loopback()||matches!(ip,std::net::IpAddr::V6(v6) if v6.to_ipv4_mapped().is_some_and(|v4|v4.is_loopback())))
}
fn navigation_error(error: COREWEBVIEW2_WEB_ERROR_STATUS) -> String {
    match error {
        COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
        | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        | COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS => {
            "TLS certificate verification failed".into()
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => {
            "The website address could not be resolved".into()
        }
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT => "The website could not be reached".into(),
        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED => "Navigation stopped".into(),
        _ => format!("Navigation failed ({})", error.0),
    }
}
fn api_endpoint(url: &tauri::Url, api: &tauri::Url) -> bool {
    url.origin() == api.origin()
        || (loopback(url)
            && loopback(api)
            && url.port_or_known_default() == api.port_or_known_default())
}
fn page_allowed(value: &str, api: &tauri::Url) -> bool {
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && !matches!(
            url.host_str(),
            Some("tauri.localhost" | "agh-ui.localhost" | "ipc.localhost")
        )
        && !(loopback(&url) && url.port_or_known_default() == Some(1420))
        && !api_endpoint(&url, api)
}
fn resource_allowed(
    value: &str,
    api: &tauri::Url,
    context: COREWEBVIEW2_WEB_RESOURCE_CONTEXT,
) -> bool {
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    // In-memory page resources have no shell authority. Network traffic may remain uncredentialed; see revised G1b.
    if matches!(url.scheme(), "data" | "blob") {
        return true;
    }
    matches!(url.scheme(), "https" | "http" | "ws" | "wss")
        && !matches!(
            url.host_str(),
            Some("tauri.localhost" | "agh-ui.localhost" | "ipc.localhost")
        )
        && !(loopback(&url) && url.port_or_known_default() == Some(1420))
        && !(api_endpoint(&url, api)
            && (context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
                || context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT))
}
fn profile(window: &tauri::Window, scope: &str) -> Result<PathBuf, String> {
    if scope.is_empty() || scope.len() > 128 {
        return Err("Invalid browser scope".into());
    }
    // Collision-free UTF-8 encoding, never an arbitrary path or user's browser profile.
    let name = scope
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let root = super::super::data_dir(window.app_handle())
        .map_err(|e| e.to_string())?
        .join("browser-profiles")
        .join("v1")
        .join(name);
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root)
}
fn geometry(view: &wry::WebView, g: &Geometry) -> Result<(), String> {
    if ![g.x, g.y, g.width, g.height, g.scale]
        .iter()
        .all(|n| n.is_finite())
        || g.width < 0.
        || g.height < 0.
        || g.scale <= 0.
        || g.width > 32768.
        || g.height > 32768.
        || !super::region::validate(g)
    {
        return Err("Invalid browser geometry".into());
    }
    let desired = g.visible && g.width > 0. && g.height > 0.;
    let mut before = Default::default();
    unsafe {
        view.controller()
            .IsVisible(&mut before)
            .map_err(|e| e.to_string())?;
    }
    if before.as_bool() && !desired {
        view.set_visible(false).map_err(|e| e.to_string())?;
    }
    view.set_bounds(wry::Rect {
        position: wry::dpi::PhysicalPosition::new(
            (g.x * g.scale).round() as i32,
            (g.y * g.scale).round() as i32,
        )
        .into(),
        size: wry::dpi::PhysicalSize::new(
            (g.width.max(1.) * g.scale).round() as u32,
            (g.height.max(1.) * g.scale).round() as u32,
        )
        .into(),
    })
    .map_err(|e| e.to_string())?;
    super::region::apply(view,g)?;
    if !before.as_bool() && desired {
        view.set_visible(true).map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn input_bounds(g:&Geometry)->Option<[f64;4]>{
    if !g.visible||g.width<=0.||g.height<=0.{return None;}
    let bounds=if let Some(c)=&g.clip{
        // A conservative interior excludes clipped/rounded corners. Native DOM
        // input never targets a point outside the actually owned HWND region.
        let rx=c.radii.iter().map(|r|r[0]).fold(0.,f64::max);let ry=c.radii.iter().map(|r|r[1]).fold(0.,f64::max);
        [((c.x+rx-g.x)/g.width).clamp(0.,1.),((c.y+ry-g.y)/g.height).clamp(0.,1.),((c.x+c.width-rx-g.x)/g.width).clamp(0.,1.),((c.y+c.height-ry-g.y)/g.height).clamp(0.,1.)]
    }else{[0.,0.,1.,1.]};
    (bounds[0]<bounds[2]&&bounds[1]<bounds[3]).then_some(bounds)
}
fn create(
    window: &tauri::Window,
    command: Command,
    channel: Channel<serde_json::Value>,
) -> Result<Surface, String> {
    let Action::Create {
        ref url,
        ref api_origin,
        geometry: ref initial_geometry,
        ref shell_keys,
        ref automation_action_id,
    } = command.action
    else {
        unreachable!()
    };
    let api = tauri::Url::parse(api_origin).map_err(|e| e.to_string())?;
    if !loopback(&api) || !matches!(api.scheme(), "http" | "https") || !page_allowed(url, &api) {
        return Err("Protected or invalid browser address".into());
    }
    let facts = Rc::new(Facts {
        command: command.clone(),
        channel,
        seq: Cell::new(0),
        focused: Cell::new(false),
        navigation: RefCell::new(Navigation::Loading { id: 0 }),
        blocked: Cell::new(0),
        cancelled: Cell::new(0),
        committed: Cell::new(0),
        frame_ids: RefCell::new(BTreeSet::new()),
        requests: Default::default(),
        favicon: RefCell::new(None),
        favicon_request: Cell::new(0),
        shell_keys: RefCell::new(
            shell_keys
                .iter()
                .filter(|key| key.len() < 64)
                .take(128)
                .cloned()
                .collect(),
        ),
    });
    if automation_action_id.is_some(){super::automation_profile::preflight()?;}
    let root = if let Some(action_id)=automation_action_id {
        super::automation::profile(&command.instance_id,action_id,&command.scope_key,&command.pane_id,url,super::super::data_dir(window.app_handle()).map_err(|e|e.to_string())?)?
    }else{
        if command.scope_key.starts_with("automation-"){return Err("Automation profile requires native claim".into());}
        profile(window, &command.scope_key)?
    };
    let mut context = wry::WebContext::new(Some(root.clone()));
    let nav_api = api.clone();
    let nav_facts = facts.clone();
    let view = WebViewBuilder::new_with_web_context(&mut context)
        .with_additional_browser_args("")
        .with_visible(false)
        .with_focused(false)
        .with_navigation_handler(move |url| {
            let allowed=page_allowed(&url,&nav_api)&&super::automation::allows(nav_facts.instance_id(),&url);
            if !allowed {nav_facts.send(serde_json::json!({"kind":"notice","message":"A protected or unsupported address was blocked"}));}
            allowed
        })
        .build_as_child(window)
        .map_err(|e| e.to_string())?;
    let mut allocation=CreatingAutomation{instance:automation_action_id.as_ref().map(|_|command.instance_id.clone()),controller:view.controller()};
    if automation_action_id.is_some(){let proof=super::automation_profile::attest_browser_view(&view.environment(),&view.controller(),&root)?;super::automation::retain(&command.instance_id,&view,proof)?;}
    unsafe {
        let controller = view.controller();
        let mut focus_token = 0;
        let f = facts.clone();
        controller
            .add_GotFocus(
                &FocusChangedEventHandler::create(Box::new(move |_, _| {
                    super::automation::revoke(f.instance_id());
                    f.focused.set(true);
                    f.send(serde_json::json!({"kind":"focused"}));
                    Ok(())
                })),
                &mut focus_token,
            )
            .map_err(|e| e.to_string())?;
        let f = facts.clone();
        controller
            .add_LostFocus(
                &FocusChangedEventHandler::create(Box::new(move |_, _| {
                    f.focused.set(false);
                    f.send(serde_json::json!({"kind":"blurred"}));
                    Ok(())
                })),
                &mut focus_token,
            )
            .map_err(|e| e.to_string())?;
        let f = facts.clone();
        let shell_app = window.app_handle().clone();
        controller
            .add_AcceleratorKeyPressed(
                &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        super::automation::revoke(f.instance_id());
                        let mut key = 0;
                        args.VirtualKey(&mut key)?;
                        let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                        args.KeyEventKind(&mut kind)?;
                        if kind==COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN||kind==COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                            use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;
                            let ctrl=GetKeyState(0x11)<0;let alt=GetKeyState(0x12)<0;let shift=GetKeyState(0x10)<0;
                            let named=match key {0x41..=0x5a|0x30..=0x39=>char::from_u32(key).map(|key|key.to_string()),0x25=>Some("ArrowLeft".into()),0x26=>Some("ArrowUp".into()),0x27=>Some("ArrowRight".into()),0x28=>Some("ArrowDown".into()),0x70..=0x7b=>Some(format!("F{}",key-0x70+1)),_=>None};
                            let chord=named.as_ref().map(|name|format!("{}{}{}{}",if ctrl{"Ctrl+"}else{""},if alt{"Alt+"}else{""},if shift{"Shift+"}else{""},name));
                            let configured=chord.as_ref().is_some_and(|chord|f.shell_keys.borrow().contains(chord));
                            if configured {
                                args.SetHandled(true)?;
                                if chord.as_deref()!=Some("Ctrl+B") {if let Some(shell)=shell_app.get_webview_window("main"){let _=shell.as_ref().set_focus();}}
                                f.send(serde_json::json!({"kind":"shell_key","key":named.unwrap(),"ctrlKey":ctrl,"altKey":alt,"shiftKey":shift,"metaKey":false}));
                            } else if ctrl&&!alt&&!shift {
                                let action=match key {0x4c=>Some("address"),0x54=>Some("new_tab"),0x4b=>Some("palette"),0x42=>Some("sidebar"),_=>None};
                                if let Some(action)=action {args.SetHandled(true)?;if action!="sidebar" {if let Some(shell)=shell_app.get_webview_window("main"){let _=shell.as_ref().set_focus();}}f.send(serde_json::json!({"kind":"shortcut","action":action}));}
                            }
                        }
                    }
                    Ok(())
                })),
                &mut focus_token,
            )
            .map_err(|e| e.to_string())?;
        let core = view.webview();
        if automation_action_id.is_some(){
            let settings=core.Settings().map_err(|e|e.to_string())?;
            settings.SetAreHostObjectsAllowed(false).map_err(|e|e.to_string())?;
            settings.SetIsWebMessageEnabled(false).map_err(|e|e.to_string())?;
            settings.SetAreDevToolsEnabled(false).map_err(|e|e.to_string())?;
        }
        let env = view.environment();
        let mut token = 0;
        let f = facts.clone();
        core.cast::<ICoreWebView2_14>().map_err(|error|error.to_string())?.add_ServerCertificateErrorDetected(&webview2_com::ServerCertificateErrorDetectedEventHandler::create(Box::new(move|_,args|{
            if let Some(args)=args {args.SetAction(COREWEBVIEW2_SERVER_CERTIFICATE_ERROR_ACTION_CANCEL)?;f.send(serde_json::json!({"kind":"notice","message":"TLS certificate verification failed; navigation was blocked"}));}Ok(())
        })),&mut token).map_err(|error|error.to_string())?;
        let f = facts.clone();
        core.cast::<ICoreWebView2_15>()
            .map_err(|error| error.to_string())?
            .add_FaviconChanged(
                &webview2_com::FaviconChangedEventHandler::create(Box::new(move |core, _| {
                    if let Some(core) = core {
                        request_favicon(&f, &core)?;
                    }
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|error| error.to_string())?;
        let popup_api = api.clone();
        let f = facts.clone();
        core.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(move|_,args|{
            if let Some(args)=args {
                args.SetHandled(true)?;
                let mut user=Default::default();args.IsUserInitiated(&mut user)?;
                let mut uri=PWSTR::null();args.Uri(&mut uri)?;let url=take_pwstr(uri);
                if user.as_bool()&&page_allowed(&url,&popup_api){f.send(serde_json::json!({"kind":"new_tab","url":url}));}
                else{f.send(serde_json::json!({"kind":"notice","message":"A popup was blocked; scripted popup/OAuth windows are not supported yet"}));}
            }Ok(())
        })),&mut token).map_err(|e|e.to_string())?;
        let f = facts.clone();
        let app = window.app_handle().clone();
        core.cast::<ICoreWebView2_4>()
            .map_err(|e| e.to_string())?
            .add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        f.requests.download(&f, &app, args)?;
                    }
                    Ok(())
                })),
                &mut token,
            )
            .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.cast::<ICoreWebView2_18>().map_err(|e|e.to_string())?.add_LaunchingExternalUriScheme(&LaunchingExternalUriSchemeEventHandler::create(Box::new(move|_,args|{
            if let Some(args)=args{args.SetCancel(true)?;f.send(serde_json::json!({"kind":"notice","message":"External app links are blocked in this browser; use an external browser if needed"}));}Ok(())
        })),&mut token).map_err(|e|e.to_string())?;
        let frame_api = api.clone();
        let f = facts.clone();
        core.add_FrameNavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let args = args.ok_or_else(windows::core::Error::from_thread)?;
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                f.requests.cancel_pending(&f, None);
                if !page_allowed(&take_pwstr(uri), &frame_api) {
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    if f.frame_ids.borrow_mut().insert(id) {
                        f.blocked.set(f.blocked.get() + 1);
                    }
                    args.SetCancel(true)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_FrameNavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    if f.frame_ids.borrow_mut().remove(&id) {
                        let mut success = Default::default();
                        args.IsSuccess(&mut success)?;
                        if success.as_bool() {
                            f.committed.set(f.committed.get() + 1);
                        } else {
                            f.cancelled.set(f.cancelled.get() + 1);
                        }
                    }
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        core.cast::<ICoreWebView2_22>()
            .map_err(|e| e.to_string())?
            .AddWebResourceRequestedFilterWithRequestSourceKinds(
                &HSTRING::from("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )
            .map_err(|e| e.to_string())?;
        let resource_facts=facts.clone();
        core.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let args = args.ok_or_else(windows::core::Error::from_thread)?;
                let req = args.Request()?;
                let mut uri = PWSTR::null();
                req.Uri(&mut uri)?;
                let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                args.ResourceContext(&mut context)?;
                let uri=take_pwstr(uri);
                let document_allowed=context!=COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT||super::automation::allows(resource_facts.instance_id(),&uri);
                if !resource_allowed(&uri, &api, context)||!document_allowed {
                    args.SetResponse(&env.CreateWebResourceResponse(
                        None,
                        403,
                        &HSTRING::from("Forbidden"),
                        &HSTRING::from("Content-Length: 0\r\n"),
                    )?)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |core, args| {
                if let (Some(core), Some(args)) = (core, args) {
                    // Wry's earlier NavigationStarting handler already applied
                    // the sealed origin policy. Never turn its denial into an
                    // attested loading/new-document transition.
                    let mut cancelled=Default::default();args.Cancel(&mut cancelled)?;
                    if cancelled.as_bool(){super::automation::navigation_blocked(f.instance_id());return Ok(());}
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    super::automation::navigating(f.instance_id());
                    *f.navigation.borrow_mut() = Navigation::Loading { id };
                    *f.favicon.borrow_mut() = None;
                    f.requests.cancel_pending(&f, None);
                    f.snapshot(&core)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |core, args| {
                if let (Some(core), Some(args)) = (core, args) {
                    let mut id = 0;
                    args.NavigationId(&mut id)?;
                    if id != f.navigation.borrow().id() {
                        return Ok(());
                    }
                    let mut success = Default::default();
                    args.IsSuccess(&mut success)?;
                    *f.navigation.borrow_mut() = if success.as_bool() {
                        Navigation::Ready { id }
                    } else {
                        let mut error = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
                        args.WebErrorStatus(&mut error)?;
                        Navigation::Failed {
                            id,
                            error: navigation_error(error),
                        }
                    };
                    super::automation::ready(f.instance_id(),success.as_bool());
                    f.snapshot(&core)?;
                    request_favicon(&f, &core)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    f.snapshot(&core)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_HistoryChanged(
            &HistoryChangedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    f.snapshot(&core)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    f.snapshot(&core)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let app = window.app_handle().clone();
        let f = facts.clone();
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    f.requests.permission(&f, &app, args)?;
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let f = facts.clone();
        core.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move|_,_|{f.requests.close(&f);f.send(serde_json::json!({"kind":"failed","error":"Browser process stopped; reopen this pane to retry"}));Ok(())})),&mut token).map_err(|e|e.to_string())?;
    }
    geometry(&view, initial_geometry)?;
    super::automation::visibility(&command.instance_id,initial_geometry.visible&&initial_geometry.width>0.&&initial_geometry.height>0.);
    view.load_url(url).map_err(|e| e.to_string())?;
    allocation.instance=None;
    Ok(Surface {
        view,
        command: command.clone(),
        revision: Cell::new(initial_geometry.revision),
        facts,
        close_status:Cell::new(ControllerClosure::Open),
        input_bounds:Cell::new(input_bounds(initial_geometry)),
    })
}
/// Wry construction and COM calls pump the Windows message loop. Never hold a registry borrow across one.
pub fn command(
    window: &tauri::Window,
    command: Command,
    facts: Channel<serde_json::Value>,
) -> Result<(), String> {
    if matches!(command.action, Action::Create { .. }) {
        REGISTRY.with(|all| {
            let mut all = all.borrow_mut();
            if CLOSED.with(|closed| closed.borrow().contains(&command.instance_id))
                || all.contains_key(&command.instance_id)
                || all.values().any(|slot| {
                    slot.command().scope_key == command.scope_key
                        && slot.command().pane_id == command.pane_id
                })
            {
                return Err("Browser instance already exists or was disposed".to_string());
            }
            all.insert(command.instance_id.clone(), Slot::Creating(command.clone()));
            Ok(())
        })?;
        let result = create(window, command.clone(), facts);
        return REGISTRY.with(|all| {
            let mut all = all.borrow_mut();
            if !matches!(all.get(&command.instance_id), Some(Slot::Creating(_))) {
                drop(all);
                drop(result);
                return Err("Browser creation cancelled".into());
            }
            match result {
                Ok(surface) => {
                    all.insert(command.instance_id, Slot::Live(Rc::new(surface)));
                    Ok(())
                }
                Err(error) => {
                    all.remove(&command.instance_id);
                    Err(error)
                }
            }
        });
    }
    let slot = REGISTRY.with(|all| {
        let all = all.borrow();
        let Some(slot) = all.get(&command.instance_id) else {
            return Ok(None);
        };
        if slot.command().scope_key != command.scope_key
            || slot.command().pane_id != command.pane_id
        {
            return Err("Browser identity mismatch".to_string());
        }
        Ok(match slot {
            Slot::Live(surface) => Some(surface.clone()),
            Slot::Creating(_) => None,
        })
    })?;
    if matches!(command.action, Action::Close) {
        super::automation::revoke(&command.instance_id);
        CLOSED.with(|closed| {
            closed.borrow_mut().insert(command.instance_id.clone());
        });
        let removed = REGISTRY.with(|all| all.borrow_mut().remove(&command.instance_id));
        if let Some(slot) = &slot {
            slot.facts.requests.close(&slot.facts);
            slot.facts.send(serde_json::json!({"kind":"closed"}));
        }
        drop(removed);
        drop(slot);
        super::automation::disposed(&command.instance_id);
        return Ok(());
    }
    let slot = slot.ok_or("Stale or creating browser instance")?;
    if matches!(command.action,Action::Navigate{..}|Action::Back|Action::Forward|Action::Reload|Action::Stop|Action::Focus){super::automation::revoke(&command.instance_id);}
    match command.action {
        Action::FocusShell => window
            .app_handle()
            .get_webview_window("main")
            .ok_or("Trusted shell unavailable")?
            .as_ref()
            .set_focus()
            .map_err(|error| error.to_string()),
        Action::Keys { shell_keys } => {
            *slot.facts.shell_keys.borrow_mut() = shell_keys
                .into_iter()
                .filter(|key| key.len() < 64)
                .take(128)
                .collect();
            Ok(())
        }
        Action::ResolveDownload { request_id, path } => {
            slot.facts
                .requests
                .resolve(&slot.facts, &request_id, Some(path), None)
        }
        Action::ResolvePermission { request_id, allow } => {
            slot.facts
                .requests
                .resolve(&slot.facts, &request_id, None, Some(allow))
        }
        Action::CancelRequest { request_id } => {
            slot.facts
                .requests
                .cancel_pending(&slot.facts, Some(&request_id));
            Ok(())
        }
        Action::CancelDownload { request_id } => slot.facts.requests.cancel_download(&request_id),
        Action::Geometry { geometry: g } => {
            if g.revision > slot.revision.get() {
                slot.input_bounds.set(None);
                if !g.visible||g.width<=0.||g.height<=0.{super::automation::visibility(&command.instance_id,false);}
                geometry(&slot.view, &g)?;
                slot.input_bounds.set(input_bounds(&g));
                super::automation::visibility(&command.instance_id,g.visible&&g.width>0.&&g.height>0.);
                slot.revision.set(g.revision);
            }
            Ok(())
        }
        Action::Navigate { url } => {
            let Action::Create { api_origin, .. } = &slot.command.action else {
                unreachable!()
            };
            if !page_allowed(
                &url,
                &tauri::Url::parse(api_origin).map_err(|e| e.to_string())?,
            ) {
                return Err("Protected or invalid browser address".into());
            }
            slot.view.load_url(&url).map_err(|e| e.to_string())
        }
        Action::Focus => unsafe {
            let mut visible = Default::default();
            slot.view
                .controller()
                .IsVisible(&mut visible)
                .map_err(|e| e.to_string())?;
            if !visible.as_bool() {
                return Err("Hidden browser cannot take focus".into());
            }
            slot.view.focus().map_err(|e| e.to_string())
        },
        action => unsafe {
            let core = slot.view.webview();
            match action {
                Action::Back => core.GoBack(),
                Action::Forward => core.GoForward(),
                Action::Reload => core.Reload(),
                Action::Stop => core.Stop(),
                _ => unreachable!(),
            }
            .map_err(|e| e.to_string())
        },
    }
}
fn live_surfaces() -> Vec<Rc<Surface>> {
    REGISTRY.with(|all| {
        all.borrow()
            .values()
            .filter_map(|slot| match slot {
                Slot::Live(surface) => Some(surface.clone()),
                Slot::Creating(_) => None,
            })
            .collect()
    })
}
/// Native diagnostic facts for owned composition/security fixtures; never registered as an IPC command.
#[allow(dead_code)]
pub(crate) fn frame_controls() -> (usize, usize, usize) {
    live_surfaces().iter().fold((0, 0, 0), |a, s| {
        (
            a.0 + s.facts.blocked.get(),
            a.1 + s.facts.cancelled.get(),
            a.2 + s.facts.committed.get(),
        )
    })
}
/// Read-only native composition observation; only the owned fixture registers a caller.
#[allow(dead_code)]
pub(crate) fn inspect(window: &tauri::Window) -> Result<serde_json::Value, String> {
    live_surfaces().iter().map(|s|unsafe{
  let controller=s.view.controller();let mut bounds=windows::Win32::Foundation::RECT::default();controller.Bounds(&mut bounds).map_err(|e|e.to_string())?;
  let mut browser_process_id=0; s.view.webview().BrowserProcessId(&mut browser_process_id).map_err(|e|e.to_string())?;
  let mut parent=windows::Win32::Foundation::HWND::default();controller.ParentWindow(&mut parent).map_err(|e|e.to_string())?;
  let mut parent_rect=windows::Win32::Foundation::RECT::default();windows::Win32::UI::WindowsAndMessaging::GetWindowRect(parent,&mut parent_rect).map_err(|e|e.to_string())?;
  let mut origin=windows::Win32::Foundation::POINT{x:parent_rect.left,y:parent_rect.top};
  let main=window.hwnd().map_err(|e|e.to_string())?;
  if !windows::Win32::Graphics::Gdi::ScreenToClient(main,&mut origin).as_bool(){return Err("Native parent coordinate conversion failed".into());}
  bounds.left+=origin.x;bounds.right+=origin.x;bounds.top+=origin.y;bounds.bottom+=origin.y;
let mut visible=Default::default();controller.IsVisible(&mut visible).map_err(|e|e.to_string())?;
  Ok(serde_json::json!({"instanceId":s.command.instance_id,"paneId":s.command.pane_id,"scopeKey":s.command.scope_key,"bounds":{"x":bounds.left,"y":bounds.top,"width":bounds.right-bounds.left,"height":bounds.bottom-bounds.top},"region":super::region::inspect(&s.view),"visible":visible.as_bool(),"parentVisible":windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(parent).as_bool(),"revision":s.revision.get(),"focused":s.facts.focused.get(),"browserProcessId":browser_process_id,"windowScale":window.scale_factor().map_err(|e|e.to_string())?}))
 }).collect::<Result<Vec<_>,String>>().map(serde_json::Value::from)
}

/// Root moves affect native menus/popups even when the child content rectangle stays unchanged.
pub(crate) fn parent_moved() {
    for surface in live_surfaces() {
        unsafe {
            let _ = surface
                .view
                .controller()
                .NotifyParentWindowPositionChanged();
        }
    }
}

/// Take ownership before releasing COM objects: controller destruction may pump messages too.
pub(crate) fn close_all() {
    super::automation::reset();
    let slots = REGISTRY.with(|all| std::mem::take(&mut *all.borrow_mut()));
    for (id, slot) in &slots {
        CLOSED.with(|closed| {
            closed.borrow_mut().insert(id.clone());
        });
        if let Slot::Live(surface) = slot {
            surface.facts.requests.close(&surface.facts);
            surface.facts.send(serde_json::json!({"kind":"closed"}));
        }
    }
    let ids=slots.keys().cloned().collect::<Vec<_>>();
    drop(slots);
    for id in ids{super::automation::disposed(&id);}
}

pub(super) fn automation_core(instance:&str)->Result<ICoreWebView2,String>{
    Ok(automation_surface(instance)?.view.webview())
}
fn automation_surface(instance:&str)->Result<Rc<Surface>,String>{
    REGISTRY.with(|all|match all.borrow().get(instance){Some(Slot::Live(s))=>Ok(s.clone()),_=>Err("Owned browser not ready".into())})
}
pub(super) fn automation_location(instance:&str)->Result<(String,String),String>{unsafe{
    let core=automation_core(instance)?;let mut url=PWSTR::null();core.Source(&mut url).map_err(|e|e.to_string())?;
    let url=take_pwstr(url);let mut title=PWSTR::null();core.DocumentTitle(&mut title).map_err(|e|e.to_string())?;Ok((url,take_pwstr(title)))
}}
pub(super) fn automation_input_bounds(instance:&str)->Result<[f64;4],String>{
    let s=automation_surface(instance)?;unsafe{
        let mut visible=Default::default();s.view.controller().IsVisible(&mut visible).map_err(|e|e.to_string())?;if !visible.as_bool(){return Err("Hidden owned browser".into());}
        if !::windows::Win32::UI::WindowsAndMessaging::IsWindowVisible(s.view.hwnd()).as_bool(){return Err("Hidden native browser parent".into());}
        s.input_bounds.get().ok_or_else(||"No visible native input interior".into())
    }
}
pub(super) fn automation_close(instance:&str)->Result<(),String>{
    let removed=REGISTRY.with(|all|all.borrow_mut().remove(instance));
    let mut closed=true;
    if let Some(Slot::Live(s))=&removed{closed=s.close_automation();s.facts.requests.close(&s.facts);s.facts.send(serde_json::json!({"kind":"closed"}));}
    drop(removed);super::automation::disposed(instance);if closed{Ok(())}else{Err("Owned native controller close unconfirmed".into())}
}

pub(super) fn expire_request(instance: &str, request_id: &str) {
    let surface = REGISTRY.with(|all| match all.borrow().get(instance) {
        Some(Slot::Live(surface)) => Some(surface.clone()),
        _ => None,
    });
    if let Some(surface) = surface {
        surface
            .facts
            .requests
            .cancel_pending(&surface.facts, Some(request_id));
    }
}

/// Debug-only owned fixture input, never registered by the product shell.
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) fn fixture_focus(instance: &str) -> Result<(), String> {
    let surface = REGISTRY
        .with(|all| match all.borrow().get(instance) {
            Some(Slot::Live(surface)) => Some(surface.clone()),
            _ => None,
        })
        .ok_or("Missing owned surface")?;
    surface.view.focus().map_err(|error| error.to_string())
}
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) fn fixture_click(instance: &str, x: f64, y: f64) -> Result<(), String> {
    if !x.is_finite()
        || !y.is_finite()
        || !(0.0..32768.0).contains(&x)
        || !(0.0..32768.0).contains(&y)
    {
        return Err("Invalid owned input coordinates".into());
    }
    let surface = REGISTRY
        .with(|all| match all.borrow().get(instance) {
            Some(Slot::Live(surface)) => Some(surface.clone()),
            _ => None,
        })
        .ok_or("Missing owned surface")?;
    fixture_mouse_step(surface.view.webview(), x, y, 0).map_err(|error| error.to_string())
}
/// Crash only an owned raw renderer for the isolated debug fixture; never a product command.
#[cfg(debug_assertions)]
#[allow(dead_code)]
pub(crate) fn fixture_crash(instance: &str) -> Result<(), String> {
    let surface = REGISTRY
        .with(|all| match all.borrow().get(instance) {
            Some(Slot::Live(surface)) => Some(surface.clone()),
            _ => None,
        })
        .ok_or("Missing owned surface")?;
    unsafe {
        surface
            .view
            .webview()
            .CallDevToolsProtocolMethod(
                &HSTRING::from("Page.crash"),
                &HSTRING::from("{}"),
                &webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    |result, value| {
                        println!("Owned renderer crash callback: {result:?} {value}");
                        Ok(())
                    },
                )),
            )
            .map_err(|error| error.to_string())
    }
}
#[cfg(debug_assertions)]
#[allow(dead_code)]
fn fixture_mouse_step(
    core: ICoreWebView2,
    x: f64,
    y: f64,
    index: usize,
) -> windows::core::Result<()> {
    let kind = ["mouseMoved", "mousePressed", "mouseReleased"][index];
    let callback_core = core.clone();
    unsafe {
        core.CallDevToolsProtocolMethod(&HSTRING::from("Input.dispatchMouseEvent"),&HSTRING::from(serde_json::json!({"type":kind,"x":x,"y":y,"button":if index==0{"none"}else{"left"},"buttons":if index==1{1}else{0},"clickCount":if index==0{0}else{1}}).to_string()),&webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move|result,value|{
        println!("Owned native input {kind}: {result:?} {value}");result?;
        if index<2{fixture_mouse_step(callback_core,x,y,index+1)?;}Ok(())
    })))
    }
}
