//! Browser-only private custody. No descriptors, journals or renderer results contain its credential.
use super::native::{
    managed_engine::{ManagedEngine, ProcessGuard},
    reviewed_artifact::{digest, random_reference},
    windows_owner::{DesktopClient, ProcessIdentity, RestrictedPipe},
};
use std::{
    fs::OpenOptions,
    io,
    os::windows::fs::OpenOptionsExt,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};
pub type DesktopClientSlot = Arc<Mutex<Option<DesktopClient>>>;
#[derive(Clone)]
pub struct Bootstrap {
    pub instance_id: String,
    pub epoch: u64,
    capability: String,
}
impl Bootstrap {
    pub fn json(&self) -> String {
        format!(
            "{{\"controller_instance_id\":\"{}\",\"controller_epoch\":{},\"capability\":\"{}\"}}",
            self.instance_id, self.epoch, self.capability
        )
    }
    pub fn reference_json(&self) -> String {
        format!(
            "{{\"controller_instance_id\":\"{}\",\"controller_epoch\":{}}}",
            self.instance_id, self.epoch
        )
    }
    pub fn private_frame(&self) -> String {
        format!(
            "{} {} {}",
            hex(&self.instance_id),
            self.epoch,
            self.capability
        )
    }
}
struct Assertion {
    reference: Option<(String, u64)>,
    capability: Option<String>,
    engine: Option<ProcessGuard>,
    phase: BrowserPhase,
    endpoint: Option<CleanupEndpoint>,
}
#[derive(Clone)]
struct CleanupEndpoint { sg:u64, dg:u64, connection:String, generation:u64, listening:String }
#[derive(Clone, Copy, PartialEq)]
enum BrowserPhase {
    Revoked,
    Active,
    Closing,
}
impl BrowserPhase {
    fn permits(self, cleanup: bool) -> bool {
        self == Self::Active || (cleanup && self == Self::Closing)
    }
}
#[derive(Clone)]
struct DrainBinding {
    id: String,
    sg: u64,
    dg: u64,
    generation: u64,
    engine: ProcessIdentity,
    desktop: ProcessIdentity,
}
enum DrainPhase {
    Idle,
    Requested(DrainBinding),
    NativeClosed(DrainBinding),
    HostClosed(DrainBinding),
    Closed(DrainBinding),
    Unknown(DrainBinding),
}
impl DrainPhase {
    fn binding(&self) -> Option<&DrainBinding> {
        match self {
            Self::Idle => None,
            Self::Requested(b)
            | Self::NativeClosed(b)
            | Self::HostClosed(b)
            | Self::Closed(b)
            | Self::Unknown(b) => Some(b),
        }
    }
    fn native_result(&self, closed: bool) -> io::Result<Self> {
        let binding = self.binding().ok_or_else(failure)?.clone();
        if matches!(self, Self::Closed(_)) {
            return if closed {
                Ok(Self::Closed(binding))
            } else {
                Err(failure())
            };
        }
        if !closed {
            return Ok(Self::Unknown(binding));
        }
        Ok(if matches!(self, Self::HostClosed(_)) {
            Self::Closed(binding)
        } else {
            Self::NativeClosed(binding)
        })
    }
    fn host_result(&self, id: &str) -> io::Result<Self> {
        let binding = self
            .binding()
            .filter(|b| b.id == id)
            .ok_or_else(failure)?
            .clone();
        match self {
            Self::Requested(_) | Self::HostClosed(_) => Ok(Self::HostClosed(binding)),
            Self::NativeClosed(_) | Self::Closed(_) => Ok(Self::Closed(binding)),
            _ => Err(failure()),
        }
    }
}
struct DrainState {
    revision: u64,
    phase: DrainPhase,
}
type Drain = Arc<(Mutex<DrainState>, Condvar)>;
pub struct BrowserCustody {
    client: DesktopClientSlot,
    assertion: Arc<Mutex<Assertion>>,
    bootstrap: Option<Bootstrap>,
    epoch: u64,
    pub owner_ref: String,
    drain: Drain,
}
fn failure() -> io::Error {
    io::Error::other("browser_controller_unavailable")
}
fn hex(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn unhex(value: &str) -> Option<String> {
    if value.len() > 1024 || value.len() % 2 != 0 {
        return None;
    }
    String::from_utf8(
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|p| {
                Some((((p[0] as char).to_digit(16)?) * 16 + (p[1] as char).to_digit(16)?) as u8)
            })
            .collect::<Option<Vec<_>>>()?,
    )
    .ok()
}
fn quoted(value: &str) -> String {
    let mut result = String::from("\"");
    for c in value.chars() {
        match c {
            '"' => result.push_str("\\\""),
            '\\' => result.push_str("\\\\"),
            '\n' => result.push_str("\\n"),
            '\r' => result.push_str("\\r"),
            '\t' => result.push_str("\\t"),
            c if c < ' ' => result.push_str(&format!("\\u{:04x}", c as u32)),
            c => result.push(c),
        }
    }
    result.push('"');
    result
}
fn drain_service(
    pipe: &str,
    client: DesktopClientSlot,
    assertion: Arc<Mutex<Assertion>>,
) -> io::Result<Drain> {
    let mut events = RestrictedPipe::create(&format!("{pipe}-browser-events"))?;
    let mut waits = RestrictedPipe::create(&format!("{pipe}-browser-wait"))?;
    let mut confirms = RestrictedPipe::create(&format!("{pipe}-browser-confirm"))?;
    let drain: Drain = Arc::new((
        Mutex::new(DrainState {
            revision: 0,
            phase: DrainPhase::Idle,
        }),
        Condvar::new(),
    ));
    let publisher = drain.clone();
    thread::spawn(move || loop {
        let _ = events.exchange(Instant::now() + Duration::from_secs(31), |frame| {
            let Some(after) = frame
                .strip_prefix("WATCH ")
                .and_then(|v| v.parse::<u64>().ok())
            else {
                return "REFUSED".into();
            };
            let Ok(state) = publisher.0.lock() else {
                return "REFUSED".into();
            };
            let Ok((state, _)) =
                publisher
                    .1
                    .wait_timeout_while(state, Duration::from_secs(25), |s| {
                        s.revision <= after
                            || !matches!(
                                s.phase,
                                DrainPhase::Requested(_) | DrainPhase::HostClosed(_)
                            )
                    })
            else {
                return "REFUSED".into();
            };
            match &state.phase {
                DrainPhase::Requested(b) | DrainPhase::HostClosed(b) if state.revision > after => {
                    format!(
                        "DRAIN {} {} {} {} {} {} {}",
                        state.revision,
                        b.id,
                        b.sg,
                        b.dg,
                        b.generation,
                        b.engine.pid,
                        b.engine.created_at
                    )
                }
                _ => "WAIT".into(),
            }
        });
    });
    let publisher = drain.clone();
    thread::spawn(move || loop {
        let _=waits.exchange(Instant::now()+Duration::from_secs(31),|frame|{
        let Some(id)=frame.strip_prefix("WAIT ")else{return "REFUSED".into();};let Ok(state)=publisher.0.lock()else{return "REFUSED".into();};
        let done=|s:&DrainState|matches!(&s.phase,DrainPhase::Closed(b)|DrainPhase::Unknown(b)if b.id==id);
        let Ok((state,_))=publisher.1.wait_timeout_while(state,Duration::from_secs(25),|s|!done(s))else{return "REFUSED".into();};
        match &state.phase{DrainPhase::Closed(b)if b.id==id=>format!("CLOSED {id}"),_=>format!("UNKNOWN {id}")}
    });
    });
    let publisher = drain.clone();
    thread::spawn(move || loop {
        let _ =
            confirms.exchange_from(Instant::now() + Duration::from_secs(31), |frame, caller| {
                let p: Vec<_> = frame.split(' ').collect();
                if p.len() != 8 || p[0] != "CONFIRM" || !matches!(p[7], "closed" | "unknown") {
                    return "REFUSED".into();
                }
                let Ok(client) = client.lock() else {
                    return "REFUSED".into();
                };
                if !client.as_ref().is_some_and(|c| c.accepts(&caller)) {
                    return "REFUSED".into();
                }
                let Ok(mut authority) = assertion.lock() else {
                    return "REFUSED".into();
                };
                let Ok(mut state) = publisher.0.lock() else {
                    return "REFUSED".into();
                };
                let binding = match &state.phase {
                    DrainPhase::Requested(b)
                    | DrainPhase::NativeClosed(b)
                    | DrainPhase::HostClosed(b)
                    | DrainPhase::Unknown(b)
                    | DrainPhase::Closed(b)
                        if b.id == p[1] =>
                    {
                        b.clone()
                    }
                    _ => return "REFUSED".into(),
                };
                if binding.desktop != caller
                    || p[2].parse::<u64>().ok() != Some(binding.sg)
                    || p[3].parse::<u64>().ok() != Some(binding.dg)
                    || p[4].parse::<u64>().ok() != Some(binding.generation)
                    || p[5].parse::<u32>().ok() != Some(binding.engine.pid)
                    || p[6].parse::<u64>().ok() != Some(binding.engine.created_at)
                {
                    return "REFUSED".into();
                }
                if matches!(state.phase, DrainPhase::Closed(_)) {
                    return if p[7] == "closed" {
                        "CONFIRMED".into()
                    } else {
                        "REFUSED".into()
                    };
                }
                if authority.phase != BrowserPhase::Closing
                    || !authority
                        .engine
                        .as_ref()
                        .is_some_and(|e| e.is_running() && e.identity() == binding.engine)
                {
                    return "REFUSED".into();
                }
                let Ok(next) = state.phase.native_result(p[7] == "closed") else {
                    return "REFUSED".into();
                };
                if matches!(next, DrainPhase::Closed(_)) {
                    authority.phase = BrowserPhase::Revoked;
                    authority.capability = None;
                }
                state.phase = next;
                publisher.1.notify_all();
                "CONFIRMED".into()
            });
    });
    Ok(drain)
}
impl BrowserCustody {
    pub fn new(pipe: &str, owner: &ProcessIdentity, client: DesktopClientSlot) -> io::Result<Self> {
        let mut endpoint = RestrictedPipe::create(&format!("{pipe}-browser"))?;
        let assertion = Arc::new(Mutex::new(Assertion {
            reference: None,
            capability: None,
            engine: None,
            phase: BrowserPhase::Revoked,
            endpoint: None,
        }));
        let guard = assertion.clone();
        let desktop = client.clone();
        thread::spawn(move || loop {
            let _ = endpoint.exchange_from(
                Instant::now() + Duration::from_secs(31),
                |frame, caller| {
                    let p: Vec<_> = frame.split(' ').collect();
                    if p.len() != 4 || !matches!(p[0], "ASSERT" | "ASSERT_CLEANUP") {
                        return "REFUSED".into();
                    }
                    let Some(id) = unhex(p[1]) else {
                        return "REFUSED".into();
                    };
                    let Ok(epoch) = p[2].parse::<u64>() else {
                        return "REFUSED".into();
                    };
                    let Ok(client) = desktop.lock() else {
                        return "REFUSED".into();
                    };
                    let Ok(state) = guard.lock() else {
                        return "REFUSED".into();
                    };
                    let valid = state.capability.as_ref().is_some_and(|secret| {
                        secret.len() == p[3].len()
                            && secret
                                .as_bytes()
                                .iter()
                                .zip(p[3].as_bytes())
                                .fold(0u8, |difference, (a, b)| difference | (a ^ b))
                                == 0
                    });
                    let active = valid
                        && state.phase.permits(p[0] == "ASSERT_CLEANUP")
                        && state.reference.as_ref() == Some(&(id.clone(), epoch))
                        && client.as_ref().is_some_and(|client| client.is_running())
                        && state.engine.as_ref().is_some_and(|engine| {
                            engine.is_running()
                                && (engine.contains_process(&caller).unwrap_or(false)
                                    || client
                                        .as_ref()
                                        .is_some_and(|client| client.accepts(&caller)))
                        });
                    format!(
                        "{} {} {epoch}",
                        if active { "ACTIVE" } else { "INACTIVE" },
                        hex(&id)
                    )
                },
            );
        });
        let drain = drain_service(pipe, client.clone(), assertion.clone())?;
        // Cleanup never recurses into the main pipe while that owner awaits Host drain.
        let mut cleanup_endpoint=RestrictedPipe::create(&format!("{pipe}-browser-cleanup"))?;
        let cleanup_guard=assertion.clone();let cleanup_desktop=client.clone();let cleanup_drain=drain.clone();
        thread::spawn(move||loop{
            let _=cleanup_endpoint.exchange_from(Instant::now()+Duration::from_secs(31),|frame,caller|{
                let p:Vec<_>=frame.split(' ').collect();
                let Ok(client)=cleanup_desktop.lock()else{return "REFUSED".into()};
                let Ok(state)=cleanup_guard.lock()else{return "REFUSED".into()};
                if !state.phase.permits(true)||!client.as_ref().is_some_and(|c|c.is_running()&&c.accepts(&caller)){return "REFUSED".into()}
                let Some(engine)=state.engine.as_ref().filter(|e|e.is_running())else{return "REFUSED".into()};
                let(Some(endpoint),Some((reference,epoch)),Some(capability))=(&state.endpoint,&state.reference,&state.capability)else{return "REFUSED".into()};
                let birth=engine.identity();
                if state.phase==BrowserPhase::Closing{
                    let Ok(drain)=cleanup_drain.0.lock()else{return "REFUSED".into()};
                    if !drain.phase.binding().is_some_and(|b|b.desktop==caller&&b.engine==birth&&b.sg==endpoint.sg&&b.dg==endpoint.dg&&b.generation==endpoint.generation){return "REFUSED".into()}
                }
                let scope=format!("{} {} {} {} {} {} {} {}",endpoint.sg,endpoint.dg,hex(&endpoint.connection),endpoint.generation,birth.pid,birth.created_at,hex(reference),epoch);
                if p.len()==1&&p[0]=="OBSERVE"{return format!("SCOPE {scope}")}
                if frame!=format!("PRIVATE {scope}"){return "REFUSED".into()}
                format!("BROWSER {} {} {} {} {} {}",hex(reference),epoch,capability,hex(&endpoint.listening),birth.pid,birth.created_at)
            });
        });
        let program = std::env::current_exe()?;
        let mut image = OpenOptions::new().read(true).share_mode(1).open(&program)?;
        let hash = digest(&mut image, Instant::now() + Duration::from_secs(5))?;
        let owner_ref=format!("{{\"program\":{},\"program_digest\":\"{hash}\",\"pipe_name\":\"{pipe}-browser\",\"owner\":{{\"pid\":{},\"created_at\":\"{}\"}}}}",quoted(program.to_str().ok_or_else(failure)?),owner.pid,owner.created_at);
        Ok(Self {
            client,
            assertion,
            bootstrap: None,
            epoch: 0,
            owner_ref,
            drain,
        })
    }
    pub fn rotate(&mut self) -> io::Result<Option<String>> {
        if self.assertion.lock().map_err(|_| failure())?.phase != BrowserPhase::Revoked {
            return Err(failure());
        }
        if self.client.lock().map_err(|_| failure())?.is_none() {
            return Ok(None);
        }
        self.epoch = self
            .epoch
            .checked_add(1)
            .filter(|n| *n <= 9_007_199_254_740_991)
            .ok_or_else(failure)?;
        let bootstrap = Bootstrap {
            instance_id: format!("native-{}", random_reference()?),
            epoch: self.epoch,
            capability: random_reference()?,
        };
        let mut state = self.assertion.lock().map_err(|_| failure())?;
        state.reference = Some((bootstrap.instance_id.clone(), bootstrap.epoch));
        state.capability = Some(bootstrap.capability.clone());
        state.phase = BrowserPhase::Revoked;
        let json = bootstrap.json();
        self.bootstrap = Some(bootstrap);
        Ok(Some(json))
    }
    pub fn bind(&self, engine: &ManagedEngine) -> io::Result<()> {
        let mut state = self.assertion.lock().map_err(|_| failure())?;
        if !state.engine.as_ref().is_some_and(|prior|prior.identity()==engine.identity()){state.endpoint=None;}
        state.engine = Some(engine.guard()?);
        state.phase = if self.bootstrap.is_some() {
            BrowserPhase::Active
        } else {
            BrowserPhase::Revoked
        };
        Ok(())
    }
    pub fn publish_cleanup_scope(&self,sg:u64,dg:u64,connection:&str,generation:u64,listening:&str)->io::Result<()> {
        if sg==0||dg==0||generation==0||connection.is_empty()||connection.len()>128||listening.is_empty()||listening.len()>32768{return Err(failure())}
        self.assertion.lock().map_err(|_|failure())?.endpoint=Some(CleanupEndpoint{sg,dg,connection:connection.into(),generation,listening:listening.into()});Ok(())
    }
    pub fn invalidate_cleanup_scope(&self)->io::Result<()>{self.assertion.lock().map_err(|_|failure())?.endpoint=None;Ok(())}
    pub fn revoke(&mut self) -> io::Result<Option<String>> {
        let mut state = self.assertion.lock().map_err(|_| failure())?;
        state.phase = BrowserPhase::Revoked;
        state.capability = None;
        Ok(self
            .bootstrap
            .take()
            .map(|bootstrap| bootstrap.reference_json()))
    }
    pub fn bootstrap(&self) -> Option<Bootstrap> {
        self.bootstrap.clone()
    }
    pub fn close_inputs(&mut self) -> io::Result<bool> {
        let mut state = self.assertion.lock().map_err(|_| failure())?;
        if state.phase == BrowserPhase::Active {
            state.phase = BrowserPhase::Closing;
        }
        Ok(state.phase == BrowserPhase::Closing)
    }
    pub fn pending_cleanup(&self) -> io::Result<bool> {
        Ok(self.assertion.lock().map_err(|_| failure())?.phase == BrowserPhase::Closing)
    }
    pub fn requires_cleanup(&self) -> io::Result<bool> {
        Ok(self.assertion.lock().map_err(|_| failure())?.phase != BrowserPhase::Revoked)
    }
    pub fn cleanup_completed(&self, id: &str) -> io::Result<bool> {
        Ok(
            matches!(&self.drain.0.lock().map_err(|_|failure())?.phase,DrainPhase::Closed(binding)if binding.id==id),
        )
    }
    pub fn host_closed(&self, id: &str) -> io::Result<()> {
        let mut authority = self.assertion.lock().map_err(|_| failure())?;
        let mut state = self.drain.0.lock().map_err(|_| failure())?;
        let next = state.phase.host_result(id)?;
        if matches!(next, DrainPhase::Closed(_)) {
            authority.phase = BrowserPhase::Revoked;
            authority.capability = None;
        }
        state.phase = next;
        self.drain.1.notify_all();
        Ok(())
    }
    pub fn begin_cleanup(
        &mut self,
        engine: &ManagedEngine,
        sg: u64,
        dg: u64,
        generation: u64,
    ) -> io::Result<Option<String>> {
        if self.bootstrap.is_none() {
            return Ok(None);
        }
        let client = self.client.lock().map_err(|_| failure())?;
        let desktop = client.as_ref().ok_or_else(failure)?;
        let mut authority = self.assertion.lock().map_err(|_| failure())?;
        let mut state = self.drain.0.lock().map_err(|_| failure())?;
        if let DrainPhase::Closed(binding) = &state.phase {
            if binding.engine == engine.identity() && authority.phase == BrowserPhase::Revoked {
                return Ok(Some(binding.id.clone()));
            }
        }
        if let DrainPhase::Requested(binding)
        | DrainPhase::NativeClosed(binding)
        | DrainPhase::HostClosed(binding) = &state.phase
        {
            if binding.engine == engine.identity() && binding.sg == sg && binding.dg == dg {
                return Ok(Some(binding.id.clone()));
            }
            return Err(failure());
        }
        authority.phase = BrowserPhase::Closing;
        if !desktop.is_running() || !engine.main_running() {
            return Err(failure());
        }
        let id = match &state.phase {
            DrainPhase::Unknown(binding)
                if binding.engine == engine.identity() && binding.sg == sg && binding.dg == dg =>
            {
                binding.id.clone()
            }
            _ => format!("drain-{}", random_reference()?),
        };
        state.revision = state.revision.checked_add(1).ok_or_else(failure)?;
        state.phase = DrainPhase::Requested(DrainBinding {
            id: id.clone(),
            sg,
            dg,
            generation,
            engine: engine.identity(),
            desktop: desktop.identity(),
        });
        self.drain.1.notify_all();
        Ok(Some(id))
    }
    pub fn assert_desktop(&self, caller: &ProcessIdentity) -> io::Result<()> {
        if !self
            .client
            .lock()
            .map_err(|_| failure())?
            .as_ref()
            .is_some_and(|client| client.accepts(caller))
        {
            return Err(failure());
        }
        Ok(())
    }
    #[allow(dead_code)]
    pub fn private(&self, caller: &ProcessIdentity) -> io::Result<(Bootstrap, ProcessIdentity)> {
        self.private_for(caller, false)
    }
    pub fn private_for(
        &self,
        caller: &ProcessIdentity,
        cleanup: bool,
    ) -> io::Result<(Bootstrap, ProcessIdentity)> {
        let client = self.client.lock().map_err(|_| failure())?;
        if !client.as_ref().is_some_and(|client| client.accepts(caller)) {
            return Err(failure());
        }
        let state = self.assertion.lock().map_err(|_| failure())?;
        let engine = state
            .engine
            .as_ref()
            .filter(|engine| engine.is_running())
            .ok_or_else(failure)?;
        if !state.phase.permits(cleanup) {
            return Err(failure());
        }
        Ok((
            self.bootstrap.clone().ok_or_else(failure)?,
            engine.identity(),
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn requested() -> DrainPhase {
        DrainPhase::Requested(DrainBinding {
            id: "operation".into(),
            sg: 1,
            dg: 2,
            generation: 3,
            engine: ProcessIdentity {
                pid: 4,
                created_at: 5,
            },
            desktop: ProcessIdentity {
                pid: 6,
                created_at: 7,
            },
        })
    }
    #[test]
    fn cleanup_requires_both_independent_confirmations_in_either_order() {
        let native = requested().native_result(true).unwrap();
        assert!(!matches!(native, DrainPhase::Closed(_)));
        assert!(matches!(
            native.host_result("operation").unwrap(),
            DrainPhase::Closed(_)
        ));
        let host = requested().host_result("operation").unwrap();
        assert!(!matches!(host, DrainPhase::Closed(_)));
        assert!(matches!(
            host.native_result(true).unwrap(),
            DrainPhase::Closed(_)
        ));
    }
    #[test]
    fn unknown_and_foreign_receipts_never_close_or_downgrade() {
        let unknown = requested().native_result(false).unwrap();
        assert!(unknown.host_result("operation").is_err());
        assert!(requested().host_result("foreign").is_err());
        let closed = requested()
            .native_result(true)
            .unwrap()
            .host_result("operation")
            .unwrap();
        assert!(closed.native_result(false).is_err());
        assert!(matches!(
            closed.native_result(true).unwrap(),
            DrainPhase::Closed(_)
        ));
    }
    #[test]
    fn retiring_credentials_never_authorize_input() {
        for (phase, input, cleanup) in [
            (BrowserPhase::Active, true, true),
            (BrowserPhase::Closing, false, true),
            (BrowserPhase::Revoked, false, false),
        ] {
            assert_eq!(phase.permits(false), input);
            assert_eq!(phase.permits(true), cleanup);
        }
    }
}
