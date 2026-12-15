//! Unix domain socket owner transport: the macOS and Linux equivalent of `supervisor.rs`
//! `windows_owner::private_owner_request` and its server. Same frame grammar and size caps
//! (`owner_frame.rs`); std only (`std::os::unix`), the two peer-credential calls are declared here.
//! NOT RUN on the machine that wrote it (Windows): a pending manual proof, see docs/BROWSER.md.
//!
//! Client (`private_owner_request`), in order, each step bounded by the deadline:
//! 1. validate path and frame; 2. the socket directory is private (mode 0700, ours);
//! 3. connect (retry while the socket is missing or refusing, until the deadline);
//! 4. the peer pid (`SO_PEERCRED` on Linux, `LOCAL_PEERPID` on macOS) and its start time equal the
//!    recorded owner, else `private_owner_mismatch` before anything is written;
//! 5. write the frame and `\n`; 6. read one reply line (cap `MAX_REPLY_FRAME`); 7. write `ACK`.
//!
//! Server (`OwnerServer`): binds inside a private directory (never replaces an existing path),
//! mode 0600 on the socket, and serves only peers with the same effective uid.
use super::owner_frame::{
    validate_frame, validate_socket_path, verify_peer, PeerIdentity, ACK, MAX_REPLY_FRAME, MAX_REQUEST_FRAME,
    PRIVATE_DIR_MODE,
};
use std::fs::{DirBuilder, Permissions};
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

extern "C" {
    fn getsockopt(fd: i32, level: i32, name: i32, value: *mut std::ffi::c_void, len: *mut u32) -> i32;
    fn geteuid() -> u32;
}

fn err(text: &'static str) -> io::Error {
    io::Error::other(text)
}

/// A private directory: created with mode 0700 when missing; refused unless it is a directory of
/// ours with no group or other access (a symlink or a shared directory never qualifies).
pub(crate) fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    match DirBuilder::new().mode(PRIVATE_DIR_MODE).create(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(err("private_owner_unavailable")),
    }
    // symlink_metadata: a link in place of the directory is refused, not followed
    let meta = std::fs::symlink_metadata(dir).map_err(|_| err("private_owner_unavailable"))?;
    // SAFETY: geteuid has no arguments and cannot fail.
    let me = unsafe { geteuid() };
    if !meta.is_dir() || meta.uid() != me || meta.mode() & 0o077 != 0 {
        return Err(err("private_owner_unavailable"));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn peer_pid(stream: &UnixStream) -> io::Result<(u32, u32)> {
    #[repr(C)]
    struct Ucred {
        pid: i32,
        uid: u32,
        gid: u32,
    }
    const SOL_SOCKET: i32 = 1;
    const SO_PEERCRED: i32 = 17;
    let mut cred = Ucred { pid: 0, uid: 0, gid: 0 };
    let mut len = std::mem::size_of::<Ucred>() as u32;
    // SAFETY: `cred` and `len` are valid for the call and sized for SO_PEERCRED; the fd is open.
    let rc = unsafe { getsockopt(stream.as_raw_fd(), SOL_SOCKET, SO_PEERCRED, &mut cred as *mut _ as *mut _, &mut len) };
    if rc != 0 || cred.pid <= 0 {
        return Err(err("private_owner_mismatch"));
    }
    Ok((cred.pid as u32, cred.uid))
}

#[cfg(target_os = "macos")]
fn peer_pid(stream: &UnixStream) -> io::Result<(u32, u32)> {
    extern "C" {
        fn getpeereid(fd: i32, uid: *mut u32, gid: *mut u32) -> i32;
    }
    const SOL_LOCAL: i32 = 0;
    const LOCAL_PEERPID: i32 = 2;
    let mut pid: i32 = 0;
    let mut len = std::mem::size_of::<i32>() as u32;
    // SAFETY: `pid` and `len` are valid for the call and sized for LOCAL_PEERPID; the fd is open.
    let rc = unsafe { getsockopt(stream.as_raw_fd(), SOL_LOCAL, LOCAL_PEERPID, &mut pid as *mut _ as *mut _, &mut len) };
    let (mut uid, mut gid) = (0u32, 0u32);
    // SAFETY: both out pointers are valid; the fd is open.
    let rc2 = unsafe { getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
    if rc != 0 || rc2 != 0 || pid <= 0 {
        return Err(err("private_owner_mismatch"));
    }
    Ok((pid as u32, uid))
}

/// Start time of a process, in the unit `PeerIdentity::created_at` documents.
#[cfg(target_os = "linux")]
pub(crate) fn process_start_time(pid: u32) -> io::Result<String> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).map_err(|_| err("private_owner_unavailable"))?;
    super::owner_frame::parse_linux_start_ticks(&stat).ok_or_else(|| err("private_owner_unavailable"))
}

