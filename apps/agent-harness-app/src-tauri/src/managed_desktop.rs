
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use crate::desktop_startup_diagnostics::{record as startup_diagnostic, Stage as StartupDiagnostic};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use tauri::{ipc::Channel, Manager, State, WebviewWindow};

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Process {
    pub pid: u32,
    pub created_at: String,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Context {
    Bootstrap,
    Job {
        job_id: String,
        attempt: u64,
        supervisor_receipt_id: String,
        session_id: String,
        cursor: u64,
        turn_ids: Vec<String>,
        approval_ids: Vec<String>,
    },
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Offer {
    version: u32,
    client_tier: String,
    connection_ref: String,
    generation: u64,
    process: Process,
    owner: Process,
    source_generation: u64,
    lease_generation: u64,
    artifact_digest: String,
    build_id: String,
    context: Context,
}
#[cfg(windows)]
impl Offer {
    pub(crate) fn engine_binding(&self) -> Result<crate::desktop_scope::EngineBinding<'_>, String> {
        Ok(crate::desktop_scope::EngineBinding {
            connection_ref: &self.connection_ref,
            generation: self.generation,
            process: crate::supervisor::windows_owner::ProcessIdentity {
                pid: self.process.pid,
                created_at: self
                    .process
                    .created_at
                    .parse()
                    .map_err(|_| "managed_desktop_offer_unconfirmed")?,
            },
        })
    }
}
#[derive(Clone,PartialEq)]
pub(crate) struct Registration {
    pub pipe_name: String,
    pub owner: Process,
    pub source_generation: u64,
    pub generation: u64,
    pub source_file_id: String,
    pub deployment_file_id: String,
    pub source_directory_file_id:String,
    pub deployment_directory_file_id:String,
    pub deployment_id:String,
}

#[derive(Default)]
enum DesktopState {
    #[default]
    Unavailable,
    Closed,
    #[cfg(windows)]
    Installed {
        installation: crate::desktop_bootstrap::DesktopInstall,
        _pins: Vec<crate::reviewed_artifact::PinnedArtifact>,
    },
    Registered {
        registration: Registration,
        // Kept so a dead host can be bootstrapped again (host_restart).
        #[cfg(windows)]
        installation: crate::desktop_bootstrap::DesktopInstall,
        #[cfg(windows)]
        _pins: Vec<crate::reviewed_artifact::PinnedArtifact>,
    },
}
#[derive(Default)]
pub struct NativeDesktopState {
    state: Mutex<DesktopState>,
    epoch: Arc<AtomicU64>,
    browser_watcher: std::sync::atomic::AtomicBool,
    #[cfg(windows)]
    local_installation:Mutex<Option<LocalInstallation>>,
    #[cfg(windows)]
    main_profile:(Mutex<MainProfile>,std::sync::Condvar),
}
#[cfg(windows)]
#[derive(Default)]enum MainProfile{#[default]Unbound,Pending(std::path::PathBuf),Verified(crate::browser::BrowserViewAttestation),Refused}
#[cfg(windows)]
struct LocalInstallation{deployment_root:std::path::PathBuf,_directories:Vec<std::fs::File>}
impl NativeDesktopState {
    #[cfg(windows)]
    pub(crate) fn install_default(&self,installation:Self)->Result<(),String>{
        let mut current=self.state.lock().map_err(|_|"managed_desktop_unavailable")?;
        if !matches!(*current,DesktopState::Unavailable){return Err("managed_desktop_installation_refused".into())}
        *self.local_installation.lock().map_err(|_|"managed_desktop_unavailable")?=installation.local_installation.into_inner().map_err(|_|"managed_desktop_unavailable")?;
        *self.main_profile.0.lock().map_err(|_|"managed_desktop_unavailable")?=installation.main_profile.0.into_inner().map_err(|_|"managed_desktop_unavailable")?;
        *current=installation.state.into_inner().map_err(|_|"managed_desktop_unavailable")?;
        Ok(())
    }
    #[cfg(windows)]
    pub(crate) fn expect_main_profile(&self,expected:std::path::PathBuf)->std::io::Result<()>{
        let mut main=self.main_profile.0.lock().map_err(|_|std::io::Error::other("managed_desktop_main_unavailable"))?;
        if !matches!(*main,MainProfile::Unbound){return Err(std::io::Error::other("managed_desktop_main_unavailable"))}*main=MainProfile::Pending(expected);startup_diagnostic(StartupDiagnostic::ProfilePending);Ok(())
    }
    #[cfg(windows)]
    pub(crate) fn expected_main_profile(&self)->Option<std::path::PathBuf>{match &*self.main_profile.0.lock().ok()?{MainProfile::Pending(path)=>Some(path.clone()),MainProfile::Verified(proof)=>Some(proof.user_data_folder.clone()),_=>None}}
    #[cfg(windows)]
    pub(crate) fn main_profile_result(&self,result:Result<crate::browser::BrowserViewAttestation,String>)->bool{
        if let Ok(mut main)=self.main_profile.0.lock(){
            *main=match (&*main,result){(MainProfile::Pending(expected),Ok(proof))if *expected==proof.user_data_folder=>MainProfile::Verified(proof),(MainProfile::Verified(prior),Ok(proof))if prior.process==proof.process&&prior.user_data_folder==proof.user_data_folder=>MainProfile::Verified(proof),_=>MainProfile::Refused};self.main_profile.1.notify_all();startup_diagnostic(if matches!(*main,MainProfile::Verified(_)){StartupDiagnostic::ProfileVerified}else{StartupDiagnostic::ProfileRefused});return matches!(*main,MainProfile::Verified(_));
        }false
    }
    #[cfg(windows)]
    fn wait_main_profile(&self)->Result<(),String>{
        let main=self.main_profile.0.lock().map_err(|_|"managed_desktop_main_unavailable")?;
        if matches!(*main,MainProfile::Pending(_)){startup_diagnostic(StartupDiagnostic::ProfileWait);}
        let (main,_)=self.main_profile.1.wait_timeout_while(main,std::time::Duration::from_secs(10),|phase|matches!(phase,MainProfile::Pending(_))).map_err(|_|"managed_desktop_main_unavailable")?;
        match *main{MainProfile::Unbound|MainProfile::Verified(_)=>Ok(()),_=>{startup_diagnostic(if matches!(*main,MainProfile::Pending(_)){StartupDiagnostic::ProfileWaitTimeout}else{StartupDiagnostic::ProfileRefused});Err("managed_desktop_main_unconfirmed".into())}}
    }
    #[cfg(windows)]
    pub(crate) fn retain_local_directories(&self,deployment_root:std::path::PathBuf,directories:Vec<std::fs::File>)->std::io::Result<()>{
        let mut local=self.local_installation.lock().map_err(|_|std::io::Error::other("managed_desktop_unavailable"))?;
        if local.is_some(){return Err(std::io::Error::other("managed_desktop_installation_refused"))}
        *local=Some(LocalInstallation{deployment_root,_directories:directories});Ok(())
    }
    #[cfg(windows)]
    fn is_local(&self)->Result<bool,String>{Ok(self.local_installation.lock().map_err(|_|"managed_desktop_unavailable")?.is_some())}
    #[cfg(windows)]
    fn retire_local(&self,expected:&Registration)->Result<(),String>{
        let mut state=self.state.lock().map_err(|_|"managed_desktop_unavailable")?;
        let local=self.local_installation.lock().map_err(|_|"managed_desktop_unavailable")?;
        let Some(local)=local.as_ref()else{return Ok(())};
        match &*state{DesktopState::Registered{registration,..}if registration==expected=>{},_=>return Err("managed_desktop_exit_unconfirmed".into())}
        crate::desktop_bootstrap::retire_registration(&local.deployment_root,expected).map_err(|_|"managed_desktop_registration_retirement_unconfirmed")?;
        *state=DesktopState::Closed;Ok(())
    }
    #[cfg(windows)]
    pub(crate) fn observed_registration(&self) -> Result<Option<Registration>, String> {
        match &*self
            .state
            .try_lock()
            .map_err(|_| "managed_desktop_unavailable")?
        {
            DesktopState::Registered { registration, .. } => Ok(Some(registration.clone())),
            _ => Ok(None),
        }
    }

    #[cfg(windows)]
    pub(crate) fn reviewed(
        installation: crate::desktop_bootstrap::DesktopInstall,
    ) -> std::io::Result<Self> {
        let (_, pins) = installation
            .pin_artifacts(std::time::Instant::now() + std::time::Duration::from_secs(30))?;
        Ok(Self {
            state: Mutex::new(DesktopState::Installed {
                installation,
                _pins: pins,
            }),
            epoch: Arc::new(AtomicU64::new(0)),
            browser_watcher: std::sync::atomic::AtomicBool::new(false),
            local_installation:Mutex::new(None),
            main_profile:(Mutex::new(MainProfile::Unbound),std::sync::Condvar::new()),
        })
    }
    fn registration(&self) -> Result<Registration, String> {
        #[cfg(windows)]startup_diagnostic(StartupDiagnostic::RegistrationRequested);
        #[cfg(windows)]self.wait_main_profile()?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| "managed_desktop_unavailable")?;
        match &*state {
            DesktopState::Unavailable | DesktopState::Closed => {
                return Err("managed_desktop_reviewed_driver_unavailable".into())
            }
            DesktopState::Registered { registration, .. } => return Ok(registration.clone()),
            #[cfg(windows)]
            DesktopState::Installed { installation, .. } => {
                let installation = installation.clone();
                let (registration, pins) = crate::desktop_bootstrap::bootstrap(
                    &installation,
                    std::time::Instant::now() + std::time::Duration::from_secs(30),
                )
                .map_err(|_| {startup_diagnostic(StartupDiagnostic::BootstrapRefused);"managed_desktop_reviewed_bootstrap_unconfirmed"})?;
                *state = DesktopState::Registered {
                    registration: registration.clone(),
                    installation,
                    _pins: pins,
                };
                Ok(registration)
            }
        }
    }
    /// The host (owner + engine) of `dead` has exited. Retire its registration and
    /// bootstrap a fresh host. Refused when the state is Closed (a deliberate quit)
    /// or when `dead` is no longer the current registration.
    #[cfg(windows)]
    fn restart_registration(&self, dead: &Registration) -> Result<Registration, String> {
        let mut state = self.state.lock().map_err(|_| "managed_desktop_unavailable")?;
        let DesktopState::Registered { registration, installation, _pins } = &mut *state else {
            return Err("managed_desktop_restart_refused".into());
        };
        if registration != dead {
            return Err("managed_desktop_restart_refused".into());
        }
        // The owner is gone. A failed retirement is not fatal: bootstrap decides on the file.
        let _ = crate::desktop_bootstrap::retire_registration(&installation.deployment_root, dead);
        let (fresh, pins) = crate::desktop_bootstrap::bootstrap(
            installation,
            std::time::Instant::now() + std::time::Duration::from_secs(30),
        )
        .map_err(|_| "managed_desktop_reviewed_bootstrap_unconfirmed")?;
        *registration = fresh.clone();
        *_pins = pins;
        // The old browser watcher ended with the old owner: allow a new one.
        self.browser_watcher.store(false, Ordering::SeqCst);
        Ok(fresh)
    }
}
fn trusted(window: &WebviewWindow) -> Result<(), String> {
    let origin = window.url().map_err(|_| "managed_desktop_origin_refused")?;
    if window.label() != "main"
        || !crate::main_origin_allowed(origin.origin().ascii_serialization().as_str())
    {
        return Err("managed_desktop_origin_refused".into());
    }
    Ok(())
}
#[cfg(windows)]
fn hex(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
#[cfg(windows)]
fn unhex(value: &str) -> Result<String, String> {
    if value.len() % 2 != 0 || value.len() > 32768 {
        return Err("managed_desktop_frame_refused".into());
    }
    let bytes = value
        .as_bytes()
        .chunks_exact(2)
        .map(|p| {
            let a = (p[0] as char)
                .to_digit(16)
                .ok_or("managed_desktop_frame_refused")?;
            let b = (p[1] as char)
                .to_digit(16)
                .ok_or("managed_desktop_frame_refused")?;
            Ok((a * 16 + b) as u8)
        })
        .collect::<Result<Vec<_>, &str>>()
        .map_err(str::to_string)?;
    String::from_utf8(bytes).map_err(|_| "managed_desktop_frame_refused".into())
}
#[cfg(windows)]
fn request(registration: &Registration, command: &[String]) -> Result<String, String> {
    request_at(
        registration,
        command,
        std::time::Instant::now() + std::time::Duration::from_secs(10),
    )
}
#[cfg(windows)]
pub(crate) fn request_at(
    registration: &Registration,
    command: &[String],
    deadline: std::time::Instant,
) -> Result<String, String> {
    use crate::supervisor::windows_owner::{private_owner_request, ProcessIdentity};
    #[allow(unused_imports)]
    use std::time::{Duration, Instant};
    let owner = ProcessIdentity {
        pid: registration.owner.pid,
        created_at: registration
            .owner
            .created_at
            .parse()
            .map_err(|_| "managed_desktop_owner_invalid")?,
    };
    let remaining = deadline
        .checked_duration_since(Instant::now())
        .ok_or("managed_desktop_deadline")?
        .as_millis()
        .min(30000);
    if remaining == 0 {
        return Err("managed_desktop_deadline".into());
    }
    let frame = [
        vec![
            "OWNER1".into(),
            registration.source_generation.to_string(),
            registration.generation.to_string(),
            remaining.to_string(),
        ],
        command.to_vec(),
    ]
    .concat()
    .join("\t");
    let reply = private_owner_request(&registration.pipe_name, &owner, &frame, deadline);
    #[cfg(debug_assertions)]
    if let Some(kind)=match command.first().map(String::as_str){Some("CLIENT_REBIND")=>Some("rebind"),Some("CLIENT_OFFER")=>Some("offer"),Some("CLIENT_CONNECTION")=>Some("connection"),Some("CLIENT_OBSERVE")=>Some("observe"),Some("CLIENT_ACK")=>Some("ack"),_=>None}{
        eprintln!("fixture_managed_native {kind} {}",match &reply{Ok(value)if value=="REFUSED"=>"refused",Ok(_)=>"accepted",Err(_)=>"transport_unconfirmed"});
    }
    let reply=reply.map_err(|_| "managed_desktop_owner_unconfirmed")?;
    if reply == "REFUSED" {
        return Err("managed_desktop_owner_unconfirmed".into());
    }
    Ok(reply)
}
#[cfg(windows)]
pub(crate) fn current(registration: &Registration) -> Result<(Registration, Offer), String> {
    current_at(
        registration,
        std::time::Instant::now() + std::time::Duration::from_secs(10),
    )
}
#[cfg(windows)]
pub(crate) fn current_at(
    registration: &Registration,
    deadline: std::time::Instant,
) -> Result<(Registration, Offer), String> {
    let roots = request_at(registration, &["ROOTS".into()], deadline)?;
    let roots: Vec<_> = roots.split(' ').collect();
    if roots.len() != 5
        || roots[0] != "ROOTS"
        || roots[3] != registration.source_file_id
        || roots[4] != registration.deployment_file_id
    {
        return Err("managed_desktop_roots_unconfirmed".into());
    }
    let directories=request_at(registration,&["DIRECTORIES".into()],deadline)?;
    let directories:Vec<_>=directories.split(' ').collect();
    if directories.len()!=6||directories[0]!="DIRECTORIES"||directories[3]!=registration.source_directory_file_id||directories[4]!=registration.deployment_directory_file_id||directories[5]!=registration.deployment_id{return Err("managed_desktop_directories_unconfirmed".into())}
    if request_at(registration, &["CLIENT_REBIND".into()], deadline)? != "CLIENT_BOUND" {
        return Err("managed_desktop_client_unconfirmed".into());
    }
    let text = request_at(registration, &["CLIENT_OFFER".into()], deadline)?;
    let offer: Offer = serde_json::from_str(&unhex(
        text.strip_prefix("OFFER ")
            .ok_or("managed_desktop_offer_unconfirmed")?,
    )?)
    .map_err(|_| "managed_desktop_offer_unconfirmed")?;
    if offer.version != 1
        || offer.client_tier != "desktop"
        || offer.owner != registration.owner
        || offer.source_generation < registration.source_generation
        || offer.lease_generation < registration.generation
    {
        return Err("managed_desktop_offer_stale".into());
    }
    let mut scoped = registration.clone();
    scoped.source_generation = offer.source_generation;
    scoped.generation = offer.lease_generation;
    Ok((scoped, offer))
}
#[cfg(windows)]
fn bound(registration: &Registration, expected: &Offer, command: &str) -> Result<String, String> {
    let (scoped, actual) = current(registration)?;
    if actual != *expected {
        return Err("managed_desktop_offer_stale".into());
    }
    request(
        &scoped,
        &[
            command.into(),
            hex(&actual.connection_ref),
            actual.generation.to_string(),
            actual.process.pid.to_string(),
            actual.process.created_at.clone(),
        ],
    )
}
async fn blocking<T: Send + 'static>(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
    run: impl FnOnce(Registration) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    trusted(&window)?;
    let app = window.app_handle().clone();
    let _ = state;
    tauri::async_runtime::spawn_blocking(move || {
        let registration = app.state::<NativeDesktopState>().registration()?;
        #[cfg(windows)]
        ensure_browser_watcher(app.clone(), registration.clone());
        run(registration)
    })
    .await
    .map_err(|_| "managed_desktop_unavailable".to_string())?
}
#[cfg(windows)]
fn wait_browser(
    registration: &Registration,
    id: &str,
    deadline: std::time::Instant,
) -> Result<(), String> {
    let reply = crate::supervisor::windows_owner::private_owner_request(
        &format!("{}-browser-wait", registration.pipe_name),
        &crate::supervisor::windows_owner::ProcessIdentity {
            pid: registration.owner.pid,
            created_at: registration
                .owner
                .created_at
                .parse()
                .map_err(|_| "browser_cleanup_unconfirmed")?,
        },
        &format!("WAIT {id}"),
        deadline,
    )
    .map_err(|_| "browser_cleanup_unconfirmed")?;
    if reply != format!("CLOSED {id}") {
        return Err("browser_cleanup_unconfirmed".into());
    }
    Ok(())
}
#[cfg(windows)]
fn drain_browser(registration: &Registration, deadline: std::time::Instant) -> Result<(), String> {
    let (scoped, _) = current_at(registration, deadline)?;
    let reply = request_at(&scoped, &["BROWSER_DRAIN".into()], deadline)?;
    if reply == "CLEAN" {
        return Ok(());
    }
    let id = reply
        .strip_prefix("DRAIN ")
        .ok_or("browser_cleanup_unconfirmed")?;
    wait_browser(&scoped, id, deadline)
}
#[cfg(windows)]
fn ensure_browser_watcher(app: tauri::AppHandle, registration: Registration) {
    use std::{
        sync::atomic::Ordering,
        time::{Duration, Instant},
    };
    if app
        .state::<NativeDesktopState>()
        .browser_watcher
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    std::thread::spawn(move || {
        let owner = crate::supervisor::windows_owner::ProcessIdentity {
            pid: registration.owner.pid,
            created_at: match registration.owner.created_at.parse() {
                Ok(value) => value,
                Err(_) => return,
            },
        };
        let mut revision = 0;
        loop {
            let reply = crate::supervisor::windows_owner::private_owner_request(
                &format!("{}-browser-events", registration.pipe_name),
                &owner,
                &format!("WATCH {revision}"),
                Instant::now() + Duration::from_secs(30),
            );
            let Ok(reply) = reply else {
                return;
            };
            if reply == "WAIT" {
                continue;
            }
            let p: Vec<_> = reply.split(' ').collect();
            if p.len() != 8 || p[0] != "DRAIN" {
                return;
            }
            let Ok(next) = p[1].parse::<u64>() else {
                return;
            };
            if next <= revision {
                return;
            }
            revision = next;
            let outcome = tauri::async_runtime::block_on(crate::browser::close_automation(
                &app,
                Instant::now() + Duration::from_secs(25),
            ));
            let closed = matches!(outcome, Ok(crate::browser::BrowserPageDrain::Closed { .. }));
            let frame = format!(
                "CONFIRM {} {} {} {} {} {} {}",
                p[2],
                p[3],
                p[4],
                p[5],
                p[6],
                p[7],
                if closed { "closed" } else { "unknown" }
            );
            let confirmation = crate::supervisor::windows_owner::private_owner_request(
                &format!("{}-browser-confirm", registration.pipe_name),
                &owner,
                &frame,
                Instant::now() + Duration::from_secs(3),
            );
            if !matches!(confirmation.as_deref(), Ok("CONFIRMED")) {
                return;
            }
        }
    });
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum DesktopEvent {
    Offer { revision: u64, offer: Offer },
    Released { revision: u64, offer: Offer },
    Failed { code: String },
    /// The host was replaced by a fresh owner and engine. Revisions restart at 1.
    Restarted,
}
/// Wait the guard's backoff, then restart the host. None means: give up (guard
/// exhausted, disconnect during the wait, state Closed or bootstrap failed).
#[cfg(windows)]
fn restart_host(
    app: &tauri::AppHandle,
    epoch: &AtomicU64,
    generation: u64,
    guard: &mut crate::host_restart::RestartGuard,
    dead: &Registration,
) -> Option<Registration> {
    use crate::host_restart::Decision;
    use std::time::{Duration, Instant};
    let Decision::Restart { after } = guard.on_exit(Instant::now()) else {
        return None;
    };
    let until = Instant::now() + after;
    while Instant::now() < until {
        if epoch.load(Ordering::SeqCst) != generation {
            return None;
        }
        std::thread::sleep(Duration::from_millis(100).min(until - Instant::now()));
    }
    if epoch.load(Ordering::SeqCst) != generation {
        return None;
    }
    app.state::<NativeDesktopState>().restart_registration(dead).ok()
}
#[tauri::command]
pub async fn managed_desktop_connect(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
    facts: Channel<DesktopEvent>,
) -> Result<(), String> {
    #[cfg(windows)]startup_diagnostic(StartupDiagnostic::ConnectRequested);
    trusted(&window).map_err(|error|{#[cfg(windows)]startup_diagnostic(StartupDiagnostic::ConnectTrustRefused);error})?;
    let app = window.app_handle().clone();
    let epoch = state.epoch.clone();
    let generation = epoch.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let registration = app.state::<NativeDesktopState>().registration().map_err(|error|{#[cfg(windows)]startup_diagnostic(StartupDiagnostic::ConnectRegistrationRefused);error})?;
        #[cfg(windows)]
        ensure_browser_watcher(app.clone(), registration.clone());
        #[cfg(windows)]
        std::thread::spawn(move || {
            use crate::supervisor::windows_owner::{private_owner_request, ProcessIdentity};
            use std::time::{Duration, Instant};
            let mut registration = registration;
            let mut guard = crate::host_restart::RestartGuard::new();
            let mut cursor = 0;
            while epoch.load(Ordering::SeqCst) == generation {
                let Ok(birth) = registration.owner.created_at.parse() else {
                    return;
                };
                let owner = ProcessIdentity {
                    pid: registration.owner.pid,
                    created_at: birth,
                };
                // The host died or answered badly: restart it, or give up with Failed.
                macro_rules! host_exited {
                    () => {{
                        match restart_host(&app, &epoch, generation, &mut guard, &registration) {
                            Some(fresh) => {
                                registration = fresh;
                                cursor = 0;
                                ensure_browser_watcher(app.clone(), registration.clone());
                                if facts.send(DesktopEvent::Restarted).is_err() {
                                    break;
                                }
                                continue;
                            }
                            None => {
                                if epoch.load(Ordering::SeqCst) == generation {
                                    let _ = facts.send(DesktopEvent::Failed {
                                        code: "owner_unconfirmed".into(),
                                    });
                                }
                                break;
                            }
                        }
                    }};
                }
                let reply = private_owner_request(
                    &format!("{}-desktop", registration.pipe_name),
                    &owner,
                    &format!("WAIT {cursor}"),
                    Instant::now() + Duration::from_secs(30),
                );
                if epoch.load(Ordering::SeqCst) != generation {
                    break;
                }
                match reply {
                    Ok(reply) if reply == "WAIT" => continue,
                    Ok(reply) => {
                        let event = reply
                            .strip_prefix("EVENT ")
                            .and_then(|value| unhex(value).ok())
                            .and_then(|value| serde_json::from_str::<DesktopEvent>(&value).ok());
                        let Some(event) = event else {
                            host_exited!();
                        };
                        let revision = match &event {
                            DesktopEvent::Offer { revision, offer }
                            | DesktopEvent::Released { revision, offer }
                                if offer.owner == registration.owner
                                    && offer.client_tier == "desktop" =>
                            {
                                *revision
                            }
                            _ => {
                                host_exited!();
                            }
                        };
                        if revision <= cursor {
                            continue;
                        }
                        cursor = revision;
                        if let DesktopEvent::Released { offer, .. } = &event {
                            let mut scoped = registration.clone();
                            scoped.source_generation = offer.source_generation;
                            scoped.generation = offer.lease_generation;
                            let deadline = Instant::now() + Duration::from_secs(30);
                            if drain_browser(&scoped, deadline).is_ok() {
                                let _ = request_at(&scoped, &["BROWSER_ROTATE".into()], deadline);
                            }
                        }
                        #[cfg(debug_assertions)]
                        let released=matches!(&event,DesktopEvent::Released{..});
                        if facts.send(event).is_err() {
                            break;
                        }
                        #[cfg(debug_assertions)]
                        if released{eprintln!("fixture_managed_event released");}
                    }
                    Err(_) => {
                        host_exited!();
                    }
                }
            }
        });
        #[cfg(not(windows))]
        {
            let _ = (registration, epoch, generation, facts);
            return Err("managed_desktop_platform_unsupported".into());
        }
        Ok(())
    })
    .await
    .map_err(|_| "managed_desktop_unavailable".to_string())?
}
#[tauri::command]
pub async fn managed_desktop_disconnect(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
) -> Result<(), String> {
    trusted(&window)?;
    state.epoch.fetch_add(1, Ordering::SeqCst);
    #[cfg(windows)]
    if let Some(registration) = state.observed_registration()? {
        tauri::async_runtime::spawn_blocking(move || {
            request_at(
                &registration,
                &["BROWSER_DRAIN".into()],
                std::time::Instant::now() + std::time::Duration::from_secs(30),
            )
        })
        .await
        .map_err(|_| "managed_desktop_unavailable")??;
    }
    Ok(())
}
#[tauri::command]
pub async fn managed_desktop_bootstrap(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
) -> Result<Offer, String> {
    #[cfg(windows)]startup_diagnostic(StartupDiagnostic::BootstrapRequested);
    blocking(window, state, |registration| {
        #[cfg(windows)]
        {
            return current(&registration).map(|(_, offer)| offer);
        }
        #[cfg(not(windows))]
        {
            let _ = registration;
            Err("managed_desktop_platform_unsupported".into())
        }
    })
    .await
}
#[tauri::command]
pub async fn managed_desktop_resolve(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
    offer: Offer,
) -> Result<serde_json::Value, String> {
    blocking(window, state, move |registration| {
        #[cfg(windows)]
        {
            let reply = bound(&registration, &offer, "CLIENT_CONNECTION")?;
            let parts: Vec<_> = reply.split(' ').collect();
            if parts.len() != 3 || parts[0] != "CONNECTION" {
                return Err("managed_desktop_connection_unconfirmed".into());
            }
            let meta: serde_json::Value = serde_json::from_str(&unhex(parts[1])?)
                .map_err(|_| "managed_desktop_connection_unconfirmed")?;
            let port = meta
                .get("port")
                .and_then(serde_json::Value::as_u64)
                .filter(|p| *p > 0 && *p <= 65535)
                .ok_or("managed_desktop_connection_unconfirmed")?;
            let token = unhex(parts[2])?;
            if token.is_empty() || token.len() > 4096 {
                return Err("managed_desktop_connection_unconfirmed".into());
            }
            return Ok(
                serde_json::json!({"baseUrl":format!("http://127.0.0.1:{port}"),"token":token}),
            );
        }
        #[cfg(not(windows))]
        {
            let _ = (registration, offer);
            Err("managed_desktop_platform_unsupported".into())
        }
    })
    .await
}
#[tauri::command]
pub async fn managed_desktop_ack(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
    offer: Offer,
) -> Result<serde_json::Value, String> {
    blocking(window,state,move |registration| {
        #[cfg(windows)] {
            let reply=bound(&registration,&offer,"CLIENT_ACK")?;
            let saved:Offer=serde_json::from_str(&unhex(reply.strip_prefix("ACK ").ok_or("managed_desktop_ack_unconfirmed")?)?).map_err(|_| "managed_desktop_ack_unconfirmed")?;
            if saved!=offer{return Err("managed_desktop_ack_unconfirmed".into());}
            return Ok(serde_json::json!({"connectionRef":saved.connection_ref,"generation":saved.generation,"process":saved.process,"context":saved.context}));
        }
        #[cfg(not(windows))] { let _=(registration,offer); Err("managed_desktop_platform_unsupported".into()) }
    }).await
}
#[tauri::command]
pub async fn managed_desktop_observe(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
    offer: Offer,
) -> Result<serde_json::Value, String> {
    blocking(window, state, move |registration| {
        #[cfg(windows)]
        {
            let reply = bound(&registration, &offer, "CLIENT_OBSERVE")?;
            let parts:Vec<_>=reply.split(' ').collect();if parts.len()!=3||parts[0]!="OBSERVATION"||!matches!(parts[1],"0"|"1"){return Err("managed_desktop_observation_unconfirmed".into());}
            let value: serde_json::Value = serde_json::from_str(&unhex(parts[2])?)
            .map_err(|_| "managed_desktop_observation_unconfirmed")?;
            if value.get("ok") != Some(&serde_json::Value::Bool(true))
                || value.get("kind").and_then(serde_json::Value::as_str) != Some("observe")
                || value.get("receipt_id").and_then(serde_json::Value::as_str)
                    != Some(&offer.connection_ref)
                || value.get("generation").and_then(serde_json::Value::as_u64)
                    != Some(offer.generation)
            {
                return Err("managed_desktop_observation_unconfirmed".into());
            }
            let data = value
                .get("data")
                .ok_or("managed_desktop_observation_unconfirmed")?;
            let phase = data
                .get("phase")
                .and_then(serde_json::Value::as_str)
                .filter(|p| matches!(*p, "probation" | "open"))
                .ok_or("managed_desktop_observation_unconfirmed")?;
            let accepted = data
                .get("accepted_user_writes")
                .and_then(serde_json::Value::as_bool)
                .ok_or("managed_desktop_observation_unconfirmed")?;
            return Ok(serde_json::json!({"phase":phase,"acceptedUserWrites":accepted,"releaseConfirmed":parts[1]=="1"}));
        }
        #[cfg(not(windows))]
        {
            let _ = (registration, offer);
            Err("managed_desktop_platform_unsupported".into())
        }
    })
    .await
}
#[tauri::command]
pub async fn managed_desktop_shutdown(
    window: WebviewWindow,
    state: State<'_, NativeDesktopState>,
) -> Result<(), String> {
    let app=window.app_handle().clone();
    blocking(window, state, move |registration| {
        #[cfg(windows)]
        {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
            drain_browser(&registration, deadline)?;
            let (scoped, _) = current(&registration)?;
            let local=app.state::<NativeDesktopState>().is_local()?;
            let owner=if local{Some(crate::supervisor::windows_owner::DesktopClient::open(&crate::supervisor::windows_owner::ProcessIdentity{pid:scoped.owner.pid,created_at:scoped.owner.created_at.parse().map_err(|_|"managed_desktop_exit_unconfirmed")?}).map_err(|_|"managed_desktop_exit_unconfirmed")?)}else{None};
            if request(&scoped, &["SHUTDOWN".into()])? != "CLOSED" {
                return Err("managed_desktop_exit_unconfirmed".into());
            }
            if let Some(owner)=owner{
                owner.wait_exited(deadline).map_err(|_|"managed_desktop_exit_unconfirmed")?;
                app.state::<NativeDesktopState>().retire_local(&registration)?;
            }
            return Ok(());
        }
        #[cfg(not(windows))]
        {
            let _ = registration;
            Err("managed_desktop_platform_unsupported".into())
        }
    })
    .await
}
