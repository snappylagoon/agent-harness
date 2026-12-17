//! Managed process/job/stdio primitives. No launcher registration or production activation occurs here.
use super::windows_owner::{
    trusted_system_root, verify_restricted_root, Descriptor, ProcessIdentity, SecurityAttributes,
};
use std::{
    collections::BTreeMap,
    ffi::{c_void, OsStr},
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::MetadataExt,
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Path, PathBuf},
    ptr,
    sync::{mpsc::{self, Receiver, SyncSender},Arc,Mutex},
    thread,
    time::{Duration, Instant},
};
type Handle = *mut c_void;
fn startup_failure_code(text:&str)->Option<&'static str>{
    if text.contains("browser_native_owner_unavailable"){Some("browser_native_owner_unavailable")}
    else if text.contains("UnauthorizedAccessException")||text.contains("EACCES")||text.contains("EPERM"){Some("startup_access_refused")}
    else if text.contains("Cannot find module")||text.contains("ModuleNotFound"){Some("startup_module_unavailable")}
    else{["listen_pending","browser_ready","assertion_ready","assertion_pending","host_ready","host_pending"].into_iter().find(|stage|text.contains(&format!("managed_startup_stage:{stage}")))}
}
#[cfg(test)]mod startup_diagnostic_tests{
    #[test]fn diagnostic_persists_only_fixed_codes(){
        for(input,expected)in[("private-value unknown",None),("browser_native_owner_unavailable private-value",Some("browser_native_owner_unavailable")),("EPERM private-value",Some("startup_access_refused")),("Cannot find module private-value",Some("startup_module_unavailable"))]{assert_eq!(super::startup_failure_code(input),expected);}
    }
}
#[repr(C)]
#[derive(Default)]
struct FileTime {
    low: u32,
    high: u32,
}
#[repr(C)]
struct StartupInfo {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    x: u32,
    y: u32,
    x_size: u32,
    y_size: u32,
    x_chars: u32,
    y_chars: u32,
    fill: u32,
    flags: u32,
    show: u16,
    reserved_bytes: u16,
    reserved_data: *mut u8,
    stdin: Handle,
    stdout: Handle,
    stderr: Handle,
}
#[repr(C)]
struct ProcessInfo {
    process: Handle,
    thread: Handle,
    pid: u32,
    tid: u32,
}
#[repr(C)]
struct StartupInfoEx {
    startup: StartupInfo,
    attributes: Handle,
}
#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min_working: usize,
    max_working: usize,
    process_limit: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct IoCounters {
    read_ops: u64,
    write_ops: u64,
    other_ops: u64,
    read_bytes: u64,
    write_bytes: u64,
    other_bytes: u64,
}
#[repr(C)]
#[derive(Default)]
struct ExtendedLimits {
    basic: BasicLimits,
    io: IoCounters,
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}
#[repr(C)]
#[derive(Default)]
struct Accounting {
    user_time: i64,
    kernel_time: i64,
    period_user: i64,
    period_kernel: i64,
    faults: u32,
    total: u32,
    active: u32,
    terminated: u32,
}
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CloseHandle(handle: Handle) -> i32;
    fn GetCurrentProcess() -> Handle;
    fn DuplicateHandle(
        source: Handle,
        handle: Handle,
        target: Handle,
        output: *mut Handle,
        access: u32,
        inherit: i32,
        options: u32,
    ) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn IsProcessInJob(process: Handle, job: Handle, result: *mut i32) -> i32;
    fn CreatePipe(
        read: *mut Handle,
        write: *mut Handle,
        attrs: *const SecurityAttributes,
        size: u32,
    ) -> i32;
    fn SetHandleInformation(handle: Handle, mask: u32, flags: u32) -> i32;
    fn CreateProcessW(
        program: *const u16,
        command: *mut u16,
        process_attrs: *const c_void,
        thread_attrs: *const c_void,
        inherit: i32,
        flags: u32,
        environment: *const c_void,
        cwd: *const u16,
        startup: *const StartupInfo,
        result: *mut ProcessInfo,
    ) -> i32;
    fn GetProcessTimes(
        process: Handle,
        creation: *mut FileTime,
        exit: *mut FileTime,
        kernel: *mut FileTime,
        user: *mut FileTime,
    ) -> i32;
    fn ResumeThread(thread: Handle) -> u32;
    fn CreateJobObjectW(attrs: *const SecurityAttributes, name: *const u16) -> Handle;
    fn OpenJobObjectW(access: u32, inherit: i32, name: *const u16) -> Handle;
    fn SetInformationJobObject(job: Handle, class: u32, data: *const c_void, length: u32) -> i32;
    fn QueryInformationJobObject(
        job: Handle,
        class: u32,
        data: *mut c_void,
        length: u32,
        returned: *mut u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn TerminateJobObject(job: Handle, code: u32) -> i32;
    fn TerminateProcess(process: Handle, code: u32) -> i32;
    fn WaitForSingleObject(handle: Handle, timeout: u32) -> u32;
    fn InitializeProcThreadAttributeList(
        list: Handle,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        list: Handle,
        flags: u32,
        attribute: usize,
        value: Handle,
        size: usize,
        previous: Handle,
        returned: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: Handle);
}
struct OwnedHandle(Handle);
unsafe impl Send for OwnedHandle {}
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
fn monitor_exit(process: OwnedHandle, job: OwnedHandle) {
    if unsafe { WaitForSingleObject(process.0, u32::MAX) } == 0 {
        unsafe {
            TerminateJobObject(job.0, 1);
        }
    }
}
struct AttributeList {
    _storage: Vec<usize>,
    raw: Handle,
}
impl AttributeList {
    fn handles(handles: &mut [Handle]) -> io::Result<Self> {
        let mut size = 0;
        unsafe {
            InitializeProcThreadAttributeList(ptr::null_mut(), 1, 0, &mut size);
        }
        if size == 0 || size > 65536 {
            return Err(io::Error::other("managed_attribute_size"));
        }
        let mut storage = vec![0usize; size.div_ceil(std::mem::size_of::<usize>())];
        let raw = storage.as_mut_ptr().cast();
        if unsafe { InitializeProcThreadAttributeList(raw, 1, 0, &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let attributes = Self {
            _storage: storage,
            raw,
        };
        if unsafe {
            UpdateProcThreadAttribute(
                raw,
                0,
                0x20002,
                handles.as_mut_ptr().cast(),
                std::mem::size_of_val(handles),
                ptr::null_mut(),
                ptr::null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(attributes)
    }
}
impl Drop for AttributeList {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.raw);
        }
    }
}
fn wide(value: &OsStr) -> io::Result<Vec<u16>> {
    let units: Vec<u16> = value.encode_wide().collect();
    if units.contains(&0) {
        return Err(io::Error::other("managed_nul_argument"));
    }
    Ok(units.into_iter().chain(Some(0)).collect())
}
fn quoted(value: &OsStr) -> io::Result<Vec<u16>> {
    let units = wide(value)?;
    let mut out = vec![34];
    let mut slashes = 0;
    for &unit in &units[..units.len() - 1] {
        if unit == 92 {
            slashes += 1;
            continue;
        }
        out.extend(std::iter::repeat_n(
            92,
            if unit == 34 { slashes * 2 + 1 } else { slashes },
        ));
        slashes = 0;
        out.push(unit);
    }
    out.extend(std::iter::repeat_n(92, slashes * 2));
    out.push(34);
    Ok(out)
}
fn pipe() -> io::Result<(OwnedHandle, OwnedHandle)> {
    let mut read = ptr::null_mut();
    let mut write = ptr::null_mut();
    let attrs = SecurityAttributes {
        length: std::mem::size_of::<SecurityAttributes>() as u32,
        descriptor: ptr::null_mut(),
        inherit: 1,
    };
    if unsafe { CreatePipe(&mut read, &mut write, &attrs, 16384) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((OwnedHandle(read), OwnedHandle(write)))
}
fn not_inherited(handle: &OwnedHandle) -> io::Result<()> {
    if unsafe { SetHandleInformation(handle.0, 1, 0) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn file(handle: OwnedHandle) -> File {
    let raw = handle.0;
    std::mem::forget(handle);
    unsafe { File::from_raw_handle(raw) }
}
fn active(job: &OwnedHandle) -> io::Result<u32> {
    let mut value = Accounting::default();
    if unsafe {
        QueryInformationJobObject(
            job.0,
            1,
            (&mut value as *mut Accounting).cast(),
            std::mem::size_of::<Accounting>() as u32,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(value.active)
}
#[derive(PartialEq, Eq)]
pub enum JobObservation {
    Stopped,
    Running(u32),
    Unknown,
}
pub fn observe_recorded_job(name: &str) -> JobObservation {
    let Ok(name) = wide(OsStr::new(name)) else {
        return JobObservation::Unknown;
    };
    let raw = unsafe { OpenJobObjectW(4, 0, name.as_ptr()) };
    if raw.is_null() {
        return if io::Error::last_os_error().raw_os_error() == Some(2) {
            JobObservation::Stopped
        } else {
            JobObservation::Unknown
        };
    }
    match active(&OwnedHandle(raw)) {
        Ok(0) => JobObservation::Stopped,
        Ok(count) => JobObservation::Running(count),
        Err(_) => JobObservation::Unknown,
    }
}
/// The engine's standard error, kept in `<data>/logs/sidecar-stderr.log` (the data folder is the value of the engine's `--data` argument).
/// The file is capped: at `STDERR_LOG_MAX` bytes it moves to `sidecar-stderr.log.1` once (one older file is kept). A failed write is ignored.
const STDERR_LOG_MAX: u64 = 5 * 1024 * 1024;
struct StderrLog {
    path: Option<PathBuf>,
    file: Option<File>,
    size: u64,
}
impl StderrLog {
    fn for_args(args: &[String]) -> Self {
        let path = args
            .iter()
            .position(|value| value == "--data")
            .and_then(|index| args.get(index + 1))
            .map(|data| Path::new(data).join("logs").join("sidecar-stderr.log"));
        Self { path, file: None, size: 0 }
    }
    fn open(&mut self) -> Option<()> {
        let path = self.path.as_ref()?;
        std::fs::create_dir_all(path.parent()?).ok()?;
        let file = OpenOptions::new().create(true).append(true).open(path).ok()?;
        self.size = file.metadata().map(|meta| meta.len()).unwrap_or(0);
        self.file = Some(file);
        Some(())
    }
    fn write(&mut self, bytes: &[u8]) {
        if self.file.is_none() && self.open().is_none() {
            return;
        }
        if self.size > 0 && self.size + bytes.len() as u64 > STDERR_LOG_MAX {
            if let Some(path) = self.path.clone() {
                self.file = None;
                let older = PathBuf::from(format!("{}.1", path.display()));
                let _ = std::fs::remove_file(&older);
                let _ = std::fs::rename(&path, &older);
                if self.open().is_none() {
                    return;
                }
            }
        }
        if let Some(file) = self.file.as_mut() {
            if file.write_all(bytes).is_ok() {
                self.size += bytes.len() as u64;
            }
        }
    }
}
enum Input {
    Frame(Vec<u8>, SyncSender<io::Result<()>>),
}
pub struct ManagedLaunch<'a> {
    pub program: &'a Path,
    pub args: &'a [String],
    pub working_directory: &'a Path,
    pub job_name: &'a str,
    pub launch_token: &'a str,
    pub receipt_id: &'a str,
    pub endpoint_generation: u64,
    pub previous_worker: Option<&'a str>,
    pub bootstrap: bool,
    pub owner_ref: Option<&'a str>,
    pub browser_bootstrap: Option<&'a str>,
    pub engine_credential:Option<&'a super::acceptance_credential::EngineCredential>,
}
pub struct ManagedEngine {
    process: OwnedHandle,
    job: OwnedHandle,
    input: Option<SyncSender<Input>>,
    output: Option<Receiver<String>>,
    identity: ProcessIdentity,
    job_name: String,
    startup_failure: Arc<Mutex<Option<&'static str>>>,
}
pub struct ProcessGuard {
    process: File,
    job: File,
    identity: ProcessIdentity,
}
impl ProcessGuard {
    pub fn is_running(&self) -> bool {
        (unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) }) == 258
    }
    pub fn contains_process(&self, expected: &ProcessIdentity) -> io::Result<bool> {
        if !self.is_running() {
            return Ok(false);
        }
        let process = unsafe { OpenProcess(0x1000, 0, expected.pid) };
        if process.is_null() {
            return Err(io::Error::other("guard_client_unknown"));
        }
        let process = OwnedHandle(process);
        if super::windows_owner::process_identity(expected.pid, process.0)? != *expected {
            return Ok(false);
        }
        let mut member = 0;
        if unsafe { IsProcessInJob(process.0, self.job.as_raw_handle(), &mut member) } == 0 {
            return Err(io::Error::other("guard_membership_unknown"));
        }
        Ok(member != 0)
    }
    pub fn identity(&self) -> ProcessIdentity {
        self.identity.clone()
    }
}
impl ManagedEngine {
    pub fn guard(&self) -> io::Result<ProcessGuard> {
        let duplicate = |source: Handle| -> io::Result<File> {
            let mut handle = ptr::null_mut();
            if unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    source,
                    GetCurrentProcess(),
                    &mut handle,
                    0,
                    0,
                    2,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(unsafe { File::from_raw_handle(handle) })
        };
        Ok(ProcessGuard {
            process: duplicate(self.process.0)?,
            job: duplicate(self.job.0)?,
            identity: self.identity.clone(),
        })
    }
    /// Create suspended, assign the entire tree to the owned job, durably record birth, then resume.
    pub fn launch(
        spec: ManagedLaunch<'_>,
        deadline: Instant,
        record_birth: impl FnOnce(&ProcessIdentity) -> io::Result<()>,
    ) -> io::Result<Self> {
        Self::launch_internal(spec,None,deadline,record_birth)
    }
    pub(crate) fn launch_normal(
        spec:ManagedLaunch<'_>,credentials:&super::normal_provider::NormalCredentials,deadline:Instant,
        record_birth:impl FnOnce(&ProcessIdentity)->io::Result<()>,
    )->io::Result<Self>{
        if spec.engine_credential.is_some()||!spec.bootstrap{return Err(io::Error::other("normal_provider_launch_refused"))}
        Self::launch_internal(spec,Some(credentials),deadline,record_birth)
    }
    fn launch_internal(
        spec:ManagedLaunch<'_>,normal:Option<&super::normal_provider::NormalCredentials>,deadline:Instant,
        record_birth:impl FnOnce(&ProcessIdentity)->io::Result<()>,
    )->io::Result<Self>{
        verify_restricted_root(spec.working_directory)?;
        if !spec.program.is_absolute() || !spec.program.is_file() {
            return Err(io::Error::other("managed_program_refused"));
        }
        for path in spec.program.ancestors() {
            if std::fs::symlink_metadata(path)?.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("managed_program_refused"));
            }
        }
        if Instant::now() >= deadline
            || spec.endpoint_generation == 0
            || spec.launch_token.is_empty()
            || spec.launch_token.len() > 4096
            || spec.receipt_id.len() > 128
            || !spec.job_name.starts_with("Local\\self-edit-engine-")
        {
            return Err(io::Error::other("managed_launch_refused"));
        }
        let descriptor = Descriptor::new(false)?;
        let job_name = wide(OsStr::new(spec.job_name))?;
        let raw_job = unsafe { CreateJobObjectW(&descriptor.attributes(), job_name.as_ptr()) };
        if raw_job.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle(raw_job);
        if io::Error::last_os_error().raw_os_error() == Some(183) {
            return Err(io::Error::other("managed_job_already_exists"));
        }
        let mut limits = ExtendedLimits::default();
        limits.basic.flags = 0x2000;
        if unsafe {
            SetInformationJobObject(
                job.0,
                9,
                (&limits as *const ExtendedLimits).cast(),
                std::mem::size_of::<ExtendedLimits>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let (stdin_read, stdin_write) = pipe()?;
        not_inherited(&stdin_write)?;
        let (stdout_read, stdout_write) = pipe()?;
        not_inherited(&stdout_read)?;
        let (stderr_read, stderr_write) = pipe()?;
        not_inherited(&stderr_read)?;
        let mut environment = BTreeMap::new();
        environment.insert(
            "SystemRoot",
            trusted_system_root()?.to_string_lossy().into_owned(),
        );
        environment.insert("AGENT_HARNESS_LAUNCH_TOKEN", spec.launch_token.into());
        environment.insert("AGENT_HARNESS_DEPLOYMENT_RECEIPT", spec.receipt_id.into());
        if spec.bootstrap {
            environment.insert("AGENT_HARNESS_DEPLOYMENT_BOOTSTRAP", "1".into());
        }
        if let Some(reference) = spec.owner_ref {
            environment.insert("AGENT_HARNESS_NATIVE_OWNER_REF", reference.into());
        }
        if let Some(bootstrap) = spec.browser_bootstrap {
            environment.insert(
                "AGENT_HARNESS_BROWSER_CONTROLLER_BOOTSTRAP",
                bootstrap.into(),
            );
        }
        environment.insert(
            "AGENT_HARNESS_DEPLOYMENT_GENERATION",
            spec.endpoint_generation.to_string(),
        );
        if let Some(worker) = spec.previous_worker {
            environment.insert("AGENT_HARNESS_PREVIOUS_WORKER", worker.into());
        }
        struct PrivateEnvironment(Vec<u16>);
        impl std::ops::Deref for PrivateEnvironment{type Target=Vec<u16>;fn deref(&self)->&Vec<u16>{&self.0}}
        impl std::ops::DerefMut for PrivateEnvironment{fn deref_mut(&mut self)->&mut Vec<u16>{&mut self.0}}
        impl Drop for PrivateEnvironment{fn drop(&mut self){for unit in &mut self.0{unsafe{std::ptr::write_volatile(unit,0)}}std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);}}
        let mut env_block = PrivateEnvironment(vec![]);
        for (key, value) in environment {
            // This fixed value exists only on the exact model engine launch spec.
            // Insert directly into the Windows block without a copied String or env map.
            if key=="SystemRoot"{if let Some(credential)=spec.engine_credential{
                env_block.extend("DEEPSEEK_API_KEY=".encode_utf16());
                env_block.extend(credential.engine_bytes().iter().map(|byte|u16::from(*byte)));env_block.push(0);
            }if let Some(credentials)=normal{
                if let Some(value)=credentials.deepseek_bytes(){env_block.extend("DEEPSEEK_API_KEY=".encode_utf16());env_block.extend(value.iter().map(|byte|u16::from(*byte)));env_block.push(0);}
                if let Some(value)=credentials.openrouter_bytes(){env_block.extend("OPENROUTER_API_KEY=".encode_utf16());env_block.extend(value.iter().map(|byte|u16::from(*byte)));env_block.push(0);}
            }}
            env_block.extend(wide(OsStr::new(&format!("{key}={value}")))?);
        }
        env_block.push(0);
        let program = wide(spec.program.as_os_str())?;
        let cwd = wide(spec.working_directory.as_os_str())?;
        let mut command = quoted(spec.program.as_os_str())?;
        for value in std::iter::once("--no-env-file").chain(spec.args.iter().map(String::as_str)) {
            command.push(32);
            command.extend(quoted(OsStr::new(value))?);
        }
        command.push(0);
        let attributes =
            AttributeList::handles(&mut [stdin_read.0, stdout_write.0, stderr_write.0])?;
        let startup = StartupInfoEx {
            startup: StartupInfo {
                cb: std::mem::size_of::<StartupInfoEx>() as u32,
                reserved: ptr::null_mut(),
                desktop: ptr::null_mut(),
                title: ptr::null_mut(),
                x: 0,
                y: 0,
                x_size: 0,
                y_size: 0,
                x_chars: 0,
                y_chars: 0,
                fill: 0,
                flags: 0x101,
                show: 0,
                reserved_bytes: 0,
                reserved_data: ptr::null_mut(),
                stdin: stdin_read.0,
                stdout: stdout_write.0,
                stderr: stderr_write.0,
            },
            attributes: attributes.raw,
        };
        let mut info = ProcessInfo {
            process: ptr::null_mut(),
            thread: ptr::null_mut(),
            pid: 0,
            tid: 0,
        };
        let created=unsafe {
            CreateProcessW(
                program.as_ptr(),
                command.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                1,
                // Detached, explicit pipes: do not create an auxiliary console host in the owned job.
                0x8 | 0x400 | 4 | 0x80000,
                env_block.as_ptr().cast(),
                cwd.as_ptr(),
                &startup.startup,
                &mut info,
            )
        };
        // Windows retains its own environment in the exact child until process exit.
        // Clear our transient block before any subsequent error/metadata handling.
        let creation_error=if created==0{Some(io::Error::last_os_error())}else{None};
        drop(env_block);
        if created == 0
        {
            return Err(creation_error.unwrap_or_else(||io::Error::other("managed_spawn_refused")));
        }
        let process = OwnedHandle(info.process);
        let primary_thread = OwnedHandle(info.thread);
        if unsafe { AssignProcessToJobObject(job.0, process.0) } == 0 {
            unsafe {
                TerminateProcess(process.0, 1);
                WaitForSingleObject(process.0, 2000);
            }
            return Err(io::Error::other("managed_job_policy_unsupported"));
        }
        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        if unsafe { GetProcessTimes(process.0, &mut creation, &mut exit, &mut kernel, &mut user) }
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        let identity = ProcessIdentity {
            pid: info.pid,
            created_at: ((creation.high as u64) << 32) | creation.low as u64,
        };
        record_birth(&identity)?;
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "managed_spawn_deadline",
            ));
        }
        let (input, incoming) = mpsc::sync_channel::<Input>(1);
        let mut stdin = file(stdin_write);
        thread::spawn(move || {
            while let Ok(Input::Frame(bytes, result)) = incoming.recv() {
                let answer = stdin.write_all(&bytes);
                let failed = answer.is_err();
                let _ = result.try_send(answer);
                if failed {
                    break;
                }
            }
        });
        let (sender, output) = mpsc::sync_channel(8);
        let mut stdout = file(stdout_read);
        thread::spawn(move || {
            let mut chunk = [0; 1024];
            let mut pending = Vec::new();
            // a line over the cap is dropped up to its newline; the reader keeps draining so the engine never blocks on a full pipe
            let mut skipping = false;
            while let Ok(count) = stdout.read(&mut chunk) {
                if count == 0 {
                    break;
                }
                for &byte in &chunk[..count] {
                    if byte == b'\n' {
                        if std::mem::take(&mut skipping) {
                            pending.clear();
                            continue;
                        }
                        if let Ok(line) = String::from_utf8(std::mem::take(&mut pending)) {
                            if line.contains("\"event\":\"listening\"")
                                || line.contains("\"event\":\"deployment_control\"")
                                || line.starts_with("READY ")
                                || line.starts_with("BOOTSTRAPPED ")
                            {
                                let _ = sender.try_send(line);
                            }
                        }
                    } else if !skipping {
                        pending.push(byte);
                        if pending.len() > 16384 {
                            pending.clear();
                            skipping = true;
                        }
                    }
                }
            }
        });
        let startup_failure=Arc::new(Mutex::new(None));let startup_capture=startup_failure.clone();
        let mut stderr = file(stderr_read);
        let mut stderr_log = StderrLog::for_args(spec.args);
        thread::spawn(move || {
            let mut discard = [0u8; 4096];
            let mut pending=String::new();
            while let Ok(count) = stderr.read(&mut discard) {
                if count == 0 {
                    break;
                }
                stderr_log.write(&discard[..count]);
                pending.push_str(&String::from_utf8_lossy(&discard[..count]));
                if let Some(code)=startup_failure_code(&pending){if let Ok(mut slot)=startup_capture.lock(){*slot=Some(code);}}
                if pending.len()>8192{pending.clear();}
            }
        });
        drop(stdin_read);
        drop(stdout_write);
        drop(stderr_write);
        if unsafe { ResumeThread(primary_thread.0) } == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        // A dead main process cannot leave descendants executing under a still-open owner job.
        // Duplicates belong to this monitor; only the declared stdio handles were inherited by children.
        let duplicate = |source: &OwnedHandle| -> io::Result<OwnedHandle> {
            let mut handle = ptr::null_mut();
            if unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    source.0,
                    GetCurrentProcess(),
                    &mut handle,
                    0,
                    0,
                    2,
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(OwnedHandle(handle))
        };
        let monitor_process = duplicate(&process)?;
        let monitor_job = duplicate(&job)?;
        thread::spawn(move || monitor_exit(monitor_process, monitor_job));
        Ok(Self {
            process,
            job,
            input: Some(input),
            output: Some(output),
            identity,
            job_name: spec.job_name.into(),
            startup_failure,
        })
    }
    pub fn active_processes(&self) -> io::Result<u32> {
        active(&self.job)
    }
    pub fn startup_failure(&self)->Option<&'static str>{self.startup_failure.lock().ok().and_then(|code|*code)}
    pub fn contains_process(&self, expected: &ProcessIdentity) -> io::Result<bool> {
        if self.main_exited() {
            return Ok(false);
        }
        let process = unsafe { OpenProcess(0x1000, 0, expected.pid) };
        if process.is_null() {
            return Err(io::Error::other("controller_client_unknown"));
        }
        let process = OwnedHandle(process);
        if super::windows_owner::process_identity(expected.pid, process.0)? != *expected {
            return Ok(false);
        }
        let mut member = 0;
        if unsafe { IsProcessInJob(process.0, self.job.0, &mut member) } == 0 {
            return Err(io::Error::other("controller_membership_unknown"));
        }
        Ok(member != 0)
    }
    pub fn main_exited(&self) -> bool {
        (unsafe { WaitForSingleObject(self.process.0, 0) }) == 0
    }
    pub fn main_running(&self) -> bool {
        (unsafe { WaitForSingleObject(self.process.0, 0) }) == 258
    }
    pub fn identity(&self) -> ProcessIdentity {
        self.identity.clone()
    }
    pub fn job_name(&self) -> &str {
        &self.job_name
    }
    pub fn read_metadata(&self, deadline: Instant) -> io::Result<String> {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "managed_read_deadline"))?;
        self.output
            .as_ref()
            .ok_or_else(|| io::Error::other("managed_metadata_transferred"))?
            .recv_timeout(remaining)
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "managed_read_deadline"))
    }
    pub fn take_metadata(&mut self) -> io::Result<Receiver<String>> {
        self.output
            .take()
            .ok_or_else(|| io::Error::other("managed_metadata_transferred"))
    }
    pub fn write_control(&self, frame: &str, deadline: Instant) -> io::Result<()> {
        if frame.len() > 16384 || frame.contains('\n') || frame.contains('\r') {
            return Err(io::Error::other("managed_control_frame"));
        }
        let (answer, result) = mpsc::sync_channel(1);
        let bytes = format!("{frame}\n").into_bytes();
        self.input
            .as_ref()
            .ok_or_else(|| io::Error::other("managed_input_closed"))?
            .try_send(Input::Frame(bytes, answer))
            .map_err(|_| io::Error::other("managed_input_busy"))?;
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "managed_write_deadline"))?;
        result
            .recv_timeout(remaining)
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "managed_write_deadline"))?
    }
    pub fn stop(&mut self, expected: &ProcessIdentity, deadline: Instant) -> io::Result<()> {
        if *expected != self.identity {
            return Err(io::Error::other("managed_process_identity_mismatch"));
        }
        self.input.take();
        let grace = std::cmp::min(deadline, Instant::now() + Duration::from_secs(1));
        while Instant::now() < grace {
            if active(&self.job)? == 0 {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(10));
        }
        if unsafe { TerminateJobObject(self.job.0, 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        while Instant::now() < deadline {
            if active(&self.job)? == 0 && unsafe { WaitForSingleObject(self.process.0, 0) } == 0 {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(10));
        }
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "managed_tree_exit_unconfirmed",
        ))
    }
}
#[cfg(test)]mod stderr_log_tests{
    use super::{StderrLog, STDERR_LOG_MAX};
    #[test]fn stderr_goes_to_the_data_logs_folder_and_rotates_once(){
        let root=std::env::temp_dir().join(format!("stderr-log-{}",std::process::id()));
        let _=std::fs::remove_dir_all(&root);
        let args=vec!["--data".to_string(),root.to_string_lossy().into_owned()];
        let mut log=StderrLog::for_args(&args);
        log.write(b"first\n");
        let live=root.join("logs").join("sidecar-stderr.log");
        assert_eq!(std::fs::read_to_string(&live).unwrap(),"first\n");
        log.write(&vec![b'x';STDERR_LOG_MAX as usize]);
        log.write(b"after\n");
        assert_eq!(std::fs::read_to_string(&live).unwrap(),"after\n");
        assert!(root.join("logs").join("sidecar-stderr.log.1").exists());
        assert!(StderrLog::for_args(&[]).path.is_none());
        let _=std::fs::remove_dir_all(&root);
    }
}