#[cfg(target_os = "macos")]
pub(crate) fn process_start_time(pid: u32) -> io::Result<String> {
    /// The prefix of `proc_bsdinfo` (sys/proc_info.h) up to the start time; 136 bytes.
    #[repr(C)]
    struct ProcBsdInfo {
        flags: u32,
        status: u32,
        xstatus: u32,
        pid: u32,
        ppid: u32,
        uid: u32,
        gid: u32,
        ruid: u32,
        rgid: u32,
        svuid: u32,
        svgid: u32,
        rfu_1: u32,
        comm: [u8; 16],
        name: [u8; 32],
        nfiles: u32,
        pgid: u32,
        pjobc: u32,
        e_tdev: u32,
        e_tpgid: u32,
        nice: i32,
        start_tvsec: u64,
        start_tvusec: u64,
    }
    extern "C" {
        fn proc_pidinfo(pid: i32, flavor: i32, arg: u64, buffer: *mut std::ffi::c_void, size: i32) -> i32;
    }
    const PROC_PIDTBSDINFO: i32 = 3;
    // SAFETY: an all-zero ProcBsdInfo is a valid value (plain integers and byte arrays).
    let mut info: ProcBsdInfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<ProcBsdInfo>() as i32;
    // SAFETY: `info` is valid for `size` bytes and the kernel writes at most `size` bytes.
    let got = unsafe { proc_pidinfo(pid as i32, PROC_PIDTBSDINFO, 0, &mut info as *mut _ as *mut _, size) };
    if got != size {
        return Err(err("private_owner_unavailable"));
    }
    Ok(super::owner_frame::macos_created_at(info.start_tvsec, info.start_tvusec))
}

/// Identity of the current process, for an owner that records itself.
pub(crate) fn own_identity() -> io::Result<PeerIdentity> {
    let pid = std::process::id();
    Ok(PeerIdentity { pid, created_at: process_start_time(pid)? })
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        Err(io::Error::new(io::ErrorKind::TimedOut, "private_owner_deadline"))
    } else {
        Ok(left)
    }
}

/// Read bytes up to and excluding the first `\n`; more than `cap` bytes before it is an error.
fn read_line(stream: &mut UnixStream, cap: usize, deadline: Instant, what: &'static str) -> io::Result<String> {
    let mut out = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        match stream.read(&mut byte) {
            Ok(0) => return Err(err(what)),
            Ok(_) if byte[0] == b'\n' => break,
            Ok(_) => {
                out.push(byte[0]);
                if out.len() > cap {
                    return Err(err(what));
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "private_owner_deadline"))
            }
            Err(_) => return Err(err(what)),
        }
    }
    String::from_utf8(out).map_err(|_| err("private_owner_frame"))
}

/// Send one request frame to the owner and return its reply. Mirror of the Windows function of the same name.
pub(crate) fn private_owner_request(
    socket_path: &str,
    owner: &PeerIdentity,
    frame: &str,
    deadline: Instant,
) -> io::Result<String> {
    validate_socket_path(socket_path).map_err(|e| err(e.text()))?;
    validate_frame(frame).map_err(|e| err(e.text()))?;
    let path = Path::new(socket_path);
    ensure_private_dir(path.parent().ok_or_else(|| err("invalid_private_request"))?)?;
    let mut stream = loop {
        match UnixStream::connect(path) {
            Ok(stream) => break stream,
            Err(error)
                if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused)
                    && Instant::now() < deadline =>
            {
                thread::sleep(Duration::from_millis(5))
            }
            Err(_) => return Err(err("private_owner_unavailable")),
        }
    };
    let (pid, uid) = peer_pid(&stream)?;
    // SAFETY: geteuid has no arguments and cannot fail.
    let me = unsafe { geteuid() };
    let actual = PeerIdentity { pid, created_at: process_start_time(pid)? };
    if uid != me || verify_peer(&actual, owner).is_err() {
        return Err(err("private_owner_mismatch"));
    }
    stream.set_write_timeout(Some(remaining(deadline)?))?;
    stream
        .write_all(frame.as_bytes())
        .and_then(|_| stream.write_all(b"\n"))
        .map_err(|_| err("private_owner_write"))?;
    let reply = read_line(&mut stream, MAX_REPLY_FRAME, deadline, "private_owner_read")?;
    stream.write_all(ACK).map_err(|_| err("private_owner_ack"))?;
    Ok(reply)
}

