//! Private, same-process extension of PromotionLease. Not an installed production launcher.
use super::native::{
    managed_engine::{observe_recorded_job, JobObservation, ManagedEngine, ManagedLaunch},
    windows_owner::{
        held_file_identity, verify_private_file, verify_restricted_root, ProcessIdentity,
        RestrictedPipe,
    },
};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
    time::{Duration, Instant},
};

fn refused() -> io::Error {
    io::Error::other("managed_owner_refused")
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
#[link(name = "bcrypt")]
unsafe extern "system" {
    fn BCryptOpenAlgorithmProvider(
        algorithm: *mut *mut std::ffi::c_void,
        name: *const u16,
        implementation: *const u16,
        flags: u32,
    ) -> i32;
    fn BCryptHash(
        algorithm: *mut std::ffi::c_void,
        secret: *const u8,
        secret_size: u32,
        input: *const u8,
        input_size: u32,
        output: *mut u8,
        output_size: u32,
    ) -> i32;
    fn BCryptCloseAlgorithmProvider(algorithm: *mut std::ffi::c_void, flags: u32) -> i32;
}
fn checksum(value: &str) -> io::Result<String> {
    let name: Vec<_> = "SHA256".encode_utf16().chain(Some(0)).collect();
    let mut algorithm = std::ptr::null_mut();
    if unsafe { BCryptOpenAlgorithmProvider(&mut algorithm, name.as_ptr(), std::ptr::null(), 0) }
        < 0
    {
        return Err(refused());
    }
    let mut output = [0u8; 32];
    let status = unsafe {
        BCryptHash(
            algorithm,
            std::ptr::null(),
            0,
            value.as_ptr(),
            value.len() as u32,
            output.as_mut_ptr(),
            32,
        )
    };
    unsafe {
        BCryptCloseAlgorithmProvider(algorithm, 0);
    }
    if status < 0 {
        return Err(refused());
    }
    Ok(output.iter().map(|b| format!("{b:02x}")).collect())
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
}
struct Owner<'a> {
    root: &'a Path,
    identity: ProcessIdentity,
    source: &'a mut File,
    deployment: &'a mut File,
    sg: u64,
    dg: u64,
    endpoint: File,
    live: Option<Live>,
    pins: Vec<File>,
}
impl Owner<'_> {
    fn birth(&self, launch: &str) -> io::Result<(u64, ProcessIdentity, String)> {
        id(launch)?;
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x00200000)
            .open(self.root.join(format!("engine-{launch}.birth")))?;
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
    fn request(&mut self, frame: &str) -> io::Result<String> {
        let p: Vec<_> = frame.split('\t').collect();
        if p.len() < 5 || p[0] != "OWNER1" {
            return Err(refused());
        }
        let prior_sg = number(p[1])?;
        let prior_dg = number(p[2])?;
        if p[4] != "BEGIN" && p[4] != "BEGIN_RESULT" && (prior_sg != self.sg || prior_dg != self.dg)
        {
            return Err(refused());
        }
        let timeout = number(p[3])?;
        if timeout == 0 || timeout > 30000 {
            return Err(refused());
        }
        let deadline = Instant::now() + Duration::from_millis(timeout);
        match p[4] {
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
            "ASSERT" if p.len() == 5 => Ok(format!(
                "LEASE {} {} {} {}",
                self.identity.pid, self.identity.created_at, self.sg, self.dg
            )),
            "BEGIN" | "BEGIN_RESULT" if p.len() == 8 => {
                id(p[5])?;
                number(p[6])?;
                id(p[7])?;
                let path = self.root.join(format!("begin-{}-{}-{}", p[5], p[6], p[7]));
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
                    if parts.len() != 5
                        || parts[0] != "BEGIN1"
                        || number(parts[3])? != self.sg
                        || number(parts[4])? != self.dg
                    {
                        return Err(refused());
                    }
                    if p[4] == "BEGIN"
                        && (prior_sg != self.sg || prior_dg != self.dg)
                        && (number(parts[1])? != prior_sg || number(parts[2])? != prior_dg)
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
                self.sg = advance_counter(self.source)?;
                self.dg = advance_counter(self.deployment)?;
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .share_mode(1)
                    .open(path)?;
                verify_private_file(&file)?;
                file.write_all(
                    seal(&format!(
                        "BEGIN1\t{prior_sg}\t{prior_dg}\t{}\t{}",
                        self.sg, self.dg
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
                let file = OpenOptions::new()
                    .read(true)
                    .share_mode(1)
                    .custom_flags(0x00200000)
                    .open(Path::new(&path))?;
                if !file.metadata()?.is_file() || file.metadata()?.file_attributes() & 0x400 != 0 {
                    return Err(refused());
                }
                self.pins.push(file);
                Ok("PINNED".into())
            }
            "OBSERVE" if p.len() == 6 => {
                let (generation, birth, job) = self.birth(p[5])?;
                match observe_recorded_job(&job) {
                    JobObservation::Stopped => Ok(format!(
                        "STOPPED {generation} {} {}",
                        birth.pid, birth.created_at
                    )),
                    JobObservation::Running(count) => Ok(format!(
                        "RUNNING {generation} {} {} {count}",
                        birth.pid, birth.created_at
                    )),
                    JobObservation::Unknown => Ok("UNKNOWN".into()),
                }
            }
            "LAUNCH" if p.len() >= 12 => {
                let launch_id = id(p[5])?.to_string();
                if let Some(live) = &self.live {
                    if live.launch_id == launch_id {
                        if live.private_spec != p[6..].join("\t")
                            || live.listening.is_empty()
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
                verify_restricted_root(Path::new(&cwd))?;
                let pin = OpenOptions::new()
                    .read(true)
                    .share_mode(1)
                    .custom_flags(0x00200000)
                    .open(&program)?;
                if !pin.metadata()?.is_file() || pin.metadata()?.file_attributes() & 0x400 != 0 {
                    return Err(refused());
                }
                self.pins.push(pin);
                let generation = advance_counter(&mut self.endpoint)?;
                let job = format!(
                    "Local\\self-edit-engine-{}-{}-{generation}",
                    self.identity.pid, self.identity.created_at
                );
                let birth_file = self.root.join(format!("engine-{launch_id}.birth"));
                let engine = ManagedEngine::launch(
                    ManagedLaunch {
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
                    },
                    deadline,
                    |birth| {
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
                    },
                )?;
                // Retain custody even if startup metadata times out; reconciliation must observe/stop it.
                self.live = Some(Live {
                    launch_id,
                    generation,
                    engine,
                    listening: String::new(),
                    private_spec: p[6..].join("\t"),
                });
                let live = self.live.as_mut().unwrap();
                live.listening = live.engine.read_metadata(deadline)?;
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
                if let Some(live) = &mut self.live {
                    if live.launch_id == p[5] {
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
                if live.engine.active_processes()? == 0 {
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
            "CONTROL" if p.len() == 8 => {
                let live = self
                    .live
                    .as_ref()
                    .filter(|l| l.launch_id == p[5])
                    .ok_or_else(refused)?;
                if live.engine.active_processes()? == 0 {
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
                let input = unhex(p[7])?;
                live.engine.write_control(&input, deadline)?;
                let correlation = format!("\"request_id\":\"{}\"", p[6]);
                loop {
                    let reply = live.engine.read_metadata(deadline)?;
                    if reply.contains(&correlation) {
                        break Ok(format!("CONTROL {}", hex(&reply)));
                    }
                }
            }
            "SHUTDOWN" if p.len() == 5 => {
                if let Some(live) = &mut self.live {
                    live.engine.stop(&live.engine.identity(), deadline)?;
                }
                self.all_stopped()?;
                Ok("CLOSED".into())
            }
            _ => Err(refused()),
        }
    }
}
pub fn serve(
    name: &str,
    root: &Path,
    identity: ProcessIdentity,
    source: &mut File,
    deployment: &mut File,
    sg: u64,
    dg: u64,
) -> io::Result<()> {
    verify_restricted_root(root)?;
    let mut pipe = RestrictedPipe::create(name)?;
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
    let mut owner = Owner {
        root,
        identity,
        source,
        deployment,
        sg,
        dg,
        endpoint,
        live: None,
        pins: Vec::new(),
    };
    println!("MANAGED");
    io::stdout().flush()?;
    loop {
        let mut closed = false;
        let _ = pipe.exchange(Instant::now() + Duration::from_secs(31), |frame| {
            let reply = owner.request(frame).unwrap_or_else(|_| "REFUSED".into());
            closed = reply == "CLOSED";
            reply
        });
        if closed {
            return Ok(());
        }
        // Client/session disappearance does not drop the kernel leases or engine stdio owner.
    }
}
