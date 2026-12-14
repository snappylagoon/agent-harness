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
    sync::{Arc, Mutex},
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
    active: bool,
}
pub struct BrowserCustody {
    client: DesktopClientSlot,
    assertion: Arc<Mutex<Assertion>>,
    bootstrap: Option<Bootstrap>,
    epoch: u64,
    pub owner_ref: String,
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
impl BrowserCustody {
    pub fn new(pipe: &str, owner: &ProcessIdentity, client: DesktopClientSlot) -> io::Result<Self> {
        let mut endpoint = RestrictedPipe::create(&format!("{pipe}-browser"))?;
        let assertion = Arc::new(Mutex::new(Assertion {
            reference: None,
            capability: None,
            engine: None,
            active: false,
        }));
        let guard = assertion.clone();
        let desktop = client.clone();
        thread::spawn(move || loop {
            let _ = endpoint.exchange_from(
                Instant::now() + Duration::from_secs(31),
                |frame, caller| {
                    let p: Vec<_> = frame.split(' ').collect();
                    if p.len() != 4 || p[0] != "ASSERT" {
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
                        && state.active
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
        })
    }
    pub fn rotate(&mut self) -> io::Result<Option<String>> {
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
        state.active = false;
        let json = bootstrap.json();
        self.bootstrap = Some(bootstrap);
        Ok(Some(json))
    }
    pub fn bind(&self, engine: &ManagedEngine) -> io::Result<()> {
        let mut state = self.assertion.lock().map_err(|_| failure())?;
        state.engine = Some(engine.guard()?);
        state.active = self.bootstrap.is_some();
        Ok(())
    }
    pub fn revoke(&mut self) -> io::Result<Option<String>> {
        let mut state = self.assertion.lock().map_err(|_| failure())?;
        state.active = false;
        state.capability = None;
        Ok(self
            .bootstrap
            .take()
            .map(|bootstrap| bootstrap.reference_json()))
    }
    pub fn bootstrap(&self) -> Option<Bootstrap> {
        self.bootstrap.clone()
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
    pub fn private(&self, caller: &ProcessIdentity) -> io::Result<(Bootstrap, ProcessIdentity)> {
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
        if !state.active {
            return Err(failure());
        }
        Ok((
            self.bootstrap.clone().ok_or_else(failure)?,
            engine.identity(),
        ))
    }
}
