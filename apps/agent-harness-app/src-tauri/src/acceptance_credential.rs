//! Task-only, std-only one-shot transport. No production installer or launch path activates it.
//! The caller must bind the returned scope to the current held native registration and complete
//! immutable engine closure before launch. This module never accepts a credential name or env map.
use super::reviewed_artifact::{PinnedArtifact, ReviewedArtifact};
use super::windows_owner::{
    acceptance_input_finished, acceptance_read_byte, acceptance_stdin, self_identity,
    DesktopClient, ProcessIdentity, RestrictedPipe,
};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::{
    fs::File,
    io::{self, Write},
    time::{Duration, Instant},
};

fn refused() -> io::Error {
    io::Error::other("acceptance_credential_refused")
}
fn hex_id(value: &str, size: usize) -> bool {
    value.len() == size
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn positive(value: &str) -> io::Result<u64> {
    let number = value.parse::<u64>().map_err(|_| refused())?;
    if number == 0 || number > 9_007_199_254_740_991 || number.to_string() != value {
        return Err(refused());
    }
    Ok(number)
}
fn birth(value: &str) -> io::Result<u64> {
    let number = value.parse::<u64>().map_err(|_| refused())?;
    if number == 0 || number.to_string() != value {
        return Err(refused());
    }
    Ok(number)
}
fn wipe(bytes: &mut [u8]) {
    for byte in bytes {
        unsafe { std::ptr::write_volatile(byte, 0) }
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// Manifest entries are data, never caller supplied executable arguments or environment maps.
pub struct ClosureEntry {
    pub path: String,
    pub digest: String,
    pub bytes: u64,
}
pub struct EngineClosure {
    pub manifest: ReviewedArtifact,
    pub runtime: ReviewedArtifact,
    pub build_id: String,
    pub entry: ClosureEntry,
    pub assets: Vec<ClosureEntry>,
    pub configuration: ReviewedArtifact,
    pub acceptance_directory: PathBuf,
    pub data_directory: PathBuf,
}
pub struct PinnedEngineClosure {
    pub(crate) program: PathBuf,
    pub(crate) script: PathBuf,
    pub(crate) configuration: PathBuf,
    pub(crate) manifest_digest: String,
    pub(crate) configuration_digest: String,
    acceptance_directory: PathBuf,
    data_directory: PathBuf,
    pub(crate) data_directory_file_id: String,
    _data_pins: Vec<File>,
    _pins: Vec<PinnedArtifact>,
}
fn json_string(value: &str) -> io::Result<String> {
    // Paths and fixed build references contain no controls. JSON.stringify emits the
    // same UTF-8/quote/backslash representation for this bounded alphabet.
    if value.chars().any(|c| c < ' ') {
        return Err(refused());
    }
    Ok(format!(
        "\"{}\"",
        value.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}
fn relative_entry(root: &Path, entry: &ClosureEntry) -> io::Result<PathBuf> {
    let path = Path::new(&entry.path);
    if entry.path.is_empty()
        || entry.path.len() > 1024
        || entry.path.contains([':', '\\'])
        || entry
            .path
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
        || path.is_absolute()
        || !path.components().all(|c| matches!(c, Component::Normal(_)))
        || !hex_id(&entry.digest, 64)
        || entry.bytes == 0
        || entry.bytes > 64 * 1024 * 1024
    {
        return Err(refused());
    }
    Ok(root.join(path))
}
fn manifest_entry(entry: &ClosureEntry) -> io::Result<String> {
    Ok(format!(
        "{{\"path\":{},\"digest\":{},\"bytes\":{}}}",
        json_string(&entry.path)?,
        json_string(&entry.digest)?,
        entry.bytes
    ))
}
fn canonical_configuration(bytes: &[u8]) -> io::Result<()> {
    let text = std::str::from_utf8(bytes).map_err(|_| refused())?;
    let prefix="{\"version\":1,\"model\":\"deepseek:deepseek-flash\",\"provider_id\":\"deepseek\",\"credential_ref\":\"secret:env:DEEPSEEK_API_KEY\",\"context_length\":";
    let rest = text
        .strip_prefix(prefix)
        .and_then(|s| s.strip_suffix('}'))
        .ok_or_else(refused)?;
    let (context, rest) = rest
        .split_once(",\"max_completion_tokens\":")
        .ok_or_else(refused)?;
    let (completion, output) = rest
        .split_once(",\"max_output_tokens\":")
        .ok_or_else(refused)?;
    let (context, completion, output) =
        (positive(context)?, positive(completion)?, positive(output)?);
    if context > 1048576
        || completion > 393216
        || completion > context
        || output > 8192
        || output > completion
    {
        return Err(refused());
    }
    Ok(())
}
impl EngineClosure {
    /// Full native pin/verify, including exact canonical manifest bytes. No omitted
    /// companion, alternate runtime or configuration replacement can acquire a slot.
    pub fn pin(&self, deadline: Instant) -> io::Result<PinnedEngineClosure> {
        if !hex_id(&self.build_id, 40)
            || self.assets.len() > 32
            || !self.acceptance_directory.is_absolute()
        {
            return Err(refused());
        }
        let configuration_root = self.acceptance_directory.canonicalize()?;
        super::windows_owner::verify_restricted_root(&self.data_directory)?;
        let data_pins = super::reviewed_artifact::pin_path(&self.data_directory)?;
        let data_file = data_pins.first().ok_or_else(refused)?;
        let (data_directory, data_directory_file_id) =
            super::windows_owner::held_file_identity(data_file)?;
        if !data_file.metadata()?.is_dir()
            || configuration_root == data_directory
            || !configuration_root.starts_with(&data_directory)
        {
            return Err(refused());
        }
        if self.configuration.path.file_name() != Some(std::ffi::OsStr::new("configuration.json"))
            || self
                .configuration
                .path
                .parent()
                .ok_or_else(refused)?
                .canonicalize()?
                != configuration_root
        {
            return Err(refused());
        }
        let mut manifest = self.manifest.pin(deadline)?;
        let mut configuration = self.configuration.pin(deadline)?;
        canonical_configuration(&configuration.private_bytes(4096)?)?;
        let root = self.manifest.path.parent().ok_or_else(refused)?;
        let script = relative_entry(root, &self.entry)?;
        let mut seen = std::collections::HashSet::new();
        seen.insert(self.entry.path.to_ascii_lowercase());
        let mut pins = vec![self.runtime.pin(deadline)?];
        let entry = ReviewedArtifact {
            path: script.clone(),
            digest: self.entry.digest.clone(),
        };
        pins.push(entry.pin(deadline)?);
        if std::fs::metadata(&script)?.len() != self.entry.bytes {
            return Err(refused());
        }
        let mut assets = Vec::new();
        for asset in &self.assets {
            let path = relative_entry(root, asset)?;
            if !seen.insert(asset.path.to_ascii_lowercase()) {
                return Err(refused());
            }
            pins.push(
                ReviewedArtifact {
                    path: path.clone(),
                    digest: asset.digest.clone(),
                }
                .pin(deadline)?,
            );
            if std::fs::metadata(path)?.len() != asset.bytes {
                return Err(refused());
            }
            assets.push(manifest_entry(asset)?);
        }
        let expected=format!("{{\"version\":1,\"tier\":\"trusted_bun_script\",\"buildId\":{},\"runtime\":{{\"program\":{},\"digest\":{}}},\"entry\":{},\"assets\":[{}]}}",json_string(&self.build_id)?,json_string(self.runtime.path.to_str().ok_or_else(refused)?)?,json_string(&self.runtime.digest)?,manifest_entry(&self.entry)?,assets.join(","));
        if manifest.private_bytes(65536)? != expected.as_bytes() {
            return Err(refused());
        }
        pins.push(manifest);
        pins.push(configuration);
        Ok(PinnedEngineClosure {
            program: self.runtime.path.clone(),
            script,
            configuration: self.configuration.path.clone(),
            manifest_digest: self.manifest.digest.clone(),
            configuration_digest: self.configuration.digest.clone(),
            acceptance_directory: self.acceptance_directory.clone(),
            data_directory,
            data_directory_file_id,
            _data_pins: data_pins,
            _pins: pins,
        })
    }
}

struct BoundEngine {
    scope: AcceptanceScope,
    closure: PinnedEngineClosure,
    desktop: DesktopClient,
    deadline: Instant,
}
enum FetchState {
    Empty,
    Fetching(Arc<BoundEngine>),
    Ready {
        binding: Arc<BoundEngine>,
        credential: EngineCredential,
    },
    Consumed(Arc<BoundEngine>),
    Revoked,
}
#[derive(Clone)]
pub struct AcceptanceGate(Arc<(Mutex<FetchState>, Condvar)>);
impl Default for AcceptanceGate {
    fn default() -> Self {
        Self(Arc::new((Mutex::new(FetchState::Empty), Condvar::new())))
    }
}
/// Keeps the immutable closure pinned for the entire exact engine lifetime. The owner
/// stores this fact beside its retained engine handle, independently of credential bytes.
pub struct ConsumedEngineGrant {
    _binding: Arc<BoundEngine>,
}
impl AcceptanceGate {
    pub fn bind(
        &self,
        scope: AcceptanceScope,
        closure: PinnedEngineClosure,
        publisher_name: String,
        publisher: ProcessIdentity,
        desktop: DesktopClient,
        deadline: Instant,
    ) -> io::Result<()> {
        scope.validate()?;
        if scope.engine_manifest_digest != closure.manifest_digest
            || scope.configuration_digest != closure.configuration_digest
            || scope.data_directory_file_id != closure.data_directory_file_id
            || Instant::now() >= deadline
            || deadline.saturating_duration_since(Instant::now()) > Duration::from_secs(30)
        {
            return Err(refused());
        }
        let publisher_client = DesktopClient::open(&publisher)?;
        let current = DesktopClient::open(&self_identity()?)?;
        if !publisher_client.same_image(&current) || !desktop.is_running() {
            return Err(refused());
        }
        let binding = Arc::new(BoundEngine {
            scope,
            closure,
            desktop,
            deadline,
        });
        {
            let mut state = self.0 .0.lock().map_err(|_| refused())?;
            if !matches!(*state, FetchState::Empty) {
                return Err(refused());
            }
            *state = FetchState::Fetching(binding.clone());
        }
        let gate = self.clone();
        std::thread::spawn(move || {
            let result = (|| {
                if !publisher_client.is_running() {
                    return Err(refused());
                }
                let frame = binding.scope.fetch_frame()?;
                let response = super::windows_owner::private_owner_request(
                    &publisher_name,
                    &publisher,
                    &frame,
                    binding.deadline,
                )?;
                EngineCredential::from_response(response)
            })();
            if let Ok(mut state) = gate.0 .0.lock() {
                if matches!(&*state,FetchState::Fetching(active) if Arc::ptr_eq(active,&binding)) {
                    *state = match result {
                        Ok(credential)
                            if Instant::now() < binding.deadline
                                && binding.desktop.is_running() =>
                        {
                            FetchState::Ready {
                                binding: binding.clone(),
                                credential,
                            }
                        }
                        _ => FetchState::Revoked,
                    };
                }
                gate.0 .1.notify_all();
                // Ready bytes have the same finite lifetime as a pending fetch. A
                // client that never waits or launches cannot retain a ready secret.
                while matches!(&*state,FetchState::Ready{binding:active,..} if Arc::ptr_eq(active,&binding))
                {
                    let remaining = binding.deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        *state = FetchState::Revoked;
                        gate.0 .1.notify_all();
                        break;
                    }
                    let Ok((next, _)) = gate.0 .1.wait_timeout(state, remaining) else {
                        return;
                    };
                    state = next;
                }
            }
        });
        Ok(())
    }
    fn binding(state: &FetchState) -> Option<&Arc<BoundEngine>> {
        match state {
            FetchState::Fetching(binding)
            | FetchState::Ready { binding, .. }
            | FetchState::Consumed(binding) => Some(binding),
            _ => None,
        }
    }
    fn matches(
        binding: &BoundEngine,
        sg: u64,
        dg: u64,
        launch: &str,
        caller: &ProcessIdentity,
    ) -> bool {
        binding.desktop.accepts(caller)
            && binding.scope.source_generation == sg
            && binding.scope.deployment_generation == dg
            && binding.scope.launch_key == launch
    }
    pub fn wait(
        &self,
        sg: u64,
        dg: u64,
        launch: &str,
        caller: &ProcessIdentity,
        deadline: Instant,
    ) -> io::Result<()> {
        let mut state = self.0 .0.lock().map_err(|_| refused())?;
        loop {
            let binding = Self::binding(&state)
                .filter(|binding| Self::matches(binding, sg, dg, launch, caller))
                .ok_or_else(refused)?;
            if Instant::now() >= deadline || Instant::now() >= binding.deadline {
                *state = FetchState::Revoked;
                self.0 .1.notify_all();
                return Err(refused());
            }
            match &*state {
                FetchState::Ready { .. } => return Ok(()),
                FetchState::Fetching(_) => {
                    let remaining = std::cmp::min(deadline, binding.deadline)
                        .saturating_duration_since(Instant::now());
                    state = self
                        .0
                         .1
                        .wait_timeout(state, remaining)
                        .map_err(|_| refused())?
                        .0;
                }
                _ => return Err(refused()),
            }
        }
    }
    pub fn revoke(&self) {
        if let Ok(mut state) = self.0 .0.lock() {
            *state = FetchState::Revoked;
            self.0 .1.notify_all();
        }
    }
    pub fn consume(
        &self,
        sg: u64,
        dg: u64,
        launch: &str,
        caller: &ProcessIdentity,
        program: &Path,
        argv: &[String],
    ) -> io::Result<(EngineCredential, ConsumedEngineGrant)> {
        let mut state = self.0 .0.lock().map_err(|_| refused())?;
        let binding = Self::binding(&state)
            .filter(|binding| Self::matches(binding, sg, dg, launch, caller))
            .ok_or_else(refused)?;
        if Instant::now() >= binding.deadline || !matches!(*state, FetchState::Ready { .. }) {
            *state = FetchState::Revoked;
            self.0 .1.notify_all();
            return Err(refused());
        }
        let closure = &binding.closure;
        // A single fixed model invocation. No keys reach preflight, cleanup, controller,
        // helper or an alternate script, configuration, executable or environment map.
        let same = |value: &str, expected: &Path| {
            Path::new(value).canonicalize().is_ok_and(|value| {
                expected
                    .canonicalize()
                    .is_ok_and(|expected| value == expected)
            })
        };
        let valid = (|| -> io::Result<()> {
            if argv.len() != 11
                || argv[0] != "--no-install"
                || argv[1] != "--no-env-file"
                || !same(&argv[2], &closure.script)
                || argv[3] != "--data"
                || argv[5] != "--browser-acceptance-mode"
                || argv[6] != "model"
                || argv[7] != "--browser-acceptance-dir"
                || !same(&argv[8], &closure.acceptance_directory)
                || argv[9] != "--browser-acceptance-config"
                || !same(&argv[10], &closure.configuration)
                || program.canonicalize()? != closure.program.canonicalize()?
            {
                return Err(refused());
            }
            let ordinary = |path: &Path| {
                path.to_str()
                    .map(|text| text.strip_prefix("\\\\?\\").unwrap_or(text).to_owned())
            };
            // The exact native spelling is fixed too: do not hand Bun a mutable
            // drive mapping, reparse alias, ancestor or sibling for the same grant.
            if ordinary(Path::new(&argv[4])) != ordinary(&closure.data_directory) {
                return Err(refused());
            }
            let data = super::reviewed_artifact::pin_path(Path::new(&argv[4]))?;
            let (data_path, data_id) =
                super::windows_owner::held_file_identity(data.first().ok_or_else(refused)?)?;
            if data_path != closure.data_directory || data_id != closure.data_directory_file_id {
                return Err(refused());
            }
            Ok(())
        })();
        if valid.is_err() {
            *state = FetchState::Revoked;
            self.0 .1.notify_all();
            return Err(refused());
        }
        let previous = std::mem::replace(&mut *state, FetchState::Revoked);
        let FetchState::Ready {
            binding,
            credential,
        } = previous
        else {
            return Err(refused());
        };
        *state = FetchState::Consumed(binding.clone());
        self.0 .1.notify_all();
        Ok((credential, ConsumedEngineGrant { _binding: binding }))
    }
}

/// No Debug/Clone/Display: values must never enter diagnostics or general metadata.
pub struct EngineCredential(Vec<u8>);
impl Drop for EngineCredential {
    fn drop(&mut self) {
        wipe(&mut self.0)
    }
}
impl EngineCredential {
    fn new(bytes: Vec<u8>) -> io::Result<Self> {
        let secret = Self(bytes);
        if secret.0.is_empty()
            || secret.0.len() > 4096
            || !secret.0.iter().all(|b| (33..=126).contains(b))
        {
            return Err(refused());
        }
        Ok(secret)
    }
    /// Only the fixed engine environment builder may use the bytes; they are not a generic getter.
    pub(crate) fn engine_bytes(&self) -> &[u8] {
        &self.0
    }
    fn response(&self) -> String {
        let mut output = String::with_capacity(8 + self.0.len() * 2);
        output.push_str("SECRET1 ");
        for byte in &self.0 {
            use std::fmt::Write;
            let _ = write!(output, "{byte:02x}");
        }
        output
    }
    pub fn from_response(mut response: String) -> io::Result<Self> {
        let result = (|| {
            let value = response.strip_prefix("SECRET1 ").ok_or_else(refused)?;
            if value.len() > 8192 || value.len() % 2 != 0 || !hex_id(value, value.len()) {
                return Err(refused());
            }
            let bytes = value
                .as_bytes()
                .chunks_exact(2)
                .map(|p| {
                    u8::from_str_radix(std::str::from_utf8(p).map_err(|_| refused())?, 16)
                        .map_err(|_| refused())
                })
                .collect::<io::Result<Vec<_>>>()?;
            Self::new(bytes)
        })();
        unsafe { wipe(response.as_bytes_mut()) }
        result
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct AcceptanceScope {
    pub task_id: String,
    pub engine_manifest_digest: String,
    pub configuration_digest: String,
    pub source_directory_file_id: String,
    pub deployment_directory_file_id: String,
    pub data_directory_file_id: String,
    pub source_generation: u64,
    pub deployment_generation: u64,
    pub launch_key: String,
}
impl AcceptanceScope {
    pub fn validate(&self) -> io::Result<()> {
        if ![
            &self.task_id,
            &self.engine_manifest_digest,
            &self.configuration_digest,
            &self.launch_key,
        ]
        .iter()
        .all(|v| hex_id(v, 64))
            || ![
                &self.source_directory_file_id,
                &self.deployment_directory_file_id,
                &self.data_directory_file_id,
            ]
            .iter()
            .all(|v| hex_id(v, 48))
            || self.source_directory_file_id == self.deployment_directory_file_id
            || self.data_directory_file_id == self.source_directory_file_id
            || self.data_directory_file_id == self.deployment_directory_file_id
            || self.source_generation == 0
            || self.deployment_generation == 0
            || self.source_generation > 9_007_199_254_740_991
            || self.deployment_generation > 9_007_199_254_740_991
        {
            return Err(refused());
        }
        Ok(())
    }
    pub fn fetch_frame(&self) -> io::Result<String> {
        self.validate()?;
        Ok(format!(
            "FETCH1\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
            self.task_id,
            self.engine_manifest_digest,
            self.configuration_digest,
            self.source_directory_file_id,
            self.deployment_directory_file_id,
            self.data_directory_file_id,
            self.source_generation,
            self.deployment_generation,
            self.launch_key
        ))
    }
}

enum Slot {
    Armed(EngineCredential),
    Consumed,
    Revoked,
}
pub struct Publisher {
    owner: DesktopClient,
    outer: Option<DesktopClient>,
    scope: AcceptanceScope,
    slot: Slot,
    deadline: Instant,
}
impl Publisher {
    fn new(
        owner: DesktopClient,
        scope: AcceptanceScope,
        secret: EngineCredential,
        deadline: Instant,
    ) -> io::Result<Self> {
        scope.validate()?;
        let current = DesktopClient::open(&self_identity()?)?;
        if !owner.is_running() || !owner.same_image(&current) || Instant::now() >= deadline {
            return Err(refused());
        }
        Ok(Self {
            owner,
            outer: None,
            scope,
            slot: Slot::Armed(secret),
            deadline,
        })
    }
    pub fn revoke(&mut self) {
        self.slot = Slot::Revoked;
    }
    fn request(&mut self, input: &str, caller: &ProcessIdentity) -> String {
        if Instant::now() >= self.deadline
            || !self.owner.is_running()
            || self.outer.as_ref().is_some_and(|outer| !outer.is_running())
        {
            self.revoke();
            return "REFUSED".into();
        }
        // A foreign process or stale scope cannot consume or cancel the legitimate owner's slot.
        if !self.owner.accepts(caller) || self.scope.fetch_frame().ok().as_deref() != Some(input) {
            return "REFUSED".into();
        }
        match std::mem::replace(&mut self.slot, Slot::Consumed) {
            Slot::Armed(secret) => secret.response(),
            previous => {
                self.slot = previous;
                "REFUSED".into()
            }
        }
    }
    pub fn serve(&mut self, pipe: &mut RestrictedPipe) -> io::Result<()> {
        while Instant::now() < self.deadline
            && self.owner.is_running()
            && self.outer.as_ref().is_none_or(|outer| outer.is_running())
        {
            pipe.exchange_from(self.deadline, |frame, caller| self.request(frame, &caller))?;
            // Keep the consumed slot until its bounded deadline so exact duplicates receive a
            // refusal rather than being mistaken for a publisher startup race.
        }
        self.revoke();
        Ok(())
    }
}
fn line(input: &mut File, maximum: usize, deadline: Instant) -> io::Result<String> {
    let mut bytes = Vec::new();
    loop {
        let byte = acceptance_read_byte(input, deadline)?;
        if byte == b'\n' {
            break;
        }
        if bytes.len() >= maximum || byte == b'\r' || byte != b'\t' && !(32..=126).contains(&byte) {
            return Err(refused());
        }
        bytes.push(byte)
    }
    String::from_utf8(bytes).map_err(|_| refused())
}
/// DEEPSEEK1 + ARM1 are read only from the OS-verified anonymous input channel. No key
/// bytes are accepted from arguments, environment, records, named-pipe requests or files.
pub fn publisher_from_stdin(outer: &DesktopClient, deadline: Instant) -> io::Result<Publisher> {
    let mut input = acceptance_stdin(outer)?;
    let header = line(&mut input, 256, deadline)?;
    let h: Vec<_> = header.split('\t').collect();
    if h.len() != 5 || h[0] != "DEEPSEEK1" || !h[1..4].iter().all(|v| hex_id(v, 64)) {
        return Err(refused());
    }
    let count = usize::try_from(positive(h[4])?).map_err(|_| refused())?;
    if count > 4096 {
        return Err(refused());
    }
    let mut secret = EngineCredential(Vec::with_capacity(count));
    for _ in 0..count {
        secret.0.push(acceptance_read_byte(&mut input, deadline)?)
    }
    if acceptance_read_byte(&mut input, deadline)? != b'\n'
        || !secret.0.iter().all(|b| (33..=126).contains(b))
    {
        return Err(refused());
    }
    let arm = line(&mut input, 512, deadline)?;
    let a: Vec<_> = arm.split('\t').collect();
    if a.len() != 9 || a[0] != "ARM1" {
        return Err(refused());
    }
    let owner = DesktopClient::open(&ProcessIdentity {
        pid: u32::try_from(positive(a[1])?).map_err(|_| refused())?,
        created_at: birth(a[2])?,
    })?;
    let scope = AcceptanceScope {
        task_id: h[1].into(),
        engine_manifest_digest: h[2].into(),
        configuration_digest: h[3].into(),
        source_directory_file_id: a[3].into(),
        deployment_directory_file_id: a[4].into(),
        data_directory_file_id: a[5].into(),
        source_generation: positive(a[6])?,
        deployment_generation: positive(a[7])?,
        launch_key: a[8].into(),
    };
    acceptance_input_finished(&input, deadline)?;
    if !outer.is_running() {
        return Err(refused());
    }
    let mut publisher = Publisher::new(owner, scope, secret, deadline)?;
    publisher.outer = Some(DesktopClient::open(&outer.identity())?);
    Ok(publisher)
}
pub fn run_publisher(arguments: &[String]) -> io::Result<()> {
    if arguments.len() != 5 || arguments[0] != "--acceptance-publisher" {
        return Err(refused());
    }
    let outer = DesktopClient::open(&ProcessIdentity {
        pid: u32::try_from(positive(&arguments[2])?).map_err(|_| refused())?,
        created_at: birth(&arguments[3])?,
    })?;
    let milliseconds = positive(&arguments[4])?;
    if milliseconds > 30000 {
        return Err(refused());
    }
    let deadline = Instant::now() + Duration::from_millis(milliseconds);
    let mut pipe = RestrictedPipe::create(&arguments[1])?;
    let own = self_identity()?;
    println!("PUBLISHER {} {}", own.pid, own.created_at);
    io::stdout().flush()?;
    let mut publisher = publisher_from_stdin(&outer, deadline)?;
    publisher.serve(&mut pipe)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scope() -> AcceptanceScope {
        AcceptanceScope {
            task_id: "1".repeat(64),
            engine_manifest_digest: "2".repeat(64),
            configuration_digest: "3".repeat(64),
            source_directory_file_id: "4".repeat(48),
            deployment_directory_file_id: "5".repeat(48),
            data_directory_file_id: "7".repeat(48),
            source_generation: 1,
            deployment_generation: 2,
            launch_key: "6".repeat(64),
        }
    }
    fn config() -> String {
        "{\"version\":1,\"model\":\"deepseek:deepseek-flash\",\"provider_id\":\"deepseek\",\"credential_ref\":\"secret:env:DEEPSEEK_API_KEY\",\"context_length\":128000,\"max_completion_tokens\":8192,\"max_output_tokens\":2048}".into()
    }
    #[test]
    fn finite_configuration_refuses_literals_duplicates_unknowns_and_bad_limits() {
        assert!(canonical_configuration(config().as_bytes()).is_ok());
        for value in [
            config().replace("secret:env:DEEPSEEK_API_KEY", "literal-secret"),
            config().replace("128000", "0"),
            config().replace("8192", "9999999"),
            config().replace("2048", "8193"),
            config().replace("}", ",\"key\":\"literal-secret\"}"),
            config().replace("}", ",\"credential_ref\":\"literal-secret\"}"),
            format!("{}\n", config()),
        ] {
            assert!(canonical_configuration(value.as_bytes()).is_err())
        }
    }
    struct ArtifactFixture {
        root: PathBuf,
        closure: EngineClosure,
    }
    impl ArtifactFixture {
        fn new() -> Self {
            use super::super::{
                reviewed_artifact::{digest, random_reference},
                windows_owner::create_restricted_root,
            };
            let root = std::env::temp_dir().join(format!(
                "acceptance-closure-{}",
                random_reference().unwrap()
            ));
            create_restricted_root(&root).unwrap();
            let data = root.join("data");
            create_restricted_root(&data).unwrap();
            let acceptance = data.join("acceptance");
            create_restricted_root(&acceptance).unwrap();
            let artifact = |path: PathBuf, bytes: &[u8]| {
                std::fs::write(&path, bytes).unwrap();
                let digest = digest(
                    &mut File::open(&path).unwrap(),
                    Instant::now() + Duration::from_secs(2),
                )
                .unwrap();
                ReviewedArtifact { path, digest }
            };
            let runtime = artifact(
                root.join("runtime.fixture"),
                b"inert synthetic runtime bytes",
            );
            let script = artifact(root.join("engine.js"), b"export const synthetic = true;");
            let entry = ClosureEntry {
                path: "engine.js".into(),
                digest: script.digest,
                bytes: std::fs::metadata(script.path).unwrap().len(),
            };
            let asset = artifact(root.join("companion.asset"), b"inert companion bytes");
            let asset = ClosureEntry {
                path: "companion.asset".into(),
                digest: asset.digest,
                bytes: std::fs::metadata(asset.path).unwrap().len(),
            };
            let configuration =
                artifact(acceptance.join("configuration.json"), config().as_bytes());
            let build_id = "1".repeat(40);
            let manifest_text=format!("{{\"version\":1,\"tier\":\"trusted_bun_script\",\"buildId\":{},\"runtime\":{{\"program\":{},\"digest\":{}}},\"entry\":{},\"assets\":[{}]}}",json_string(&build_id).unwrap(),json_string(runtime.path.to_str().unwrap()).unwrap(),json_string(&runtime.digest).unwrap(),manifest_entry(&entry).unwrap(),manifest_entry(&asset).unwrap());
            let manifest = artifact(
                root.join("engine.js.manifest.json"),
                manifest_text.as_bytes(),
            );
            Self {
                root,
                closure: EngineClosure {
                    manifest,
                    runtime,
                    build_id,
                    entry,
                    assets: vec![asset],
                    configuration,
                    acceptance_directory: acceptance,
                    data_directory: data,
                },
            }
        }
    }
    impl Drop for ArtifactFixture {
        fn drop(&mut self) {
            let temp = std::env::temp_dir().canonicalize().unwrap();
            let root = self.root.canonicalize().unwrap();
            assert_eq!(root.parent(), Some(temp.as_path()));
            std::fs::remove_dir_all(&root).unwrap();
        }
    }
    #[test]
    fn complete_closure_pins_config_and_all_assets_while_allowing_sibling_publication() {
        let fixture = ArtifactFixture::new();
        let pinned = fixture
            .closure
            .pin(Instant::now() + Duration::from_secs(2))
            .unwrap();
        assert!(std::fs::write(&fixture.closure.configuration.path, b"replacement").is_err());
        assert!(std::fs::remove_file(&fixture.closure.configuration.path).is_err());
        assert!(std::fs::write(fixture.root.join("companion.asset"), b"replacement").is_err());
        assert!(std::fs::rename(&fixture.root, fixture.root.with_extension("moved")).is_err());
        let temporary = fixture.closure.acceptance_directory.join("result.partial");
        std::fs::write(&temporary, b"nonsecret result").unwrap();
        std::fs::rename(
            temporary,
            fixture.closure.acceptance_directory.join("result.json"),
        )
        .unwrap();
        drop(pinned);
    }
    #[test]
    fn complete_closure_refuses_omitted_asset_modified_runtime_config_escape_and_manifest_mismatch()
    {
        for kind in 0..5 {
            let mut fixture = ArtifactFixture::new();
            match kind {
                0 => fixture.closure.assets.clear(),
                1 => {
                    std::fs::write(&fixture.closure.runtime.path, b"modified").unwrap();
                }
                2 => fixture.closure.configuration.path = fixture.root.join("configuration.json"),
                3 => fixture.closure.entry.path = "../engine.js".into(),
                _ => fixture.closure.build_id = "2".repeat(40),
            }
            assert!(fixture
                .closure
                .pin(Instant::now() + Duration::from_secs(2))
                .is_err());
        }
    }
    #[test]
    fn scope_refuses_ambiguous_or_unbounded_authority() {
        for kind in 0..7 {
            let mut s = scope();
            match kind {
                0 => s.task_id = "secret:env:OTHER".into(),
                1 => s.engine_manifest_digest = "A".repeat(64),
                2 => s.configuration_digest.clear(),
                3 => s.deployment_directory_file_id = s.source_directory_file_id.clone(),
                4 => s.source_generation = 0,
                5 => s.deployment_generation = u64::MAX,
                _ => s.launch_key = "arbitrary".into(),
            }
            assert!(s.fetch_frame().is_err())
        }
    }
    #[test]
    fn one_shot_preserves_legitimate_slot_after_wrong_role_and_scope() {
        let owner = DesktopClient::open(&self_identity().unwrap()).unwrap();
        let own = owner.identity();
        let mut publisher = Publisher::new(
            owner,
            scope(),
            EngineCredential::new(b"SYNTHETIC-only-Canary".to_vec()).unwrap(),
            Instant::now() + std::time::Duration::from_secs(2),
        )
        .unwrap();
        let frame = scope().fetch_frame().unwrap();
        let mut foreign = own.clone();
        foreign.created_at += 1;
        assert_eq!(publisher.request(&frame, &foreign), "REFUSED");
        assert_eq!(publisher.request("FETCH1\tstale", &own), "REFUSED");
        let secret = EngineCredential::from_response(publisher.request(&frame, &own)).unwrap();
        assert_eq!(secret.engine_bytes(), b"SYNTHETIC-only-Canary");
        assert_eq!(publisher.request(&frame, &own), "REFUSED");
    }
    #[test]
    fn revoke_and_deadline_drop_credential_without_replay() {
        for expired in [false, true] {
            let owner = DesktopClient::open(&self_identity().unwrap()).unwrap();
            let own = owner.identity();
            let mut publisher = Publisher::new(
                owner,
                scope(),
                EngineCredential::new(b"synthetic".to_vec()).unwrap(),
                Instant::now() + std::time::Duration::from_secs(1),
            )
            .unwrap();
            if expired {
                publisher.deadline = Instant::now()
            } else {
                publisher.revoke()
            }
            assert_eq!(
                publisher.request(&scope().fetch_frame().unwrap(), &own),
                "REFUSED"
            )
        }
    }
    #[test]
    fn credential_framing_has_closed_limits() {
        for value in [
            "SECRET1 ",
            "SECRET1 00",
            "SECRET1 0a",
            "SECRET1 ff",
            "SECRET1 A1",
            "REFUSED",
        ] {
            assert!(EngineCredential::from_response(value.into()).is_err())
        }
    }
}