/// The owner side: a listener inside a private directory.
pub(crate) struct OwnerServer {
    listener: UnixListener,
    path: PathBuf,
}

impl OwnerServer {
    /// Bind `socket_path`. The path must not exist (a stale socket is the caller's to remove after it
    /// proved nobody listens); the parent must be a private directory.
    pub(crate) fn bind(socket_path: &str) -> io::Result<Self> {
        validate_socket_path(socket_path).map_err(|e| err(e.text()))?;
        let path = PathBuf::from(socket_path);
        ensure_private_dir(path.parent().ok_or_else(|| err("invalid_private_request"))?)?;
        let listener = UnixListener::bind(&path).map_err(|_| err("private_owner_unavailable"))?;
        std::fs::set_permissions(&path, Permissions::from_mode(0o600)).map_err(|_| err("private_owner_unavailable"))?;
        listener.set_nonblocking(true)?;
        Ok(Self { listener, path })
    }

    /// Serve at most one request: accept, check the peer is the same user, read the frame, answer
    /// with `handler(frame)`, then wait for `ACK`. `Ok(false)` when nobody connected before the deadline.
    pub(crate) fn serve_one(&self, deadline: Instant, handler: impl FnOnce(&str) -> String) -> io::Result<bool> {
        let mut stream = loop {
            match self.listener.accept() {
                Ok((stream, _)) => break stream,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Ok(false);
                    }
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return Err(err("private_owner_unavailable")),
            }
        };
        stream.set_nonblocking(false)?;
        let (_, uid) = peer_pid(&stream)?;
        // SAFETY: geteuid has no arguments and cannot fail.
        if uid != unsafe { geteuid() } {
            return Err(err("private_owner_mismatch"));
        }
        let frame = read_line(&mut stream, MAX_REQUEST_FRAME, deadline, "private_owner_frame")?;
        validate_frame(&frame).map_err(|e| err(e.text()))?;
        let reply = handler(&frame);
        if reply.len() > MAX_REPLY_FRAME || reply.contains('\n') {
            return Err(err("private_owner_frame"));
        }
        stream.set_write_timeout(Some(remaining(deadline)?))?;
        stream.write_all(reply.as_bytes()).and_then(|_| stream.write_all(b"\n")).map_err(|_| err("private_owner_write"))?;
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        let mut ack = [0u8; 3];
        stream.read_exact(&mut ack).map_err(|_| err("private_owner_ack"))?;
        if ack != *ACK {
            return Err(err("private_owner_ack"));
        }
        Ok(true)
    }
}

impl Drop for OwnerServer {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("ah-s6-{name}-{}", std::process::id()));
        ensure_private_dir(&base).unwrap();
        base
    }

    #[test]
    fn request_reply_ack_round_trip_and_peer_verification() {
        let base = dir("rt");
        let socket = base.join("x-browser.sock");
        let socket = socket.to_str().unwrap().to_string();
        let server = OwnerServer::bind(&socket).unwrap();
        let me = own_identity().unwrap();
        let wrong = PeerIdentity { pid: me.pid, created_at: "0".into() };
        let deadline = Instant::now() + Duration::from_secs(5);
        let path = socket.clone();
        let client = thread::spawn(move || {
            let refused = private_owner_request(&path, &wrong, "ASSERT", deadline).unwrap_err().to_string();
            let ok = private_owner_request(&path, &me, "ASSERT", deadline).unwrap();
            (refused, ok)
        });
        // the first client is refused before it writes, so the server sees no frame from it
        assert!(server.serve_one(deadline, |_| "NEVER".into()).is_err());
        assert!(server.serve_one(deadline, |frame| format!("ACTIVE {frame}")).unwrap());
        let (refused, ok) = client.join().unwrap();
        assert_eq!((refused.as_str(), ok.as_str()), ("private_owner_mismatch", "ACTIVE ASSERT"));
        drop(server);
        std::fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn a_group_readable_directory_is_refused() {
        let base = dir("perm");
        std::fs::set_permissions(&base, Permissions::from_mode(0o750)).unwrap();
        assert!(ensure_private_dir(&base).is_err());
        std::fs::remove_dir_all(base).unwrap();
    }
}
