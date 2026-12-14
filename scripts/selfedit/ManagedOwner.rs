//! Private, same-process extension of PromotionLease. Not an installed production launcher.
use super::managed_browser::{BrowserCustody, DesktopClientSlot};
use super::native::{
    acceptance_credential::{AcceptanceGate,AcceptanceScope,EngineClosure,ClosureEntry,ConsumedEngineGrant},
    normal_provider::{NormalGate,NormalScope,NormalClosure,NormalFile,FixedReferences,ConsumedNormalGrant},
    managed_engine::{observe_recorded_job, JobObservation, ManagedEngine, ManagedLaunch},
    windows_owner::{
        held_file_identity, verify_private_file, verify_restricted_root, DesktopClient,
        ProcessIdentity, RestrictedPipe,
    },
};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

fn refused() -> io::Error {
    io::Error::other("managed_owner_refused")
}
// The engine still owns full schema parsing. This closed tag reader rejects escaped
// or duplicate root property names so a native freeze cannot be disguised as observe.
fn control_kind(input: &str) -> io::Result<&str> {
    let b = input.as_bytes();
    let mut i = 0;
    let mut depth = 0u32;
    let mut kind = None;
    while i < b.len() {
        match b[i] {
            b'{' => {
                depth += 1;
                i += 1;
            }
            b'}' => {
                depth = depth.checked_sub(1).ok_or_else(refused)?;
                i += 1;
            }
            b'"' => {
                let start = i + 1;
                i += 1;
                let mut escaped = false;
                while i < b.len() {
                    if b[i] == b'\\' {
                        escaped = true;
                        i += 2;
                    } else if b[i] == b'"' {
                        break;
                    } else {
                        i += 1;
                    }
                }
                if i >= b.len() {
                    return Err(refused());
                }
                let end = i;
                i += 1;
                let mut next = i;
                while next < b.len() && b[next].is_ascii_whitespace() {
                    next += 1;
                }
                if depth == 1 && b.get(next) == Some(&b':') {
                    if escaped {
                        return Err(refused());
                    }
                    if &input[start..end] == "kind" {
                        if kind.is_some() {
                            return Err(refused());
                        }
                        next += 1;
                        while next < b.len() && b[next].is_ascii_whitespace() {
                            next += 1;
                        }
                        if b.get(next) != Some(&b'"') {
                            return Err(refused());
                        }
                        let value = next + 1;
                        next = value;
                        while next < b.len() && b[next] != b'"' {
                            if b[next] == b'\\' {
                                return Err(refused());
                            }
                            next += 1;
                        }
                        if next >= b.len() {
                            return Err(refused());
                        }
                        kind = Some(&input[value..next]);
                    }
                }
            }
            _ => i += 1,
        }
    }
    if depth != 0 {
        return Err(refused());
    }
    kind.ok_or_else(refused)
}
fn id(value: &str) -> io::Result<&str> {
    if value.is_empty()
        || value.len() > 100
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Err(refused())
    } else {
        Ok(value)
    }
}
fn number(value: &str) -> io::Result<u64> {
    value
        .parse::<u64>()
        .ok()
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or_else(refused)
}
fn birth_number(value: &str) -> io::Result<u64> {
    value.parse::<u64>().map_err(|_| refused())
}
fn unhex(value: &str) -> io::Result<String> {
    if value.len() % 2 != 0 || value.len() > 28000 {
        return Err(refused());
    }
    let bytes = value
        .as_bytes()
        .chunks_exact(2)
        .map(|p| {
            let a = (p[0] as char).to_digit(16).ok_or_else(refused)?;
            let b = (p[1] as char).to_digit(16).ok_or_else(refused)?;
            Ok((a * 16 + b) as u8)
        })
        .collect::<io::Result<Vec<_>>>()?;
    String::from_utf8(bytes).map_err(|_| refused())
}
fn hex(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn checksum(value: &str) -> io::Result<String> {
    super::native::reviewed_artifact::digest(
        &mut value.as_bytes(),
        Instant::now() + Duration::from_secs(1),
    )
    .map_err(|_| refused())
}
fn seal(value: &str) -> io::Result<String> {
    Ok(format!("{value}\t{}\n", checksum(value)?))
}
fn unseal(value: &str) -> io::Result<&str> {
    let line = value.strip_suffix('\n').ok_or_else(refused)?;
    let (payload, digest) = line.rsplit_once('\t').ok_or_else(refused)?;
    if checksum(payload)? != digest {
        return Err(refused());
    }
    Ok(payload)
}
pub fn initialize_counter(file: &mut File) -> io::Result<()> {
    verify_private_file(file)?;
    file.write_all(seal("COUNTER1\t0")?.as_bytes())?;
    file.sync_all()
}
pub fn advance_counter(file: &mut File) -> io::Result<u64> {
    verify_private_file(file)?;
    if file.metadata()?.len() > 1024 * 1024 {
        return Err(refused());
    }
    file.seek(SeekFrom::Start(0))?;
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    if text.len() > 1024 * 1024 || !text.ends_with('\n') {
        return Err(refused());
    }
    let mut previous = None;
    for line in text.split_inclusive('\n') {
        let payload = unseal(line)?;
        let current = number(payload.strip_prefix("COUNTER1\t").ok_or_else(refused)?)?;
        if current != previous.map_or(0, |p| p + 1) {
            return Err(refused());
        }
        previous = Some(current);
    }
    let next = previous
        .ok_or_else(refused)?
        .checked_add(1)
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or_else(refused)?;
    file.seek(SeekFrom::End(0))?;
    file.write_all(seal(&format!("COUNTER1\t{next}"))?.as_bytes())?;
    file.sync_all()?;
    Ok(next)
}
struct Live {
    launch_id: String,
    generation: u64,
    engine: ManagedEngine,
    listening: String,
    private_spec: String,
    connection_ref: String,
    private_token: String,
    client_offer: Option<ClientOffer>,
    bootstrap: bool,
    _acceptance_grant:Option<ConsumedEngineGrant>,
    _normal_grant:Option<ConsumedNormalGrant>,
}
#[derive(Clone,Copy,PartialEq)]enum StartupCredentialRole{Unbound,Acceptance,Normal,NormalRetired,Retired}
struct ClientOffer {
    metadata: String,
    acknowledged: bool,
    release_fact: bool,
}
#[derive(Clone, Copy, PartialEq)]
enum ControllerPhase {
    Starting,
    Ready,
    Binding,
    Bootstrapped,
    Failed,
}
struct ControllerStatus {
    launch_id: String,
    generation: u64,
    birth: ProcessIdentity,
    phase: ControllerPhase,
}
type ControllerPublisher = Arc<(Mutex<Option<ControllerStatus>>, Condvar)>;
#[derive(Default)]
struct DesktopEvents {
    revision: u64,
    event: Option<String>,
    acknowledged: Option<DesktopAck>,
}
struct DesktopAck {
    sg: u64,
    dg: u64,
    connection: String,
    generation: u64,
    birth: ProcessIdentity,
    metadata: String,
}
type DesktopPublisher = Arc<(Mutex<DesktopEvents>, Condvar)>;
fn publish_desktop(publisher: &DesktopPublisher, kind: &str, metadata: &str) -> io::Result<()> {
    let mut state = publisher.0.lock().map_err(|_| refused())?;
    state.revision = state
        .revision
        .checked_add(1)
        .filter(|n| *n <= 9_007_199_254_740_991)
        .ok_or_else(refused)?;
    state.event = Some(format!(
        "{{\"kind\":\"{kind}\",\"revision\":{},\"offer\":{metadata}}}",
        state.revision
    ));
    state.acknowledged = None;
    publisher.1.notify_all();
    Ok(())
}
struct Controller {
    launch_id: String,
    generation: u64,
    engine: ManagedEngine,
    readiness: ControllerPublisher,
    private_spec: String,
    bootstrapped_spec: Option<String>,
}
impl Controller {
    fn phase(&self) -> io::Result<ControllerPhase> {
        let state = self.readiness.0.lock().map_err(|_| refused())?;
        let status = state
            .as_ref()
            .filter(|s| s.launch_id == self.launch_id)
            .ok_or_else(refused)?;
        Ok(status.phase)
    }
}
fn reference(value: &str) -> io::Result<&str> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
    {
        return Err(refused());
    }
    Ok(value)
}
fn references(value: &str) -> io::Result<String> {
    if value.is_empty() {
        return Ok("[]".into());
    }
    let parts: Vec<_> = value.split(',').collect();
    if parts.len() > 32 {
        return Err(refused());
    }
    Ok(format!(
        "[{}]",
        parts
            .iter()
            .map(|value| reference(value).map(|id| format!("\"{id}\"")))
            .collect::<io::Result<Vec<_>>>()?
            .join(",")
    ))
}
struct Owner<'a> {
    root: &'a Path,
    identity: ProcessIdentity,
    source: &'a mut File,
    deployment: &'a mut File,
    source_directory: File,
    deployment_directory: File,
    _directory_pins: Vec<File>,
    sg: u64,
    dg: u64,
    endpoint: File,
    live: Option<Live>,
    controller: Option<Controller>,
    desktop: DesktopPublisher,
    desktop_client: DesktopClientSlot,
    browser: BrowserCustody,
    readiness: ControllerPublisher,
    pins: Vec<File>,
    acceptance:AcceptanceGate,
    normal:NormalGate,
    credential_role:StartupCredentialRole,
}
impl Owner<'_> {
    fn revoke_startup_credentials(&mut self){let normal=matches!(self.credential_role,StartupCredentialRole::Normal|StartupCredentialRole::NormalRetired);self.acceptance.revoke();self.normal.revoke();self.credential_role=if normal{StartupCredentialRole::NormalRetired}else{StartupCredentialRole::Retired};}
    fn begin_browser_cleanup(&mut self, deadline: Instant) -> io::Result<String> {
        self.revoke_startup_credentials();
        let Some(live) = self.live.as_ref() else {
            return if self.browser.bootstrap().is_none() {
                Ok("CLEAN".into())
            } else {
                Err(refused())
            };
        };
        let retiring = self.browser.bootstrap();
        let Some(id) =
            self.browser
                .begin_cleanup(&live.engine, self.sg, self.dg, live.generation)?
        else {
            return Ok("CLEAN".into());
        };
        if let Some(retiring) = retiring {
            let request_id = format!(
                "browser-close-{}",
                super::native::reviewed_artifact::random_reference()?
            );
            let expires = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| refused())?
                .as_millis()
                + deadline
                    .checked_duration_since(Instant::now())
                    .ok_or_else(refused)?
                    .as_millis();
            live.engine.write_control(&format!("{{\"request_id\":\"{request_id}\",\"receipt_id\":\"{}\",\"generation\":{},\"deadline\":{expires},\"kind\":\"browser_controller_close_inputs\",\"native_drain_id\":\"{id}\",\"reference\":{}}}",live.connection_ref,live.generation,retiring.reference_json()),deadline)?;
            let correlation = format!("\"request_id\":\"{request_id}\"");
            loop {
                let reply = live.engine.read_metadata(deadline)?;
                if reply.contains(&correlation) {
                    if !reply.contains("\"ok\":true") {
                        return Err(refused());
                    }
                    self.browser.host_closed(&id)?;
                    break;
                }
            }
        }
        if self.browser.cleanup_completed(&id)? {
            Ok("CLEAN".into())
        } else {
            Ok(format!("DRAIN {id}"))
        }
    }
    fn birth(&self, launch: &str) -> io::Result<(u64, ProcessIdentity, String)> {
        self.named_birth("engine", launch)
    }
    fn named_birth(
        &self,
        prefix: &str,
        launch: &str,
    ) -> io::Result<(u64, ProcessIdentity, String)> {
        id(launch)?;
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x00200000)
            .open(self.root.join(format!("{prefix}-{launch}.birth")))?;
        verify_private_file(&file)?;
        if file.metadata()?.file_attributes() & 0x400 != 0 || file.metadata()?.len() > 1024 {
            return Err(refused());
        }
        let mut text = String::new();
        file.read_to_string(&mut text)?;
        let parts: Vec<_> = unseal(&text)?.split('\t').collect();
        if parts.len() != 5 || parts[0] != "BIRTH1" {
            return Err(refused());
        }
        Ok((
            number(parts[1])?,
            ProcessIdentity {
                pid: u32::try_from(number(parts[2])?).map_err(|_| refused())?,
                created_at: birth_number(parts[3])?,
            },
            parts[4].into(),
        ))
    }
    fn all_stopped(&self) -> io::Result<()> {
        for entry in std::fs::read_dir(self.root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some(launch) = name
                .strip_prefix("engine-")
                .and_then(|n| n.strip_suffix(".birth"))
            {
                let (_, _, job) = self.birth(launch)?;
                if observe_recorded_job(&job) != JobObservation::Stopped {
                    return Err(refused());
                }
            }
        }
        Ok(())
    }
    fn request(&mut self, frame: &str, caller: &ProcessIdentity) -> io::Result<String> {
        let p: Vec<_> = frame.split('\t').collect();
        if p.len() < 5 || p[0] != "OWNER1" {
            return Err(refused());
        }
        let prior_sg = number(p[1])?;
        let prior_dg = number(p[2])?;
        if !matches!(
            p[4],
            "BEGIN"
                | "BEGIN_RESULT"
                | "ROOTS"
                | "DIRECTORIES"
                | "CLIENT_OFFER"
                | "CURRENT"
                | "CLIENT_REBIND"
                | "BROWSER_REVOKE"
        ) && (prior_sg != self.sg || prior_dg != self.dg)
        {
            return Err(refused());
        }
        let timeout = number(p[3])?;
        if timeout == 0 || timeout > 30000 {
            return Err(refused());
        }
        let deadline = Instant::now() + Duration::from_millis(timeout);
        {
            let slot = self.desktop_client.lock().map_err(|_| refused())?;
            let read_only = matches!(
                p[4],
                "CURRENT"
                    | "ROOTS"
                    | "DIRECTORIES"
                    | "CLIENT_OFFER"
                    | "BEGIN_RESULT"
                    | "OBSERVE"
                    | "LISTEN"
                    | "CONTROLLER_OBSERVE"
                    | "CONTROLLER_ACCOUNTING"
                    | "CLIENT_ACK_QUERY"
                    | "CLIENT_OBSERVE"
                    | "CLIENT_REBIND"
            );
            if let Some(client) = slot.as_ref() {
                if !read_only && !client.accepts(caller) {
                    if p[4] == "BROWSER_DRAIN"
                        && self.live.as_ref().is_some_and(|live| {
                            live.engine.contains_process(caller).unwrap_or(false)
                        })
                    {
                    } else {
                        let controller = self.controller.as_ref().ok_or_else(refused)?;
                        if !controller.engine.contains_process(caller)?
                            || (!matches!(controller.phase()?, ControllerPhase::Bootstrapped)
                                && p[4] != "PIN")
                        {
                            return Err(refused());
                        }
                    }
                }
            }
        }
        match p[4] {
            "ACCEPTANCE_KEY_BIND" if p.len()>=23=>{
                if self.credential_role!=StartupCredentialRole::Unbound{return Err(refused())}
                let desktop={let slot=self.desktop_client.lock().map_err(|_|refused())?;let desktop=slot.as_ref().filter(|client|client.accepts(caller)).ok_or_else(refused)?;DesktopClient::open(&desktop.identity())?};
                let count=usize::try_from(number(p[22])?).map_err(|_|refused())?;
                if count>32||p.len()!=23+count*3{return Err(refused())}
                let assets=p[23..].chunks_exact(3).map(|p|Ok(ClosureEntry{path:unhex(p[0])?,digest:p[1].into(),bytes:number(p[2])?})).collect::<io::Result<Vec<_>>>()?;
                let artifact=|path:&str,digest:&str|->io::Result<_>{Ok(super::native::reviewed_artifact::ReviewedArtifact{path:unhex(path)?.into(),digest:digest.into()})};
                let closure=EngineClosure{manifest:artifact(p[10],p[11])?,runtime:artifact(p[12],p[13])?,build_id:p[14].into(),entry:ClosureEntry{path:unhex(p[15])?,digest:p[16].into(),bytes:number(p[17])?},assets,configuration:artifact(p[18],p[19])?,acceptance_directory:unhex(p[20])?.into(),data_directory:unhex(p[21])?.into()}.pin(deadline)?;
                let scope=AcceptanceScope{task_id:p[5].into(),launch_key:p[6].into(),engine_manifest_digest:p[11].into(),configuration_digest:p[19].into(),source_directory_file_id:held_file_identity(&self.source_directory)?.1,deployment_directory_file_id:held_file_identity(&self.deployment_directory)?.1,data_directory_file_id:closure.data_directory_file_id.clone(),source_generation:self.sg,deployment_generation:self.dg};
                self.acceptance.bind(scope,closure,id(p[7])?.into(),ProcessIdentity{pid:u32::try_from(number(p[8])?).map_err(|_|refused())?,created_at:birth_number(p[9])?},desktop,deadline)?;
                self.credential_role=StartupCredentialRole::Acceptance;
                Ok("KEY_PENDING".into())
            }
            "NORMAL_PROVIDER_BIND"=>{
                if self.credential_role!=StartupCredentialRole::Unbound||self.live.is_some()||!self.controller.as_ref().is_some_and(|controller|matches!(controller.phase(),Ok(ControllerPhase::Ready))){return Err(refused())}
                let desktop={let slot=self.desktop_client.lock().map_err(|_|refused())?;let desktop=slot.as_ref().filter(|client|client.accepts(caller)).ok_or_else(refused)?;DesktopClient::open(&desktop.identity())?};
                // One intentional authenticated bind attempt. A malformed scope cannot be corrected into a refetch.
                // Foreign callers above cannot retire the rightful desktop's intent.
                self.credential_role=StartupCredentialRole::NormalRetired;
                if p.len()<27{return Err(refused())}
                let count=usize::try_from(number(p[26])?).map_err(|_|refused())?;if count>32||p.len()!=27+count*3{return Err(refused())}
                let file=|fields:&[&str]|->io::Result<NormalFile>{Ok(NormalFile{path:unhex(fields[0])?,digest:fields[1].into(),bytes:number(fields[2])?})};
                let assets=p[27..].chunks_exact(3).map(file).collect::<io::Result<Vec<_>>>()?;
                let references=FixedReferences::parse(p[15])?;
                let closure=NormalClosure{manifest:super::native::reviewed_artifact::ReviewedArtifact{path:unhex(p[12])?.into(),digest:p[13].into()},build_id:p[14].into(),outer:file(&p[17..20])?,runtime:file(&p[20..23])?,entry:file(&p[23..26])?,assets,references,data_directory:unhex(p[16])?.into()}.pin(deadline)?;
                let scope=NormalScope{nonce:p[5].into(),launch_key:p[6].into(),manifest_digest:p[13].into(),source_directory_file_id:held_file_identity(&self.source_directory)?.1,deployment_directory_file_id:held_file_identity(&self.deployment_directory)?.1,data_directory_file_id:closure.data_directory_file_id.clone(),source_generation:self.sg,deployment_generation:self.dg,references};
                self.normal.bind(scope,closure,id(p[7])?.into(),ProcessIdentity{pid:u32::try_from(number(p[8])?).map_err(|_|refused())?,created_at:birth_number(p[9])?},ProcessIdentity{pid:u32::try_from(number(p[10])?).map_err(|_|refused())?,created_at:birth_number(p[11])?},desktop,deadline)?;
                self.credential_role=StartupCredentialRole::Normal;Ok("NORMAL_KEY_PENDING".into())
            }
            "DRIVER_ENDPOINT" if p.len() == 9 => {
                let controller = self.controller.as_ref().ok_or_else(refused)?;
                if !matches!(controller.phase()?, ControllerPhase::Bootstrapped)
                    || !controller.engine.contains_process(caller)?
                {
                    return Err(refused());
                }
                let live = self
                    .live
                    .as_ref()
                    .filter(|live| live.launch_id == p[5] && live.engine.main_running())
                    .ok_or_else(refused)?;
                let birth = live.engine.identity();
                if number(p[6])? != live.generation
                    || number(p[7])? != u64::from(birth.pid)
                    || birth_number(p[8])? != birth.created_at
                {
                    return Err(refused());
                }
                Ok(format!(
                    "CONNECTION {} {}",
                    hex(&live.listening),
                    hex(&live.private_token)
                ))
            }
            "BROWSER_DRAIN" if p.len() == 5 => self.begin_browser_cleanup(deadline),
            "BROWSER_REVOKE" if p.len() == 5 => {
                self.browser.assert_desktop(caller)?;
                self.revoke_startup_credentials();
                self.browser.close_inputs()?;
                Ok("BROWSER_REVOKED".into())
            }
            "BROWSER_ROTATE" if p.len() == 5 => {
                self.browser.assert_desktop(caller)?;
                if self.browser.requires_cleanup()? {
                    return Err(refused());
                }
                self.revoke_startup_credentials();
                let live = self
                    .live
                    .as_mut()
                    .filter(|live| {
                        live.client_offer
                            .as_ref()
                            .is_some_and(|offer| offer.release_fact)
                            && live
                                .engine
                                .active_processes()
                                .ok()
                                .is_some_and(|count| count > 0)
                    })
                    .ok_or_else(refused)?;
                if let Some(retiring) = self.browser.bootstrap() {
                    let request_id = format!("browser-retire-{}", retiring.epoch);
                    let expires = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_err(|_| refused())?
                        .as_millis()
                        + u128::from(timeout);
                    live.engine.write_control(&format!("{{\"request_id\":\"{request_id}\",\"receipt_id\":\"{}\",\"generation\":{},\"deadline\":{expires},\"kind\":\"browser_controller_revoke\",\"reference\":{}}}",live.connection_ref,live.generation,retiring.reference_json()),deadline)?;
                    let correlation = format!("\"request_id\":\"{request_id}\"");
                    loop {
                        let reply = live.engine.read_metadata(deadline)?;
                        if reply.contains(&correlation) {
                            if !reply.contains("\"ok\":true") {
                                return Err(refused());
                            }
                            break;
                        }
                    }
                }
                let bootstrap = self.browser.rotate()?.ok_or_else(refused)?;
                self.browser.bind(&live.engine)?;
                let request_id = format!(
                    "browser-rotate-{}",
                    self.browser.bootstrap().ok_or_else(refused)?.epoch
                );
                let expires = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|_| refused())?
                    .as_millis()
                    + u128::from(timeout);
                live.engine.write_control(&format!("{{\"request_id\":\"{request_id}\",\"receipt_id\":\"{}\",\"generation\":{},\"deadline\":{expires},\"kind\":\"browser_controller_install\",\"bootstrap\":{bootstrap}}}",live.connection_ref,live.generation),deadline)?;
                let correlation = format!("\"request_id\":\"{request_id}\"");
                loop {
                    let reply = live.engine.read_metadata(deadline)?;
                    if reply.contains(&correlation) {
                        if !reply.contains("\"ok\":true") || !reply.contains("\"active\":true") {
                            self.browser.revoke()?;
                            return Err(refused());
                        }
                        break;
                    }
                }
                Ok("BROWSER_ROTATED".into())
            }
            "BROWSER_PRIVATE" | "BROWSER_PRIVATE_CLEANUP" if p.len() == 9 => {
                let (bootstrap, birth) = self
                    .browser
                    .private_for(caller, p[4] == "BROWSER_PRIVATE_CLEANUP")?;
                let live = self
                    .live
                    .as_ref()
                    .filter(|live| {
                        live.engine.identity() == birth
                            && live
                                .client_offer
                                .as_ref()
                                .is_some_and(|offer| offer.release_fact)
                    })
                    .ok_or_else(refused)?;
                if unhex(p[5])? != live.connection_ref
                    || number(p[6])? != live.generation
                    || number(p[7])? != u64::from(birth.pid)
                    || birth_number(p[8])? != birth.created_at
                {
                    return Err(refused());
                }
                Ok(format!(
                    "BROWSER {} {} {} {}",
                    bootstrap.private_frame(),
                    hex(&live.listening),
                    birth.pid,
                    birth.created_at
                ))
            }
            "CLIENT_REBIND" if p.len() == 5 => {
                let changed = {
                    let mut slot = self.desktop_client.lock().map_err(|_| refused())?;
                    let client = slot.as_mut().ok_or_else(refused)?;
                    let changed = !client.accepts(caller);
                    client.rebind(caller)?;
                    changed
                };
                if changed {
                    self.revoke_startup_credentials();
                    self.browser.close_inputs()?;
                    self.desktop.0.lock().map_err(|_| refused())?.acknowledged = None;
                }
                if changed {
                    if let Some(live) = &mut self.live {
                        if let Some(offer) = &mut live.client_offer {
                            offer.acknowledged = false;
                        }
                    }
                }
                Ok("CLIENT_BOUND".into())
            }
            "CURRENT" if p.len() == 5 => Ok(format!(
                "LEASE {} {} {} {}",
                self.identity.pid, self.identity.created_at, self.sg, self.dg
            )),
            "ROOTS" if p.len() == 5 => {
                let (source, source_id) = held_file_identity(self.source)?;
                let (deployment, deployment_id) = held_file_identity(self.deployment)?;
                let source = source
                    .parent()
                    .ok_or_else(refused)?
                    .to_str()
                    .ok_or_else(refused)?;
                let deployment = deployment
                    .parent()
                    .ok_or_else(refused)?
                    .to_str()
                    .ok_or_else(refused)?;
                Ok(format!(
                    "ROOTS {} {} {source_id} {deployment_id}",
                    hex(source),
                    hex(deployment)
                ))
            }
            "DIRECTORIES" if p.len()==5=>{
                let(source,source_id)=held_file_identity(&self.source_directory)?;
                let(deployment,deployment_id)=held_file_identity(&self.deployment_directory)?;
                Ok(format!("DIRECTORIES {} {} {source_id} {deployment_id} {}",hex(source.to_str().ok_or_else(refused)?),hex(deployment.to_str().ok_or_else(refused)?),registered_deployment_id(&self.deployment_directory)?))
            }
            "ASSERT" if p.len() == 5 => Ok(format!(
                "LEASE {} {} {} {}",
                self.identity.pid, self.identity.created_at, self.sg, self.dg
            )),
            "BEGIN" | "BEGIN_RESULT" if p.len() == 8 => {
                if p[4] == "BEGIN" && self.browser.pending_cleanup()? {
                    return Err(refused());
                }
                let controller = self.controller.as_ref().ok_or_else(refused)?;
                let controller_birth = controller.engine.identity();
                let controller_generation = controller.generation;
                if p[4] == "BEGIN" {
                    let controller = self.controller.as_ref().ok_or_else(refused)?;
                    if !matches!(controller.phase()?, ControllerPhase::Bootstrapped)
                        || !controller.engine.contains_process(caller)?
                    {
                        return Err(refused());
                    }
                    self.revoke_startup_credentials();
                }
                id(p[5])?;
                number(p[6])?;
                id(p[7])?;
                let path = self.root.join(format!(
                    "begin-{}-{}-{}-{}-{}",
                    p[5], p[6], p[7], controller_generation, controller_birth.created_at
                ));
                if path.exists() {
                    let mut file = OpenOptions::new()
                        .read(true)
                        .share_mode(1)
                        .custom_flags(0x00200000)
                        .open(path)?;
                    verify_private_file(&file)?;
                    if file.metadata()?.file_attributes() & 0x400 != 0
                        || file.metadata()?.len() > 1024
                    {
                        return Err(refused());
                    }
                    let mut value = String::new();
                    file.read_to_string(&mut value)?;
                    let parts: Vec<_> = unseal(&value)?.split('\t').collect();
                    if parts.len() != 8
                        || parts[0] != "BEGIN2"
                        || number(parts[1])? != controller_generation
                        || number(parts[2])? != u64::from(controller_birth.pid)
                        || birth_number(parts[3])? != controller_birth.created_at
                        || number(parts[6])? != self.sg
                        || number(parts[7])? != self.dg
                    {
                        return Err(refused());
                    }
                    if p[4] == "BEGIN"
                        && (prior_sg != self.sg || prior_dg != self.dg)
                        && (number(parts[4])? != prior_sg || number(parts[5])? != prior_dg)
                    {
                        return Err(refused());
                    }
                    return Ok(format!(
                        "LEASE {} {} {} {}",
                        self.identity.pid, self.identity.created_at, self.sg, self.dg
                    ));
                }
                if p[4] == "BEGIN_RESULT" {
                    return Err(refused());
                }
                if prior_sg != self.sg || prior_dg != self.dg {
                    return Err(refused());
                }
                // Caller durably pins its canonical job before requesting a fresh resource generation.
                // A torn counter is never guessed or reset. Existing managed engine custody stays here.
                self.browser.invalidate_cleanup_scope()?;
                self.sg = advance_counter(self.source)?;
                self.dg = advance_counter(self.deployment)?;
                if let Some(live) = &mut self.live {
                    live.client_offer = None;
                    if !live.listening.is_empty(){self.browser.publish_cleanup_scope(self.sg,self.dg,&live.connection_ref,live.generation,&live.listening)?;}
                }
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .share_mode(1)
                    .open(path)?;
                verify_private_file(&file)?;
                file.write_all(
                    seal(&format!(
                        "BEGIN2\t{controller_generation}\t{}\t{}\t{prior_sg}\t{prior_dg}\t{}\t{}",
                        controller_birth.pid, controller_birth.created_at, self.sg, self.dg
                    ))?
                    .as_bytes(),
                )?;
                file.sync_all()?;
                Ok(format!(
                    "LEASE {} {} {} {}",
                    self.identity.pid, self.identity.created_at, self.sg, self.dg
                ))
            }
            "PIN" if p.len() == 6 => {
                let path = unhex(p[5])?;
                let pins = super::native::reviewed_artifact::pin_path(Path::new(&path))?;
                if !pins.first().ok_or_else(refused)?.metadata()?.is_file() {
                    return Err(refused());
                }
                self.pins.extend(pins);
                Ok("PINNED".into())
            }
            "OBSERVE" if p.len() == 6 => {
                let (generation, birth, job) = self.birth(p[5])?;
                match observe_recorded_job(&job) {
                    JobObservation::Stopped => Ok(format!(
                        "STOPPED {generation} {} {}",
                        birth.pid, birth.created_at
                    )),
                    JobObservation::Running(_)
                        if self.live.as_ref().is_some_and(|live| {
                            live.launch_id == p[5] && !live.engine.main_running()
                        }) =>
                    {
                        Ok("UNKNOWN".into())
                    }
                    JobObservation::Running(count) => Ok(format!(
                        "RUNNING {generation} {} {} {count}",
                        birth.pid, birth.created_at
                    )),
                    JobObservation::Unknown => Ok("UNKNOWN".into()),
                }
            }
            "LAUNCH" | "LAUNCH_BOOTSTRAP" if p.len() >= 12 => {
                let launch_id = id(p[5])?.to_string();
                if let Some(live) = &self.live {
                    if live.launch_id == launch_id {
                        if live.private_spec != format!("{}\t{}", p[4], p[6..].join("\t"))
                            || live.listening.is_empty()
                            || !live.engine.main_running()
                            || live.engine.active_processes()? == 0
                        {
                            return Err(refused());
                        }
                        return Ok(format!(
                            "STARTED {} {} {} {}",
                            live.generation,
                            live.engine.identity().pid,
                            live.engine.identity().created_at,
                            hex(&live.listening)
                        ));
                    }
                    if live.engine.active_processes()? > 0 {
                        return Err(refused());
                    }
                }
                self.all_stopped()?;
                if p[4]=="LAUNCH_BOOTSTRAP"&&self.credential_role==StartupCredentialRole::NormalRetired{return Err(refused())}
                if self.root.join(format!("engine-{launch_id}.birth")).exists() {
                    return Err(refused());
                }
                let program = unhex(p[6])?;
                let cwd = unhex(p[7])?;
                let receipt = unhex(p[8])?;
                let token = unhex(p[9])?;
                let previous = unhex(p[10])?;
                let argc = usize::try_from(number(p[11])?).map_err(|_| refused())?;
                if p.len() != 12 + argc || argc > 64 {
                    return Err(refused());
                }
                let argv = p[12..]
                    .iter()
                    .map(|v| unhex(v))
                    .collect::<io::Result<Vec<_>>>()?;
                let model=argv.windows(2).any(|p|p[0]=="--browser-acceptance-mode"&&p[1]=="model");
                if (model&&self.credential_role!=StartupCredentialRole::Acceptance)||(!model&&self.credential_role==StartupCredentialRole::Acceptance){self.revoke_startup_credentials();return Err(refused())}
                let acceptance=if model{
                    if p[4]!="LAUNCH_BOOTSTRAP"{return Err(refused())}
                    Some(self.acceptance.consume(self.sg,self.dg,&launch_id,caller,Path::new(&program),&argv)?)
                }else{None};
                let normal=if self.credential_role==StartupCredentialRole::Normal{
                    if p[4]!="LAUNCH_BOOTSTRAP"{self.revoke_startup_credentials();return Err(refused())}
                    Some(self.normal.consume(self.sg,self.dg,&launch_id,caller,Path::new(&program),&argv)?)
                }else{None};
                verify_restricted_root(Path::new(&cwd))?;
                let pins = super::native::reviewed_artifact::pin_path(Path::new(&program))?;
                if !pins.first().ok_or_else(refused)?.metadata()?.is_file() {
                    return Err(refused());
                }
                self.pins.extend(pins);
                let generation = advance_counter(&mut self.endpoint)?;
                let job = format!(
                    "Local\\self-edit-engine-{}-{}-{generation}",
                    self.identity.pid, self.identity.created_at
                );
                let birth_file = self.root.join(format!("engine-{launch_id}.birth"));
                let browser_bootstrap = self.browser.rotate()?;
                let spec=ManagedLaunch {
                        program: Path::new(&program),
                        args: &argv,
                        working_directory: Path::new(&cwd),
                        job_name: &job,
                        launch_token: &token,
                        receipt_id: &receipt,
                        endpoint_generation: generation,
                        previous_worker: if previous.is_empty() {
                            None
                        } else {
                            Some(&previous)
                        },
                        bootstrap: p[4] == "LAUNCH_BOOTSTRAP",
                        owner_ref: Some(&self.browser.owner_ref),
                        browser_bootstrap: browser_bootstrap.as_deref(),
                        engine_credential:acceptance.as_ref().map(|(credential,_)|credential),
                    };
                let record_birth=|birth:&ProcessIdentity| {
                        let mut file = OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .share_mode(1)
                            .open(&birth_file)?;
                        verify_private_file(&file)?;
                        file.write_all(
                            seal(&format!(
                                "BIRTH1\t{generation}\t{}\t{}\t{job}",
                                birth.pid, birth.created_at
                            ))?
                            .as_bytes(),
                        )?;
                        file.sync_all()
                    };
                let engine=if let Some((credentials,_))=&normal{ManagedEngine::launch_normal(spec,credentials,deadline,record_birth)?}else{ManagedEngine::launch(spec,deadline,record_birth)?};
                self.browser.bind(&engine)?;
                // Retain custody even if startup metadata times out; reconciliation must observe/stop it.
                self.live = Some(Live {
                    launch_id,
                    generation,
                    engine,
                    listening: String::new(),
                    private_spec: format!("{}\t{}", p[4], p[6..].join("\t")),
                    connection_ref: receipt,
                    private_token: token,
                    client_offer: None,
                    bootstrap: p[4] == "LAUNCH_BOOTSTRAP",
                    _acceptance_grant:acceptance.map(|(_,grant)|grant),
                    _normal_grant:normal.map(|(_,grant)|grant),
                });
                let live = self.live.as_mut().unwrap();
                live.listening = match live.engine.read_metadata(deadline){Ok(value)=>value,Err(error)=>{
                    // Closed fixed classifier only; raw child stderr and credentials are never durable.
                    if let Ok(mut result)=OpenOptions::new().write(true).create_new(true).share_mode(1).open(self.root.join(format!("engine-{}.startup-refusal",live.launch_id))){
                        let _=result.write_all(live.engine.startup_failure().unwrap_or("startup_unconfirmed").as_bytes());let _=result.sync_all();
                    }
                    return Err(error);
                }};
                self.browser.publish_cleanup_scope(self.sg,self.dg,&live.connection_ref,live.generation,&live.listening)?;
                Ok(format!(
                    "STARTED {generation} {} {} {}",
                    live.engine.identity().pid,
                    live.engine.identity().created_at,
                    hex(&live.listening)
                ))
            }
            "STOP" if p.len() == 8 => {
                let (generation, birth, job) = self.birth(p[5])?;
                if number(p[6])? != u64::from(birth.pid) || birth_number(p[7])? != birth.created_at
                {
                    return Err(refused());
                }
                self.revoke_startup_credentials();
                if self
                    .live
                    .as_ref()
                    .is_some_and(|live| live.launch_id == p[5])
                    && self.browser.requires_cleanup()?
                {
                    return self.begin_browser_cleanup(deadline);
                }
                if let Some(live) = &mut self.live {
                    if live.launch_id == p[5] {
                        self.browser.revoke()?;
                        live.engine.stop(&birth, deadline)?;
                    }
                }
                if observe_recorded_job(&job) != JobObservation::Stopped {
                    return Err(refused());
                }
                Ok(format!(
                    "STOPPED {generation} {} {}",
                    birth.pid, birth.created_at
                ))
            }
            "LISTEN" if p.len() == 6 => {
                let live = self
                    .live
                    .as_mut()
                    .filter(|l| l.launch_id == p[5])
                    .ok_or_else(refused)?;
                if !live.engine.main_running() || live.engine.active_processes()? == 0 {
                    return Err(refused());
                }
                if live.listening.is_empty() {
                    live.listening = live.engine.read_metadata(deadline)?;
                }
                Ok(format!(
                    "STARTED {} {} {} {}",
                    live.generation,
                    live.engine.identity().pid,
                    live.engine.identity().created_at,
                    hex(&live.listening)
                ))
            }
            "OFFER" if p.len() == 15 => {
                let live = self
                    .live
                    .as_mut()
                    .filter(|l| l.launch_id == p[5])
                    .ok_or_else(refused)?;
                if !live.engine.main_running() || live.engine.active_processes()? == 0 {
                    return Err(refused());
                }
                let digest = p[7];
                if digest.len() != 64
                    || !digest
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                {
                    return Err(refused());
                }
                let build = unhex(p[8])?;
                reference(&build)?;
                let context = match p[6] {
                    "bootstrap" if live.bootstrap && p[9..].iter().all(|p| p.is_empty()) => {
                        "{\"kind\":\"bootstrap\"}".to_string()
                    }
                    "job" if !live.bootstrap => {
                        let job = unhex(p[9])?;
                        reference(&job)?;
                        let attempt = number(p[10])?;
                        if attempt == 0 {
                            return Err(refused());
                        }
                        let receipt = unhex(p[11])?;
                        reference(&receipt)?;
                        let session = unhex(p[12])?;
                        reference(&session)?;
                        let cursor = number(p[13])?;
                        // Retained turn/approval identifiers share one bounded, private field.
                        let retained = unhex(p[14])?;
                        let (turns, approvals) = retained.split_once('|').ok_or_else(refused)?;
                        format!("{{\"kind\":\"job\",\"jobId\":\"{job}\",\"attempt\":{attempt},\"supervisorReceiptId\":\"{receipt}\",\"sessionId\":\"{session}\",\"cursor\":{cursor},\"turnIds\":{},\"approvalIds\":{}}}", references(turns)?, references(approvals)?)
                    }
                    _ => return Err(refused()),
                };
                reference(&live.connection_ref)?;
                let birth = live.engine.identity();
                let client_tier = if self.desktop_client.lock().map_err(|_| refused())?.is_some() {
                    "desktop"
                } else {
                    "api_fixture"
                };
                let metadata = format!("{{\"version\":1,\"clientTier\":\"{client_tier}\",\"connectionRef\":\"{}\",\"generation\":{},\"process\":{{\"pid\":{},\"createdAt\":\"{}\"}},\"owner\":{{\"pid\":{},\"createdAt\":\"{}\"}},\"sourceGeneration\":{},\"leaseGeneration\":{},\"artifactDigest\":\"{digest}\",\"buildId\":\"{build}\",\"context\":{context}}}", live.connection_ref, live.generation, birth.pid, birth.created_at, self.identity.pid, self.identity.created_at, self.sg, self.dg);
                if let Some(previous) = &live.client_offer {
                    if previous.metadata != metadata {
                        return Err(refused());
                    }
                } else {
                    live.client_offer = Some(ClientOffer {
                        metadata,
                        acknowledged: false,
                        release_fact: false,
                    });
                }
                publish_desktop(
                    &self.desktop,
                    "offer",
                    &live.client_offer.as_ref().unwrap().metadata,
                )?;
                Ok("OFFERED".into())
            }
            "CLIENT_OFFER" if p.len() == 5 => {
                let live = self.live.as_ref().ok_or_else(refused)?;
                if !live.engine.main_running() || live.engine.active_processes()? == 0 {
                    return Err(refused());
                }
                Ok(format!(
                    "OFFER {}",
                    hex(&live.client_offer.as_ref().ok_or_else(refused)?.metadata)
                ))
            }
            "CLIENT_CONNECTION" | "CLIENT_ACK" | "CLIENT_ACK_QUERY" | "CLIENT_OBSERVE"
                if p.len() == 9 =>
            {
                let live = self.live.as_mut().ok_or_else(refused)?;
                let connection = unhex(p[5])?;
                let generation = number(p[6])?;
                let birth = live.engine.identity();
                if connection != live.connection_ref
                    || generation != live.generation
                    || number(p[7])? != u64::from(birth.pid)
                    || birth_number(p[8])? != birth.created_at
                    || !live.engine.main_running()
                    || live.engine.active_processes()? == 0
                {
                    return Err(refused());
                }
                let offer = live.client_offer.as_mut().ok_or_else(refused)?;
                match p[4] {
                    "CLIENT_OBSERVE" => {
                        let request_id = format!(
                            "desktop-observe-{}",
                            std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map_err(|_| refused())?
                                .as_nanos()
                        );
                        let expires = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map_err(|_| refused())?
                            .as_millis()
                            + u128::from(timeout);
                        live.engine.write_control(&format!("{{\"request_id\":\"{request_id}\",\"receipt_id\":\"{}\",\"generation\":{},\"deadline\":{expires},\"kind\":\"observe\"}}", live.connection_ref, live.generation), deadline)?;
                        let correlation = format!("\"request_id\":\"{request_id}\"");
                        loop {
                            let reply = live.engine.read_metadata(deadline)?;
                            if reply.contains(&correlation) {
                                break Ok(format!(
                                    "OBSERVATION {} {}",
                                    if offer.release_fact { 1 } else { 0 },
                                    hex(&reply)
                                ));
                            }
                        }
                    }
                    "CLIENT_CONNECTION" => {
                        if let Some(client) = &*self.desktop_client.lock().map_err(|_| refused())? {
                            if !client.accepts(caller) {
                                return Err(refused());
                            }
                        }
                        // Secrets return only across verified native IPC, never a descriptor event/journal.
                        Ok(format!(
                            "CONNECTION {} {}",
                            hex(&live.listening),
                            hex(&live.private_token)
                        ))
                    }
                    "CLIENT_ACK" => {
                        if let Some(client) = &*self.desktop_client.lock().map_err(|_| refused())? {
                            if !client.accepts(caller) {
                                return Err(refused());
                            }
                        } else if let Some(controller) = &self.controller {
                            if controller.engine.contains_process(caller)? {
                                return Err(refused());
                            }
                        }
                        if live.bootstrap && !offer.release_fact {
                            let request_id = format!(
                                "bootstrap-ack-{}",
                                std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .map_err(|_| refused())?
                                    .as_nanos()
                            );
                            let expires = std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .map_err(|_| refused())?
                                .as_millis()
                                + u128::from(timeout);
                            live.engine.write_control(&format!("{{\"request_id\":\"{request_id}\",\"receipt_id\":\"{}\",\"generation\":{},\"deadline\":{expires},\"kind\":\"bootstrap_ack\"}}",live.connection_ref,live.generation),deadline)?;
                            let correlation = format!("\"request_id\":\"{request_id}\"");
                            loop {
                                let reply = live.engine.read_metadata(deadline)?;
                                if reply.contains(&correlation) {
                                    if !reply.contains("\"ok\":true")
                                        || !reply.contains("\"kind\":\"bootstrap_ack\"")
                                    {
                                        return Err(refused());
                                    }
                                    break;
                                }
                            }
                        }
                        offer.acknowledged = true;
                        self.desktop.0.lock().map_err(|_| refused())?.acknowledged =
                            Some(DesktopAck {
                                sg: self.sg,
                                dg: self.dg,
                                connection: live.connection_ref.clone(),
                                generation: live.generation,
                                birth: live.engine.identity(),
                                metadata: offer.metadata.clone(),
                            });
                        self.desktop.1.notify_all();
                        Ok(format!("ACK {}", hex(&offer.metadata)))
                    }
                    _ if offer.acknowledged
                        && !offer.release_fact
                        && self
                            .desktop_client
                            .lock()
                            .map_err(|_| refused())?
                            .as_ref()
                            .map_or(true, |client| client.is_running()) =>
                    {
                        Ok(format!("ACK {}", hex(&offer.metadata)))
                    }
                    _ => Err(refused()),
                }
            }
            "CONTROL" if p.len() == 8 => {
                let mut input = unhex(p[7])?;
                if !self
                    .live
                    .as_ref()
                    .is_some_and(|live| live.launch_id == p[5] && live.engine.main_running())
                {
                    return Err(refused());
                }
                let cleanup = if control_kind(&input)? == "freeze" {
                    let live = self.live.as_ref().unwrap();
                    self.browser
                        .begin_cleanup(&live.engine, self.sg, self.dg, live.generation)?
                } else {
                    None
                };
                if let Some(id) = &cleanup {
                    input = format!(
                        "{},\"browser_cleanup_id\":\"{id}\"}}",
                        input.trim_end().strip_suffix('}').ok_or_else(refused)?
                    );
                }
                let live = self
                    .live
                    .as_mut()
                    .filter(|l| l.launch_id == p[5])
                    .ok_or_else(refused)?;
                if !live.engine.main_running() || live.engine.active_processes()? == 0 {
                    return Err(refused());
                }
                if p[6].is_empty()
                    || p[6].len() > 128
                    || !p[6]
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
                {
                    return Err(refused());
                }
                live.engine.write_control(&input, deadline)?;
                let correlation = format!("\"request_id\":\"{}\"", p[6]);
                loop {
                    let reply = live.engine.read_metadata(deadline)?;
                    if reply.contains(&correlation) {
                        if reply.contains("\"ok\":true") {
                            if let Some(id) = &cleanup {
                                self.browser.host_closed(id)?;
                            }
                        }
                        if reply.contains("\"ok\":true") && reply.contains("\"kind\":\"release\"") {
                            if let Some(offer) = &mut live.client_offer {
                                offer.release_fact = true;
                                publish_desktop(&self.desktop, "released", &offer.metadata)?;
                            }
                        }
                        break Ok(format!("CONTROL {}", hex(&reply)));
                    }
                }
            }
            "SHUTDOWN" if p.len() == 5 => {
                self.revoke_startup_credentials();
                if self.browser.requires_cleanup()? {
                    return self.begin_browser_cleanup(deadline);
                }
                self.browser.revoke()?;
                if let Some(live) = &mut self.live {
                    live.engine.stop(&live.engine.identity(), deadline)?;
                }
                self.all_stopped()?;
                if let Some(controller) = &mut self.controller {
                    controller
                        .engine
                        .stop(&controller.engine.identity(), deadline)?;
                }
                for entry in std::fs::read_dir(self.root)? {
                    let name = entry?.file_name().to_string_lossy().into_owned();
                    if let Some(launch) = name
                        .strip_prefix("controller-")
                        .and_then(|n| n.strip_suffix(".birth"))
                    {
                        if observe_recorded_job(&self.named_birth("controller", launch)?.2)
                            != JobObservation::Stopped
                        {
                            return Err(refused());
                        }
                    }
                }
                Ok("CLOSED".into())
            }
            "CONTROLLER_START" | "CONTROLLER_REPLACE" if p.len() >= 10 => {
                let launch_id = id(p[5])?.to_string();
                if p[4] == "CONTROLLER_REPLACE" {
                    let previous = self.controller.as_ref().ok_or_else(refused)?;
                    if !previous.engine.main_exited() || previous.engine.active_processes()? != 0 {
                        return Err(refused());
                    }
                    self.revoke_startup_credentials();
                    self.controller = None;
                }
                if let Some(controller) = &self.controller {
                    if controller.launch_id == launch_id
                        && controller.private_spec == p[6..].join("\t")
                        && matches!(
                            controller.phase()?,
                            ControllerPhase::Starting
                                | ControllerPhase::Ready
                                | ControllerPhase::Binding
                                | ControllerPhase::Bootstrapped
                        )
                        && !controller.engine.main_exited()
                    {
                        let birth = controller.engine.identity();
                        return Ok(format!(
                            "CONTROLLER {} {} {}",
                            controller.generation, birth.pid, birth.created_at
                        ));
                    }
                    return Err(refused());
                }
                for entry in std::fs::read_dir(self.root)? {
                    let name = entry?.file_name().to_string_lossy().into_owned();
                    if let Some(launch) = name
                        .strip_prefix("controller-")
                        .and_then(|n| n.strip_suffix(".birth"))
                    {
                        if observe_recorded_job(&self.named_birth("controller", launch)?.2)
                            != JobObservation::Stopped
                        {
                            return Err(refused());
                        }
                    }
                }
                if self
                    .root
                    .join(format!("controller-{launch_id}.birth"))
                    .exists()
                {
                    return Err(refused());
                }
                let program = unhex(p[6])?;
                let cwd = unhex(p[7])?;
                let argc = usize::try_from(number(p[8])?).map_err(|_| refused())?;
                if argc > 64 || p.len() != 10 + argc {
                    return Err(refused());
                }
                let argv = p[9..9 + argc]
                    .iter()
                    .map(|value| unhex(value))
                    .collect::<io::Result<Vec<_>>>()?;
                let registration = unhex(p[9 + argc])?;
                let generation = advance_counter(&mut self.endpoint)?;
                let job = format!(
                    "Local\\self-edit-engine-controller-{}-{}-{generation}",
                    self.identity.pid, self.identity.created_at
                );
                let path = self.root.join(format!("controller-{launch_id}.birth"));
                let engine = ManagedEngine::launch(
                    ManagedLaunch {
                        program: Path::new(&program),
                        args: &argv,
                        working_directory: Path::new(&cwd),
                        job_name: &job,
                        launch_token: "controller-private-transport-only",
                        receipt_id: "controller",
                        endpoint_generation: generation,
                        previous_worker: None,
                        bootstrap: false,
                        owner_ref: None,
                        browser_bootstrap: None,
                        engine_credential:None,
                    },
                    deadline,
                    |birth| {
                        let mut file = OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .share_mode(1)
                            .open(path)?;
                        verify_private_file(&file)?;
                        file.write_all(
                            seal(&format!(
                                "BIRTH1\t{generation}\t{}\t{}\t{job}",
                                birth.pid, birth.created_at
                            ))?
                            .as_bytes(),
                        )?;
                        file.sync_all()
                    },
                )?;
                self.controller = Some(Controller {
                    launch_id,
                    generation,
                    engine,
                    readiness: self.readiness.clone(),
                    private_spec: p[6..].join("\t"),
                    bootstrapped_spec: None,
                });
                let controller = self.controller.as_mut().unwrap();
                let birth = controller.engine.identity();
                *self.readiness.0.lock().map_err(|_| refused())? = Some(ControllerStatus {
                    launch_id: controller.launch_id.clone(),
                    generation,
                    birth: birth.clone(),
                    phase: ControllerPhase::Starting,
                });
                let metadata = controller.engine.take_metadata()?;
                let publisher = self.readiness.clone();
                let launch = controller.launch_id.clone();
                let sg = self.sg;
                let dg = self.dg;
                let expected = birth.clone();
                thread::spawn(move || loop {
                    let message = metadata.recv_timeout(Duration::from_secs(30));
                    let Ok(mut state) = publisher.0.lock() else {
                        return;
                    };
                    let Some(status) = state.as_mut().filter(|s| s.launch_id == launch) else {
                        return;
                    };
                    status.phase = match (message, status.phase) {
                        (Ok(message), ControllerPhase::Starting)
                            if message
                                == format!(
                                    "READY {} {} {sg} {dg}",
                                    expected.pid, expected.created_at
                                ) =>
                        {
                            ControllerPhase::Ready
                        }
                        (Ok(message), ControllerPhase::Binding)
                            if message
                                == format!(
                                    "BOOTSTRAPPED {} {} {sg} {dg}",
                                    expected.pid, expected.created_at
                                ) =>
                        {
                            ControllerPhase::Bootstrapped
                        }
                        (_, ControllerPhase::Bootstrapped) => ControllerPhase::Bootstrapped,
                        _ => ControllerPhase::Failed,
                    };
                    publisher.1.notify_all();
                    if status.phase == ControllerPhase::Failed {
                        return;
                    }
                    if status.phase == ControllerPhase::Bootstrapped {
                        drop(state);
                        while metadata.recv().is_ok() {}
                        return;
                    }
                });
                controller.engine.write_control(&registration, deadline)?;
                Ok(format!(
                    "CONTROLLER {generation} {} {}",
                    birth.pid, birth.created_at
                ))
            }
            "CONTROLLER_BOOTSTRAP" if p.len() == 7 => {
                let controller = self
                    .controller
                    .as_mut()
                    .filter(|c| c.launch_id == p[5])
                    .ok_or_else(refused)?;
                {
                    let mut state = self.readiness.0.lock().map_err(|_| refused())?;
                    let status = state
                        .as_mut()
                        .filter(|s| s.launch_id == p[5])
                        .ok_or_else(refused)?;
                    if status.phase == ControllerPhase::Ready {
                        controller.bootstrapped_spec = Some(p[6].into());
                        status.phase = ControllerPhase::Binding;
                        controller.engine.write_control(&unhex(p[6])?, deadline)?;
                    } else if !matches!(
                        status.phase,
                        ControllerPhase::Binding | ControllerPhase::Bootstrapped
                    ) || controller.bootstrapped_spec.as_deref() != Some(p[6])
                    {
                        return Err(refused());
                    }
                }
                let birth = controller.engine.identity();
                Ok(format!(
                    "CONTROLLER {} {} {}",
                    controller.generation, birth.pid, birth.created_at
                ))
            }
            "CONTROLLER_OBSERVE" | "CONTROLLER_ACCOUNTING" if p.len() == 6 => {
                let (generation, birth, job) = self.named_birth("controller", p[5])?;
                match observe_recorded_job(&job) {
                    JobObservation::Stopped => Ok(format!(
                        "STOPPED {generation} {} {}",
                        birth.pid, birth.created_at
                    )),
                    JobObservation::Running(_)
                        if self.controller.as_ref().is_some_and(|controller| {
                            controller.launch_id == p[5] && !controller.engine.main_running()
                        }) =>
                    {
                        Ok("UNKNOWN".into())
                    }
                    JobObservation::Running(count) => {
                        if p[4] == "CONTROLLER_OBSERVE" {
                            return Ok(format!(
                                "RUNNING {generation} {} {} {count}",
                                birth.pid, birth.created_at
                            ));
                        }
                        let controller = self
                            .controller
                            .as_ref()
                            .filter(|c| c.launch_id == p[5])
                            .ok_or_else(refused)?;
                        let included = u8::from(controller.engine.contains_process(caller)?);
                        Ok(format!(
                            "RUNNING {generation} {} {} {count} {included} {} {}",
                            birth.pid, birth.created_at, caller.pid, caller.created_at
                        ))
                    }
                    JobObservation::Unknown => Ok("UNKNOWN".into()),
                }
            }
            _ => Err(refused()),
        }
    }
}
fn held_directory(generation:&File)->io::Result<(File,Vec<File>)>{
    let path=held_file_identity(generation)?.0.parent().ok_or_else(refused)?.to_path_buf();
    verify_restricted_root(&path)?;
    let pins=super::native::reviewed_artifact::pin_path(&path)?;
    let directory=pins.first().ok_or_else(refused)?.try_clone()?;
    let actual=held_file_identity(&directory)?.0;
    if !directory.metadata()?.is_dir()||actual!=path||held_file_identity(generation)?.0.parent()!=Some(actual.as_path()){return Err(refused())}
    Ok((directory,pins))
}
fn registered_deployment_id(directory:&File)->io::Result<String>{
    if !directory.metadata()?.is_dir(){return Err(refused())}
    Ok(format!("deployment:{}",held_file_identity(directory)?.1))
}
pub fn serve(
    name: &str,
    root: &Path,
    identity: ProcessIdentity,
    source: &mut File,
    deployment: &mut File,
    sg: u64,
    dg: u64,
    desktop_client: Option<DesktopClient>,
) -> io::Result<()> {
    verify_restricted_root(root)?;
    let(source_directory,mut directory_pins)=held_directory(source)?;
    let(deployment_directory,deployment_pins)=held_directory(deployment)?;
    if held_file_identity(&deployment_directory)?.0!=root.canonicalize()?||held_file_identity(&source_directory)?.1==held_file_identity(&deployment_directory)?.1{return Err(refused())}
    directory_pins.extend(deployment_pins);
    let mut pipe = RestrictedPipe::create(name)?;
    let mut controller_pipe = RestrictedPipe::create(&format!("{name}-controller"))?;
    let readiness: ControllerPublisher = Arc::new((Mutex::new(None), Condvar::new()));
    let controller_wait = readiness.clone();
    thread::spawn(move || loop {
        let _ = controller_pipe.exchange(Instant::now() + Duration::from_secs(31), |frame| {
            let parts: Vec<_> = frame.split(' ').collect();
            if parts.len() != 3
                || parts[0] != "WAIT"
                || !matches!(parts[2], "READY" | "BOOTSTRAPPED")
            {
                return "REFUSED".into();
            }
            let done = |state: &Option<ControllerStatus>| {
                state.as_ref().is_none_or(|status| {
                    status.launch_id != parts[1]
                        || matches!(
                            status.phase,
                            ControllerPhase::Failed | ControllerPhase::Bootstrapped
                        )
                        || (parts[2] == "READY"
                            && matches!(
                                status.phase,
                                ControllerPhase::Ready | ControllerPhase::Binding
                            ))
                })
            };
            let Ok(state) = controller_wait.0.lock() else {
                return "REFUSED".into();
            };
            let Ok((state, _)) =
                controller_wait
                    .1
                    .wait_timeout_while(state, Duration::from_secs(25), |state| !done(state))
            else {
                return "REFUSED".into();
            };
            let Some(status) = state.as_ref().filter(|status| {
                status.launch_id == parts[1]
                    && done(&state)
                    && status.phase != ControllerPhase::Failed
            }) else {
                return "REFUSED".into();
            };
            format!(
                "CONTROLLER {} {} {}",
                status.generation, status.birth.pid, status.birth.created_at
            )
        });
    });
    let mut desktop_pipe = RestrictedPipe::create(&format!("{name}-desktop"))?;
    let desktop: DesktopPublisher =
        Arc::new((Mutex::new(DesktopEvents::default()), Condvar::new()));
    let subscriber = desktop.clone();
    let mut ack_pipe = RestrictedPipe::create(&format!("{name}-desktop-ack"))?;
    let ack = desktop.clone();
    thread::spawn(move || loop {
        let _ =
            ack_pipe.exchange_from(Instant::now() + Duration::from_secs(31), |frame, caller| {
                let p: Vec<_> = frame.split(' ').collect();
                if p.len() != 7 || p[0] != "WAIT" {
                    return "REFUSED".into();
                }
                let parsed = (|| -> io::Result<_> {
                    Ok((
                        number(p[1])?,
                        number(p[2])?,
                        unhex(p[3])?,
                        number(p[4])?,
                        number(p[5])?,
                        birth_number(p[6])?,
                    ))
                })();
                let Ok((sg, dg, connection, generation, pid, birth)) = parsed else {
                    return "REFUSED".into();
                };
                let matches = |state: &DesktopEvents| {
                    state.acknowledged.as_ref().is_some_and(|a| {
                        a.sg == sg
                            && a.dg == dg
                            && a.connection == connection
                            && a.generation == generation
                            && u64::from(a.birth.pid) == pid
                            && a.birth.created_at == birth
                    })
                };
                let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(false));
                let monitor = cancelled.clone();
                let notify = ack.clone();
                thread::spawn(move || {
                    if super::native::windows_owner::wait_process_exit(
                        &caller,
                        Instant::now() + Duration::from_secs(26),
                    )
                    .unwrap_or(true)
                    {
                        if let Ok(_state) = notify.0.lock() {
                            monitor.store(true, std::sync::atomic::Ordering::SeqCst);
                            notify.1.notify_all();
                        }
                    }
                });
                let Ok(state) = ack.0.lock() else {
                    return "REFUSED".into();
                };
                let Ok((state, _)) =
                    ack.1
                        .wait_timeout_while(state, Duration::from_secs(25), |state| {
                            !cancelled.load(std::sync::atomic::Ordering::SeqCst) && !matches(state)
                        })
                else {
                    return "REFUSED".into();
                };
                if cancelled.load(std::sync::atomic::Ordering::SeqCst) || !matches(&state) {
                    return "REFUSED".into();
                }
                format!(
                    "ACK {}",
                    hex(&state.acknowledged.as_ref().unwrap().metadata)
                )
            });
    });
    thread::spawn(move || loop {
        let _ = desktop_pipe.exchange(Instant::now() + Duration::from_secs(31), |frame| {
            let Some(after) = frame
                .strip_prefix("WAIT ")
                .and_then(|value| value.parse::<u64>().ok())
            else {
                return "REFUSED".into();
            };
            let Ok(state) = subscriber.0.lock() else {
                return "REFUSED".into();
            };
            let state = if state.revision <= after {
                match subscriber
                    .1
                    .wait_timeout_while(state, Duration::from_secs(25), |state| {
                        state.revision <= after
                    }) {
                    Ok((state, _)) => state,
                    Err(_) => return "REFUSED".into(),
                }
            } else {
                state
            };
            if state.revision <= after {
                return "WAIT".into();
            }
            state
                .event
                .clone()
                .map(|event| format!("EVENT {}", hex(&event)))
                .unwrap_or_else(|| "WAIT".into())
        });
    });
    let endpoint_path = root.join("endpoint-generation");
    let fresh = !endpoint_path.exists();
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(true)
        .share_mode(0)
        .custom_flags(0x00200000);
    if fresh {
        options.create_new(true);
    }
    let mut endpoint = options.open(endpoint_path)?;
    if endpoint.metadata()?.file_attributes() & 0x400 != 0 {
        return Err(refused());
    }
    verify_private_file(&endpoint)?;
    if fresh {
        initialize_counter(&mut endpoint)?;
    }
    let desktop_client = Arc::new(Mutex::new(desktop_client));
    let acceptance=AcceptanceGate::default();
    let normal=NormalGate::default();
    let normal_wait=normal.clone();let normal_desktop=desktop_client.clone();
    let mut normal_pipe=RestrictedPipe::create(&format!("{name}-normal-key"))?;
    thread::spawn(move||loop{
        let _=normal_pipe.exchange_from(Instant::now()+Duration::from_secs(31),|frame,caller|{
            let result=(||->io::Result<bool>{let p:Vec<_>=frame.split(' ').collect();if p.len()!=5||p[0]!="NORMAL_KEY_WAIT"{return Err(refused())}
                let(sg,dg,timeout)=(number(p[1])?,number(p[2])?,number(p[4])?);if timeout==0||timeout>25000{return Err(refused())}
                {let slot=normal_desktop.lock().map_err(|_|refused())?;if !slot.as_ref().is_some_and(|desktop|desktop.accepts(&caller)){return Err(refused())}}
                normal_wait.wait(sg,dg,p[3],&caller,Instant::now()+Duration::from_millis(timeout))
            })();match result{Ok(true)=>"NORMAL_KEY_READY".into(),Ok(false)=>"NORMAL_KEY_UNAVAILABLE".into(),Err(_)=>"NORMAL_KEY_REFUSED".into()}
        });
    });
    let key_wait=acceptance.clone();let key_desktop=desktop_client.clone();
    let mut key_pipe=RestrictedPipe::create(&format!("{name}-acceptance-key"))?;
    thread::spawn(move||loop{
        let _=key_pipe.exchange_from(Instant::now()+Duration::from_secs(31),|frame,caller|{
            let result=(||->io::Result<()>{
                let p:Vec<_>=frame.split(' ').collect();if p.len()!=5||p[0]!="KEY_WAIT"{return Err(refused())}
                let(sg,dg,timeout)=(number(p[1])?,number(p[2])?,number(p[4])?);if timeout==0||timeout>25000{return Err(refused())}
                {let slot=key_desktop.lock().map_err(|_|refused())?;if !slot.as_ref().is_some_and(|desktop|desktop.accepts(&caller)){return Err(refused())}}
                key_wait.wait(sg,dg,p[3],&caller,Instant::now()+Duration::from_millis(timeout))
            })();if result.is_ok(){"KEY_READY".into()}else{"KEY_REFUSED".into()}
        });
    });
    let browser = BrowserCustody::new(name, &identity, desktop_client.clone())?;
    let mut owner = Owner {
        root,
        identity,
        source,
        deployment,
        source_directory,
        deployment_directory,
        _directory_pins:directory_pins,
        sg,
        dg,
        endpoint,
        live: None,
        controller: None,
        desktop,
        desktop_client,
        browser,
        readiness,
        pins: Vec::new(),
        acceptance,
        normal,
        credential_role:StartupCredentialRole::Unbound,
    };
    println!("MANAGED");
    io::stdout().flush()?;
    loop {
        let mut closed = false;
        let _ = pipe.exchange_from(Instant::now() + Duration::from_secs(31), |frame, caller| {
            let reply = owner
                .request(frame, &caller)
                .unwrap_or_else(|_| "REFUSED".into());
            closed = reply == "CLOSED";
            reply
        });
        if closed {
            return Ok(());
        }
        // Client/session disappearance does not drop the kernel leases or engine stdio owner.
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_control_tag_is_root_exact_and_cannot_hide_a_freeze() {
        for value in [
            r#"{"kind":"freeze"}"#,
            r#"{ "caller":{"kind":"agent"}, "kind" : "freeze" }"#,
        ] {
            assert_eq!(control_kind(value).unwrap(), "freeze");
        }
        for value in [
            r#"{"kind":"observe","kind":"freeze"}"#,
            r#"{"kind":"observe","\u006bind":"freeze"}"#,
            r#"{"kind":"free\u007ae"}"#,
        ] {
            assert!(control_kind(value).is_err());
        }
        assert_eq!(
            control_kind(r#"{"message":"\"kind\":\"freeze\"","kind":"observe"}"#).unwrap(),
            "observe"
        );
    }
}
