//! Windows primitives for the external supervisor. Not registered in lib.rs: managed activation is gated.
//! Compile the disposable harness with `rustc --edition 2021 --cfg supervisor_fixture supervisor.rs`.
//! No endpoint credentials, user data or app process are read by this harness.
// This file and its submodules are compiled into several programs (the app, the owner, the publisher, the disposable harnesses), each using a part of them,
// and `supervisor_fixture` is a flag of the harness build: so a program sees the rest as unused code and the flag as unknown. Neither is a defect.
#![allow(dead_code, unexpected_cfgs)]
#[cfg(windows)]
#[path = "acceptance_credential.rs"]
pub mod acceptance_credential;
#[cfg(windows)]
#[path = "normal_provider.rs"]
pub mod normal_provider;
#[cfg(windows)]
#[path = "managed_engine.rs"]
pub mod managed_engine;
#[cfg(windows)]
#[path = "reviewed_artifact.rs"]
pub mod reviewed_artifact;
#[cfg(windows)]
pub mod windows_owner {
    use std::os::windows::{fs::MetadataExt, process::CommandExt};
    use std::{
        ffi::c_void,
        fs::{File, OpenOptions},
        io::{self, Read, Write},
        os::windows::{
            fs::OpenOptionsExt,
            io::{AsRawHandle, FromRawHandle},
        },
        path::Path,
        process::{Child, ChildStdin, Command, Stdio},
        ptr, thread,
        time::{Duration, Instant},
    };
    type Handle = *mut c_void;
    const INVALID: Handle = -1isize as Handle;
    #[repr(C)]
    pub(crate) struct SecurityAttributes {
        pub(crate) length: u32,
        pub(crate) descriptor: Handle,
        pub(crate) inherit: i32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct FileTime {
        low: u32,
        high: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> Handle;
        fn GetStdHandle(kind: u32) -> Handle;
        fn GetFileType(file:Handle)->u32;
        fn DuplicateHandle(
            source_process: Handle,
            source: Handle,
            target_process: Handle,
            target: *mut Handle,
            access: u32,
            inherit: i32,
            options: u32,
        ) -> i32;
        fn PeekNamedPipe(
            pipe: Handle,
            buffer: Handle,
            size: u32,
            read: *mut u32,
            available: *mut u32,
            remaining: *mut u32,
        ) -> i32;
        fn GetWindowsDirectoryW(buffer: *mut u16, size: u32) -> u32;
        fn CloseHandle(handle: Handle) -> i32;
        fn LocalFree(handle: Handle) -> Handle;
        fn CreateDirectoryW(path: *const u16, attrs: *const SecurityAttributes) -> i32;
        fn CreateNamedPipeW(
            name: *const u16,
            mode: u32,
            pipe_mode: u32,
            instances: u32,
            output: u32,
            input: u32,
            timeout: u32,
            attrs: *const SecurityAttributes,
        ) -> Handle;
        fn ConnectNamedPipe(pipe: Handle, overlapped: Handle) -> i32;
        fn DisconnectNamedPipe(pipe: Handle) -> i32;
        fn GetProcessTimes(
            process: Handle,
            creation: *mut FileTime,
            exit: *mut FileTime,
            kernel: *mut FileTime,
            user: *mut FileTime,
        ) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
        fn GetNamedPipeServerProcessId(pipe: Handle, pid: *mut u32) -> i32;
        fn GetNamedPipeClientProcessId(pipe: Handle, pid: *mut u32) -> i32;
        fn QueryFullProcessImageNameW(
            process: Handle,
            flags: u32,
            buffer: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn GetFinalPathNameByHandleW(file: Handle, path: *mut u16, size: u32, flags: u32) -> u32;
        fn GetFileInformationByHandleEx(file: Handle, class: u32, data: Handle, size: u32) -> i32;
        fn SetNamedPipeHandleState(
            pipe: Handle,
            mode: *const u32,
            count: *const u32,
            timeout: *const u32,
        ) -> i32;
        #[cfg(supervisor_fixture)]
        fn TerminateProcess(process: Handle, code: u32) -> i32;
        fn WaitForSingleObject(handle: Handle, timeout: u32) -> u32;
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
        fn GetTokenInformation(
            token: Handle,
            class: u32,
            data: Handle,
            size: u32,
            needed: *mut u32,
        ) -> i32;
        fn ConvertSidToStringSidW(sid: Handle, text: *mut *mut u16) -> i32;
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            text: *const u16,
            revision: u32,
            descriptor: *mut Handle,
            size: *mut u32,
        ) -> i32;
        fn GetSecurityInfo(
            handle: Handle,
            object_type: u32,
            information: u32,
            owner: *mut Handle,
            group: *mut Handle,
            dacl: *mut Handle,
            sacl: *mut Handle,
            descriptor: *mut Handle,
        ) -> u32;
        fn ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor: Handle,
            revision: u32,
            information: u32,
            text: *mut *mut u16,
            length: *mut u32,
        ) -> i32;
    }
    #[link(name = "iphlpapi")]
    unsafe extern "system" {
        fn GetExtendedTcpTable(
            table: Handle,
            size: *mut u32,
            order: i32,
            family: u32,
            class: u32,
            reserved: u32,
        ) -> u32;
    }
    /// Validate the accepted loopback connection before sending a private capability to its peer.
    pub fn assert_loopback_peer(
        expected: &ProcessIdentity,
        server_port: u16,
        client_port: u16,
    ) -> io::Result<()> {
        let process = unsafe { OpenProcess(0x1000 | 0x00100000, 0, expected.pid) };
        if process.is_null() {
            return Err(io::Error::other("native_peer_unavailable"));
        }
        let process = unsafe { File::from_raw_handle(process) };
        if process_identity(expected.pid, process.as_raw_handle())? != *expected
            || (unsafe { WaitForSingleObject(process.as_raw_handle(), 0) }) != 258
        {
            return Err(io::Error::other("native_peer_unavailable"));
        }
        let mut size = 0;
        let first = unsafe { GetExtendedTcpTable(ptr::null_mut(), &mut size, 0, 2, 4, 0) };
        if first != 122 || size < 4 || size > 1024 * 1024 {
            return Err(io::Error::other("native_peer_unavailable"));
        }
        let mut table = vec![0u32; (size as usize + 3) / 4];
        if unsafe { GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, 2, 4, 0) } != 0 {
            return Err(io::Error::other("native_peer_unavailable"));
        }
        let count = table[0] as usize;
        if count > (table.len() - 1) / 6 {
            return Err(io::Error::other("native_peer_unavailable"));
        }
        if !table[1..1 + count * 6].chunks_exact(6).any(|row| {
            row[0] == 5
                && row[1] == u32::from_ne_bytes([127, 0, 0, 1])
                && row[3] == u32::from_ne_bytes([127, 0, 0, 1])
                && u16::from_be(row[2] as u16) == server_port
                && u16::from_be(row[4] as u16) == client_port
                && row[5] == expected.pid
        }) {
            return Err(io::Error::other("native_peer_unavailable"));
        }
        Ok(())
    }
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(Some(0)).collect()
    }
    fn last() -> io::Error {
        io::Error::last_os_error()
    }
    pub fn current_sid() -> io::Result<String> {
        unsafe {
            let mut token = ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), 8, &mut token) == 0 {
                return Err(last());
            }
            let mut size = 0;
            GetTokenInformation(token, 1, ptr::null_mut(), 0, &mut size);
            let mut data = vec![0usize; (size as usize + 7) / 8];
            let ok = GetTokenInformation(token, 1, data.as_mut_ptr().cast(), size, &mut size);
            CloseHandle(token);
            if ok == 0 {
                return Err(last());
            }
            let sid = *(data.as_ptr() as *const Handle);
            let mut text = ptr::null_mut();
            if ConvertSidToStringSidW(sid, &mut text) == 0 {
                return Err(last());
            }
            let mut len = 0;
            while *text.add(len) != 0 {
                len += 1;
            }
            let value = String::from_utf16_lossy(std::slice::from_raw_parts(text, len));
            LocalFree(text.cast());
            Ok(value)
        }
    }
    pub(crate) struct Descriptor(Handle);
    impl Descriptor {
        pub(crate) fn new(directory: bool) -> io::Result<Self> {
            let flags = if directory { "OICI" } else { "" };
            let sddl = wide(&format!(
                "D:P(A;{flags};GA;;;SY)(A;{flags};GA;;;{})",
                current_sid()?
            ));
            let mut descriptor = ptr::null_mut();
            if unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    sddl.as_ptr(),
                    1,
                    &mut descriptor,
                    ptr::null_mut(),
                )
            } == 0
            {
                return Err(last());
            }
            Ok(Self(descriptor))
        }
        pub(crate) fn attributes(&self) -> SecurityAttributes {
            SecurityAttributes {
                length: std::mem::size_of::<SecurityAttributes>() as u32,
                descriptor: self.0,
                inherit: 0,
            }
        }
    }
    impl Drop for Descriptor {
        fn drop(&mut self) {
            unsafe {
                LocalFree(self.0);
            }
        }
    }

    fn security_descriptor(file: &File) -> io::Result<String> {
        unsafe {
            let mut descriptor = ptr::null_mut();
            let error = GetSecurityInfo(
                file.as_raw_handle(),
                1,
                5,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut descriptor,
            );
            if error != 0 {
                return Err(io::Error::from_raw_os_error(error as i32));
            }
            let mut text = ptr::null_mut();
            let mut length = 0;
            let ok = ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor,
                1,
                5,
                &mut text,
                &mut length,
            );
            LocalFree(descriptor);
            if ok == 0 {
                return Err(last());
            }
            let units = std::slice::from_raw_parts(text, length as usize);
            let count = units
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(units.len());
            let value = String::from_utf16_lossy(&units[..count]);
            LocalFree(text.cast());
            Ok(value)
        }
    }
    fn verify_acl(file: &File, protected: bool) -> io::Result<()> {
        let sddl = security_descriptor(file)?;
        let dacl = sddl
            .split("D:")
            .nth(1)
            .ok_or_else(|| io::Error::other("missing_dacl"))?;
        if protected && !dacl.starts_with('P') {
            return Err(io::Error::other("unprotected_dacl"));
        }
        let sid = current_sid()?;
        let mut allowed = vec![];
        for ace in dacl.split('(').skip(1) {
            let parts: Vec<&str> = ace.trim_end_matches(')').split(';').collect();
            if parts.len() != 6
                || parts[0] != "A"
                || (parts[2] != "FA" && parts[2] != "GA")
                || !parts[3].is_empty()
                || !parts[4].is_empty()
                || (parts[5] != "SY" && parts[5] != sid)
            {
                return Err(io::Error::other("unrestricted_dacl"));
            }
            allowed.push(parts[5]);
        }
        if allowed.len() != 2 || !allowed.contains(&"SY") || !allowed.contains(&sid.as_str()) {
            return Err(io::Error::other("unexpected_dacl"));
        }
        Ok(())
    }
    pub fn verify_private_file(file: &File) -> io::Result<()> {
        verify_acl(file, false)
    }
    /// Path and file identity come from the retained kernel handle, never from supplied registration text.
    pub fn held_file_identity(file: &File) -> io::Result<(std::path::PathBuf, String)> {
        use std::os::windows::ffi::OsStringExt;
        let mut path = vec![0u16; 32768];
        let count = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                path.as_mut_ptr(),
                path.len() as u32,
                0,
            )
        };
        if count == 0 || count as usize >= path.len() {
            return Err(io::Error::other("held_path_unavailable"));
        }
        #[repr(C)]
        struct FileId {
            volume: u64,
            id: [u8; 16],
        }
        let mut value = FileId {
            volume: 0,
            id: [0; 16],
        };
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                18,
                (&mut value as *mut FileId).cast(),
                std::mem::size_of::<FileId>() as u32,
            )
        } == 0
        {
            return Err(io::Error::other("held_identity_unavailable"));
        }
        let identity = format!(
            "{:016x}{}",
            value.volume,
            value
                .id
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
        Ok((
            std::path::PathBuf::from(std::ffi::OsString::from_wide(&path[..count as usize])),
            identity,
        ))
    }
    pub fn verify_restricted_root(path: &Path) -> io::Result<()> {
        if !path.is_absolute() {
            return Err(io::Error::other("relative_root"));
        }
        for ancestor in path.ancestors() {
            if std::fs::symlink_metadata(ancestor)?.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("reparse_root"));
            }
        }
        let root = OpenOptions::new()
            .access_mode(0x20000)
            .custom_flags(0x02000000 | 0x00200000)
            .open(path)?;
        verify_acl(&root, true)
    }

    /// Only creates a fresh directory; an existing/reparse directory is never silently adopted.
    pub fn create_restricted_root(path: &Path) -> io::Result<()> {
        let descriptor = Descriptor::new(true)?;
        if unsafe {
            CreateDirectoryW(
                wide(&path.to_string_lossy()).as_ptr(),
                &descriptor.attributes(),
            )
        } == 0
        {
            return Err(last());
        }
        Ok(())
    }

    /// Share mode zero is a kernel-held deployment fence, released on OS process exit.
    /// Persistent lease metadata is not evidence that an earlier engine exited.
    pub struct DeploymentLease {
        _file: File,
    }
    impl DeploymentLease {
        pub fn acquire(root: &Path) -> io::Result<Self> {
            verify_restricted_root(root)?;
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .custom_flags(0x00200000)
                .open(root.join("owner.lock"))?;
            if file.metadata()?.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("reparse_lock"));
            }
            verify_acl(&file, false)?;
            Ok(Self { _file: file })
        }
    }
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct ProcessIdentity {
        pub pid: u32,
        pub created_at: u64,
    }
    /// Retained desktop identity and executable file object; controller code cannot synthesize a desktop ACK.
    pub struct DesktopClient {
        process: File,
        identity: ProcessIdentity,
        _image: File,
        image_id: String,
    }
    impl DesktopClient {
        pub(crate) fn wait_either_exited(&self,other:&Self,deadline:std::time::Instant)->io::Result<bool>{
            #[link(name="kernel32")]unsafe extern "system"{fn WaitForMultipleObjects(count:u32,handles:*const Handle,all:i32,timeout:u32)->u32;}
            let handles=[self.process.as_raw_handle(),other.process.as_raw_handle()];
            let timeout=deadline.saturating_duration_since(std::time::Instant::now()).as_millis().min(u32::MAX as u128)as u32;
            match unsafe{WaitForMultipleObjects(2,handles.as_ptr(),0,timeout)}{0|1=>Ok(true),258=>Ok(false),_=>Err(io::Error::other("client_wait_unconfirmed"))}
        }
        pub fn wait_exited(&self,deadline:std::time::Instant)->io::Result<()> {
            let timeout=deadline.checked_duration_since(std::time::Instant::now()).ok_or_else(||io::Error::other("client_wait_deadline"))?.as_millis().min(u32::MAX as u128) as u32;
            match unsafe{WaitForSingleObject(self.process.as_raw_handle(),timeout)}{0=>Ok(()),_=>Err(io::Error::other("client_exit_unconfirmed"))}
        }
        pub fn is_running(&self) -> bool {
            (unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) }) == 258
        }
        pub fn open(expected: &ProcessIdentity) -> io::Result<Self> {
            let handle = unsafe { OpenProcess(0x1000 | 0x00100000, 0, expected.pid) };
            if handle.is_null() {
                return Err(io::Error::other("desktop_client_unavailable"));
            }
            let process = unsafe { File::from_raw_handle(handle) };
            if process_identity(expected.pid, handle)? != *expected {
                return Err(io::Error::other("desktop_client_birth_mismatch"));
            }
            let mut path = vec![0u16; 32768];
            let mut size = path.len() as u32;
            if unsafe { QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut size) } == 0
                || size == 0
                || size as usize >= path.len()
            {
                return Err(io::Error::other("desktop_client_image_unavailable"));
            }
            use std::os::windows::ffi::OsStringExt;
            let path =
                std::path::PathBuf::from(std::ffi::OsString::from_wide(&path[..size as usize]));
            let image = OpenOptions::new()
                .read(true)
                .share_mode(1)
                .custom_flags(0x00200000)
                .open(path)?;
            if image.metadata()?.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("desktop_client_image_unavailable"));
            }
            let image_id = held_file_identity(&image)?.1;
            Ok(Self {
                process,
                identity: expected.clone(),
                _image: image,
                image_id,
            })
        }
        pub fn accepts(&self, caller: &ProcessIdentity) -> bool {
            *caller == self.identity
                && (unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) }) == 258
        }
        pub fn identity(&self) -> ProcessIdentity {
            self.identity.clone()
        }
        pub fn same_image(&self, other: &Self) -> bool {
            self.image_id == other.image_id
        }
        pub(crate) fn same_image_file(&self,expected:&File)->io::Result<bool>{Ok(self.image_id==held_file_identity(expected)?.1)}
        pub fn rebind(&mut self, caller: &ProcessIdentity) -> io::Result<()> {
            if self.accepts(caller) {
                return Ok(());
            }
            if unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } != 0 {
                return Err(io::Error::other("desktop_client_still_running"));
            }
            let replacement = Self::open(caller)?;
            if replacement.image_id != self.image_id {
                return Err(io::Error::other("desktop_client_image_mismatch"));
            }
            *self = replacement;
            Ok(())
        }
    }
    pub fn process_identity(pid: u32, handle: Handle) -> io::Result<ProcessIdentity> {
        let mut creation = FileTime::default();
        let mut exit = FileTime::default();
        let mut kernel = FileTime::default();
        let mut user = FileTime::default();
        if unsafe { GetProcessTimes(handle, &mut creation, &mut exit, &mut kernel, &mut user) } == 0
        {
            return Err(last());
        }
        Ok(ProcessIdentity {
            pid,
            created_at: ((creation.high as u64) << 32) | creation.low as u64,
        })
    }
    pub fn self_identity() -> io::Result<ProcessIdentity> {
        process_identity(std::process::id(), unsafe { GetCurrentProcess() })
    }
    /// Only the anonymous input pipe created by the retained outer process is accepted.
    pub(crate) fn bootstrap_stdin_peer()->io::Result<Option<DesktopClient>>{
        let input=unsafe{GetStdHandle((-10i32)as u32)};
        if input.is_null()||input==INVALID{return Ok(None)}
        match unsafe{GetFileType(input)}{2=>return Ok(None),3=>{},_=>return Err(io::Error::other("bootstrap_input_refused"))}
        let mut pid=0;if unsafe{GetNamedPipeServerProcessId(input,&mut pid)}==0{return Err(io::Error::other("bootstrap_input_refused"))}
        let handle=unsafe{OpenProcess(0x1000|0x100000,0,pid)};if handle.is_null(){return Err(last())}
        let process=unsafe{File::from_raw_handle(handle)};let identity=process_identity(pid,process.as_raw_handle())?;
        Ok(Some(DesktopClient::open(&identity)?))
    }
    pub fn acceptance_stdin(outer: &DesktopClient) -> io::Result<File> {
        let current = unsafe { GetCurrentProcess() };
        let source = unsafe { GetStdHandle((-10i32) as u32) };
        let mut duplicate = ptr::null_mut();
        if source.is_null()
            || source == INVALID
            || unsafe { DuplicateHandle(current, source, current, &mut duplicate, 0, 0, 2) } == 0
        {
            return Err(io::Error::other("acceptance_input_refused"));
        }
        let input = unsafe { File::from_raw_handle(duplicate) };
        verify_acl(&input, true)?;
        let mut pid = 0;
        if unsafe { GetNamedPipeServerProcessId(input.as_raw_handle(), &mut pid) } == 0
            || pid != outer.identity.pid
            || !outer.is_running()
        {
            return Err(io::Error::other("acceptance_input_refused"));
        }
        Ok(input)
    }
    pub fn acceptance_read_byte(input: &mut File, deadline: Instant) -> io::Result<u8> {
        loop {
            if Instant::now() >= deadline {
                return Err(io::Error::other("acceptance_input_deadline"));
            }
            let mut available = 0;
            if unsafe {
                PeekNamedPipe(
                    input.as_raw_handle(),
                    ptr::null_mut(),
                    0,
                    ptr::null_mut(),
                    &mut available,
                    ptr::null_mut(),
                )
            } == 0
            {
                return Err(io::Error::other("acceptance_input_closed"));
            }
            if available > 0 {
                let mut byte = [0u8; 1];
                input.read_exact(&mut byte)?;
                return Ok(byte[0]);
            }
            thread::sleep(Duration::from_millis(5));
        }
    }
    pub fn acceptance_input_finished(input: &File, deadline: Instant) -> io::Result<()> {
        loop {
            if Instant::now() >= deadline {
                return Err(io::Error::other("acceptance_input_deadline"));
            }
            let mut available = 0;
            if unsafe {
                PeekNamedPipe(
                    input.as_raw_handle(),
                    ptr::null_mut(),
                    0,
                    ptr::null_mut(),
                    &mut available,
                    ptr::null_mut(),
                )
            } == 0
            {
                return if last().raw_os_error() == Some(109) {
                    Ok(())
                } else {
                    Err(io::Error::other("acceptance_input_closed"))
                };
            }
            if available != 0 {
                return Err(io::Error::other("acceptance_input_trailing"));
            }
            thread::sleep(Duration::from_millis(5));
        }
    }
    /// Cancellation observation of an exact retained client birth; never authorizes a writer or cleanup.
    pub fn wait_process_exit(
        expected: &ProcessIdentity,
        deadline: std::time::Instant,
    ) -> io::Result<bool> {
        let raw = unsafe { OpenProcess(0x1000 | 0x00100000, 0, expected.pid) };
        if raw.is_null() {
            return Err(last());
        }
        let process = unsafe { File::from_raw_handle(raw) };
        if process_identity(expected.pid, process.as_raw_handle())? != *expected {
            return Err(io::Error::other("client_birth_changed"));
        }
        let timeout = deadline
            .checked_duration_since(std::time::Instant::now())
            .ok_or_else(|| io::Error::other("client_wait_deadline"))?
            .as_millis()
            .min(u32::MAX as u128) as u32;
        match unsafe { WaitForSingleObject(process.as_raw_handle(), timeout) } {
            0 => Ok(true),
            258 => Ok(false),
            _ => Err(last()),
        }
    }
    /// Winsock's provider paths require SystemRoot. Resolve the OS-owned path, never inherit caller env.
    pub(crate) fn trusted_system_root() -> io::Result<std::ffi::OsString> {
        use std::os::windows::ffi::OsStringExt;
        let mut buffer = vec![0u16; 32768];
        let length = unsafe { GetWindowsDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) };
        if length == 0 {
            return Err(last());
        }
        if length as usize >= buffer.len() || buffer[..length as usize].contains(&0) {
            return Err(io::Error::other("windows_directory_invalid_length"));
        }
        let value = std::ffi::OsString::from_wide(&buffer[..length as usize]);
        if !Path::new(&value).is_absolute() {
            return Err(io::Error::other("windows_directory_not_absolute"));
        }
        Ok(value)
    }
    /// OS launcher primitive: no inherited stdio or parent job policy is assumed to prove survival.
    /// The disposable launcher test proves this host's process policy; S7 still owns app registration.
    #[cfg(supervisor_fixture)]
    fn spawn_detached(
        program: &Path,
        args: &[&str],
        output: Stdio,
        error: Stdio,
    ) -> io::Result<ProcessIdentity> {
        let child = Command::new(program)
            .args(args)
            .env_clear()
            // Fixture-only parent input: OwnedEngine must discard unrelated inherited values.
            .env(
                "SELF_EDIT_UNRELATED_CANARY",
                "synthetic-unrelated-environment-canary",
            )
            .stdin(Stdio::null())
            .stdout(output)
            .stderr(error)
            .creation_flags(0x00000008 | 0x00000200 | 0x08000000)
            .spawn()?;
        process_identity(child.id(), child.as_raw_handle())
    }
    /// Production activation remains unavailable until stable install, app job policy and S6/S7 pass.
    pub fn launch_managed_supervisor(
        _stable_program: &Path,
        _private_root: &Path,
        _pipe_name: &str,
    ) -> io::Result<ProcessIdentity> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "managed_supervisor_native_integration_unproven",
        ))
    }
    /// Fixture cleanup compares birth identity on an opened handle. Production recovery additionally
    /// needs durable job ownership and the deployment lease; this is not a production PID-kill API.
    #[cfg(supervisor_fixture)]
    fn stop_identity(expected: &ProcessIdentity) -> io::Result<()> {
        unsafe {
            let handle = OpenProcess(0x00100000 | 0x1000 | 1, 0, expected.pid);
            if handle.is_null() {
                return Err(last());
            }
            let result = (|| {
                if process_identity(expected.pid, handle)? != *expected {
                    return Err(io::Error::other("process_identity_mismatch"));
                }
                if TerminateProcess(handle, 1) == 0 {
                    return Err(last());
                }
                if WaitForSingleObject(handle, 2000) != 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "STALE: stop_identity",
                    ));
                }
                Ok(())
            })();
            CloseHandle(handle);
            result
        }
    }

    /// The handle, stdin and creation identity remain owned together. Never kill a process looked up by PID.
    pub struct OwnedEngine {
        child: Child,
        stdin: Option<ChildStdin>,
        pub identity: ProcessIdentity,
    }
    impl OwnedEngine {
        /// `stderr_log`: a file the child's standard error is appended to (moved to `<file>.1` first when it is over 5 MB); none discards it.
        pub fn spawn(program: &Path, args: &[&str], stderr_log: Option<&Path>) -> io::Result<Self> {
            let system_root = trusted_system_root()?;
            let stderr = match stderr_log {
                Some(path) => {
                    if std::fs::metadata(path).map(|meta| meta.len() > 5 * 1024 * 1024).unwrap_or(false) {
                        let older = std::path::PathBuf::from(format!("{}.1", path.display()));
                        let _ = std::fs::remove_file(&older);
                        let _ = std::fs::rename(path, &older);
                    }
                    OpenOptions::new().create(true).append(true).open(path).map(Stdio::from).unwrap_or_else(|_| Stdio::null())
                }
                None => Stdio::null(),
            };
            let mut child = Command::new(program)
                .args(args)
                .env_clear()
                .env("SystemRoot", system_root)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(stderr)
                .creation_flags(0x08000000)
                .spawn()?;
            let identity = match process_identity(child.id(), child.as_raw_handle()) {
                Ok(identity) => identity,
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(error);
                }
            };
            let stdin = child.stdin.take();
            Ok(Self {
                child,
                stdin,
                identity,
            })
        }
        pub fn stop(&mut self, expected: &ProcessIdentity, deadline: Instant) -> io::Result<()> {
            if expected != &self.identity
                || process_identity(self.child.id(), self.child.as_raw_handle())? != *expected
            {
                return Err(io::Error::other("process_identity_mismatch"));
            }
            self.stdin.take();
            while Instant::now() < deadline {
                if self.child.try_wait()?.is_some() {
                    return Ok(());
                }
                thread::sleep(Duration::from_millis(10));
            }
            self.child.kill()?;
            // Kill uses the original process handle. Wait is bounded by the kernel signal, not a PID probe.
            let end = Instant::now() + Duration::from_secs(2);
            while Instant::now() < end {
                if self.child.try_wait()?.is_some() {
                    return Ok(());
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "STALE: owned_engine_exit",
            ))
        }
    }

    pub struct RestrictedPipe {
        file: File,
    }
    struct PrivateFrame([u8; 32768]);
    impl std::ops::Deref for PrivateFrame {
        type Target = [u8];
        fn deref(&self) -> &[u8] {
            &self.0
        }
    }
    impl std::ops::DerefMut for PrivateFrame {
        fn deref_mut(&mut self) -> &mut [u8] {
            &mut self.0
        }
    }
    impl Drop for PrivateFrame {
        fn drop(&mut self) {
            for byte in &mut self.0 {
                unsafe { std::ptr::write_volatile(byte, 0) }
            }
            std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
        }
    }
    /// Validate the OS server birth and its actual DACL before any private request is written.
    pub fn private_owner_request(
        name: &str,
        owner: &ProcessIdentity,
        frame: &str,
        deadline: Instant,
    ) -> io::Result<String> {
        if name.is_empty()
            || name.len() > 100
            || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || frame.len() > 30000
            || frame.contains('\n')
            || frame.contains('\r')
        {
            return Err(io::Error::other("invalid_private_request"));
        }
        let path = format!("\\\\.\\pipe\\{name}");
        let mut file = loop {
            match OpenOptions::new()
                .read(true)
                .write(true)
                .custom_flags(0x00100000 | 0x00010000)
                .open(&path)
            {
                Ok(file) => break file,
                Err(error)
                    if matches!(error.raw_os_error(), Some(2 | 231))
                        && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(5))
                }
                Err(_) => return Err(io::Error::other("private_owner_unavailable")),
            }
        };
        verify_acl(&file, true)?;
        let mut pid = 0;
        if unsafe { GetNamedPipeServerProcessId(file.as_raw_handle(), &mut pid) } == 0
            || pid != owner.pid
        {
            return Err(io::Error::other("private_owner_mismatch"));
        }
        let process = unsafe { OpenProcess(0x1000, 0, pid) };
        if process.is_null() {
            return Err(io::Error::other("private_owner_unavailable"));
        }
        let actual = process_identity(pid, process);
        unsafe {
            CloseHandle(process);
        }
        if actual? != *owner {
            return Err(io::Error::other("private_owner_mismatch"));
        }
        let mode = 2 | 1; // message reads, nonblocking; every operation below has a deadline.
        if unsafe { SetNamedPipeHandleState(file.as_raw_handle(), &mode, ptr::null(), ptr::null()) }
            == 0
        {
            return Err(io::Error::other("private_owner_mode"));
        }
        if Instant::now() >= deadline {
            return Err(io::Error::other("private_owner_deadline"));
        }
        file.write_all(frame.as_bytes())
            .map_err(|_| io::Error::other("private_owner_write"))?;
        let mut bytes = PrivateFrame([0u8; 32768]);
        loop {
            if Instant::now() >= deadline {
                return Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "private_owner_deadline",
                ));
            }
            match file.read(&mut bytes) {
                Ok(count) if count > 0 => {
                    let mut reply = std::str::from_utf8(&bytes[..count])
                        .map_err(|_| io::Error::other("private_owner_frame"))?
                        .to_owned();
                    if file.write_all(b"ACK").is_err() {
                        unsafe {
                            for byte in reply.as_bytes_mut() {
                                std::ptr::write_volatile(byte, 0)
                            }
                        }
                        return Err(io::Error::other("private_owner_ack"));
                    }
                    return Ok(reply);
                }
                Ok(_) => thread::sleep(Duration::from_millis(5)),
                Err(error) if error.raw_os_error() == Some(232) => {
                    thread::sleep(Duration::from_millis(5))
                }
                Err(_) => return Err(io::Error::other("private_owner_read")),
            }
        }
    }
    impl RestrictedPipe {
        pub fn security_descriptor(&self) -> io::Result<String> {
            security_descriptor(&self.file)
        }
        pub fn create(name: &str) -> io::Result<Self> {
            if name.is_empty()
                || name.len() > 100
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                return Err(io::Error::other("invalid_pipe_name"));
            }
            let descriptor = Descriptor::new(false)?;
            let path = wide(&format!("\\\\.\\pipe\\{name}"));
            // FIRST_PIPE_INSTANCE rejects squatting; REJECT_REMOTE_CLIENTS prevents network clients.
            let handle = unsafe {
                CreateNamedPipeW(
                    path.as_ptr(),
                    3 | 0x00080000,
                    4 | 2 | 1 | 8,
                    1,
                    32768,
                    32768,
                    0,
                    &descriptor.attributes(),
                )
            };
            if handle == INVALID {
                return Err(last());
            }
            Ok(Self {
                file: unsafe { File::from_raw_handle(handle) },
            })
        }
        pub fn exchange(
            &mut self,
            deadline: Instant,
            reply: impl FnOnce(&str) -> String,
        ) -> io::Result<()> {
            self.exchange_from(deadline, |input, _| reply(input))
        }
        pub fn exchange_from(
            &mut self,
            deadline: Instant,
            reply: impl FnOnce(&str, ProcessIdentity) -> String,
        ) -> io::Result<()> {
            loop {
                let connected =
                    unsafe { ConnectNamedPipe(self.file.as_raw_handle(), ptr::null_mut()) };
                let error = last().raw_os_error().unwrap_or(0);
                // In PIPE_NOWAIT mode a successful call only changes disconnected -> listening.
                // It does not prove that a client has connected.
                if connected != 0 {
                    continue;
                }
                if error == 535 {
                    break;
                }
                if error == 232 {
                    // A client can reject identity and close before ConnectNamedPipe observes it.
                    // ERROR_NO_DATA requires disconnecting the stale instance before accepting anew.
                    unsafe {
                        DisconnectNamedPipe(self.file.as_raw_handle());
                    }
                }
                if error != 536 && error != 232 {
                    return Err(last());
                }
                if Instant::now() >= deadline {
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "STALE: pipe_connect",
                    ));
                }
                thread::sleep(Duration::from_millis(5));
            }
            let mut bytes = PrivateFrame([0u8; 32768]);
            // A client that rejects our identity/ACL must not monopolize the only pipe instance.
            let input_deadline = std::cmp::min(deadline, Instant::now() + Duration::from_secs(1));
            let result = loop {
                match self.file.read(&mut bytes) {
                    Ok(0) => {
                        if Instant::now() >= input_deadline {
                            break Err(io::Error::new(io::ErrorKind::TimedOut, "STALE: pipe_read"));
                        }
                        thread::sleep(Duration::from_millis(5));
                    }
                    Ok(count) => {
                        let input =
                            std::str::from_utf8(&bytes[..count]).map_err(io::Error::other)?;
                        let mut pid = 0;
                        if unsafe {
                            GetNamedPipeClientProcessId(self.file.as_raw_handle(), &mut pid)
                        } == 0
                        {
                            break Err(io::Error::other("pipe_client_unknown"));
                        }
                        let process = unsafe { OpenProcess(0x1000, 0, pid) };
                        if process.is_null() {
                            break Err(io::Error::other("pipe_client_unknown"));
                        }
                        let caller = process_identity(pid, process);
                        unsafe {
                            CloseHandle(process);
                        }
                        let mut response = reply(input.trim_end_matches(['\r', '\n']), caller?);
                        let result = self.file.write_all(response.as_bytes());
                        // Private responses may contain a one-shot engine credential. Never retain
                        // its response allocation after the bounded transport write.
                        unsafe {
                            for byte in response.as_bytes_mut() {
                                std::ptr::write_volatile(byte, 0)
                            }
                        }
                        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
                        break result;
                    }
                    Err(error) if error.raw_os_error() == Some(232) => {
                        if Instant::now() >= input_deadline {
                            break Err(io::Error::new(io::ErrorKind::TimedOut, "STALE: pipe_read"));
                        }
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(error) => break Err(error),
                }
            };
            // The bounded client reads before closing. A nonblocking pipe must not discard an unread reply.
            // A client that never sent a frame has no reply to acknowledge; waiting would only delay the next client.
            let ack_deadline = Instant::now()
                + if matches!(&result, Err(error) if error.kind() == io::ErrorKind::TimedOut) {
                    Duration::ZERO
                } else {
                    Duration::from_secs(1)
                };
            while Instant::now() < ack_deadline {
                match self.file.read(&mut bytes) {
                    Ok(count) if count > 0 => break,
                    Err(error)
                        if error.raw_os_error() == Some(109)
                            || error.raw_os_error() == Some(233) =>
                    {
                        break
                    }
                    _ => thread::sleep(Duration::from_millis(5)),
                }
            }
            unsafe {
                DisconnectNamedPipe(self.file.as_raw_handle());
            }
            result
        }
    }

    #[cfg(supervisor_fixture)]
    pub fn fixture() -> io::Result<()> {
        let args: Vec<String> = std::env::args().collect();
        if args.get(1).map(String::as_str) == Some("--stop-fixture") {
            let pid = args
                .get(2)
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| io::Error::other("missing_pid"))?;
            let created_at = args
                .get(3)
                .and_then(|v| v.parse().ok())
                .ok_or_else(|| io::Error::other("missing_creation_identity"))?;
            return stop_identity(&ProcessIdentity { pid, created_at });
        }
        if args.get(1).map(String::as_str) == Some("--fixture-engine") {
            let mut byte = [0];
            while std::io::stdin().read(&mut byte)? > 0 {}
            return Ok(());
        }
        let root = std::path::PathBuf::from(
            args.get(2)
                .ok_or_else(|| io::Error::other("missing_root"))?,
        );
        if args.get(1).map(String::as_str) == Some("--create-root") {
            return create_restricted_root(&root);
        }
        if args.get(1).map(String::as_str) == Some("--verify-root") {
            return verify_restricted_root(&root);
        }
        if args.get(1).map(String::as_str) == Some("--verify-file") {
            let file = OpenOptions::new()
                .access_mode(0x20000)
                .custom_flags(0x00200000)
                .open(&root)?;
            if file.metadata()?.file_attributes() & 0x400 != 0 {
                return Err(io::Error::other("reparse_file"));
            }
            return verify_acl(&file, false);
        }
        if args.get(1).map(String::as_str) == Some("--fixture-launcher") {
            verify_restricted_root(&root)?;
            let pipe = args
                .get(3)
                .ok_or_else(|| io::Error::other("missing_pipe"))?;
            let output = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(root.join("ready"))?;
            let error = output.try_clone()?;
            let root_text = root.to_string_lossy();
            let mut launch_args = vec!["--fixture-server", &root_text, pipe];
            if let Some(program) = args.get(4) {
                launch_args.push(program);
            }
            spawn_detached(
                &std::env::current_exe()?,
                &launch_args,
                output.into(),
                error.into(),
            )?;
            return Ok(());
        }
        let _lease = DeploymentLease::acquire(&root)?;
        let mut pipe = RestrictedPipe::create(
            args.get(3)
                .ok_or_else(|| io::Error::other("missing_pipe"))?,
        )?;
        let pipe_acl = pipe.security_descriptor()?;
        let me = self_identity()?;
        println!("READY {} {}", me.pid, me.created_at);
        std::io::stdout().flush()?;
        let mut child: Option<OwnedEngine> = None;
        let mut accepted: Option<String> = None;
        let mut shutdown = false;
        // Never start another writer after an interrupted launch, even if a PID no longer resolves.
        let uncertain = root.join("spawn.intent").exists();
        let end = Instant::now() + Duration::from_secs(30);
        while !shutdown && Instant::now() < end {
            pipe.exchange(Instant::now() + Duration::from_secs(5), |command| {
                if command == "PIPE_ACL" {
                    return format!("{pipe_acl}\n");
                }
                if command == "STATUS" {
                    return child
                        .as_ref()
                        .map(|c| format!("RUNNING {} {}\n", c.identity.pid, c.identity.created_at))
                        .unwrap_or_else(|| {
                            if uncertain {
                                "RECOVERY_REQUIRED\n".into()
                            } else {
                                "IDLE\n".into()
                            }
                        });
                }
                if let Some(request) = command.strip_prefix("ACCEPT ") {
                    if uncertain {
                        return "RECOVERY_REQUIRED\n".into();
                    }
                    if !request
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                        || request.is_empty()
                    {
                        return "REFUSED\n".into();
                    }
                    if let Some(existing) = &accepted {
                        return if existing == request {
                            "ACCEPTED\n"
                        } else {
                            "BUSY\n"
                        }
                        .into();
                    }
                    let result = (|| -> io::Result<()> {
                        let mut intent = OpenOptions::new()
                            .create_new(true)
                            .write(true)
                            .open(root.join("spawn.intent"))?;
                        intent.write_all(request.as_bytes())?;
                        intent.sync_all()?;
                        child = Some(if let Some(program) = args.get(4) {
                            OwnedEngine::spawn(Path::new(program), &[&root.to_string_lossy()], Some(&root.join("engine-stderr.log")))?
                        } else {
                            OwnedEngine::spawn(&std::env::current_exe()?, &["--fixture-engine"], None)?
                        });
                        let identity = &child.as_ref().unwrap().identity;
                        let mut receipt = OpenOptions::new()
                            .create_new(true)
                            .write(true)
                            .open(root.join("spawn.result"))?;
                        writeln!(receipt, "{} {}", identity.pid, identity.created_at)?;
                        receipt.sync_all()?;
                        accepted = Some(request.into());
                        Ok(())
                    })();
                    return if result.is_ok() {
                        "ACCEPTED\n"
                    } else {
                        "RECOVERY_REQUIRED\n"
                    }
                    .into();
                }
                if command == "CANCEL" || command == "SHUTDOWN" || command == "PID_REUSE" {
                    if let Some(engine) = child.as_mut() {
                        let mut expected = engine.identity.clone();
                        if command == "PID_REUSE" {
                            expected.created_at += 1;
                        }
                        if engine
                            .stop(&expected, Instant::now() + Duration::from_secs(1))
                            .is_err()
                        {
                            return "REFUSED\n".into();
                        }
                        child = None;
                    }
                    if command == "SHUTDOWN" {
                        shutdown = true;
                    }
                    return "STOPPED\n".into();
                }
                "REFUSED\n".into()
            })?;
        }
        if let Some(mut engine) = child {
            let identity = engine.identity.clone();
            engine.stop(&identity, Instant::now() + Duration::from_secs(1))?;
        }
        Ok(())
    }
}

#[cfg(all(windows, supervisor_fixture))]
fn main() -> std::io::Result<()> {
    windows_owner::fixture()
}
