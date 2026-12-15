//! Pure rules of the owner transport, shared by the Windows named pipe (`supervisor.rs`
//! `windows_owner`) and the Unix domain socket (`owner_unix.rs`). Compiled on every platform so the
//! rules run in tests on Windows. No I/O here.
//!
//! Frame grammar (identical on both transports): one request frame (text, at most
//! `MAX_REQUEST_FRAME` bytes, no CR or LF), one reply frame (at most `MAX_REPLY_FRAME` bytes), then
//! the client answers `ACK`. A stream socket has no message boundary, so on a Unix socket each frame
//! is followed by one `\n` terminator that is not part of the frame.
//!
//! | check                                  | refusal                    |
//! |----------------------------------------|----------------------------|
//! | frame empty, too long, CR or LF in it  | `invalid_private_request`  |
//! | socket path not absolute, has `..`/NUL | `invalid_private_request`  |
//! | socket path > 100 bytes, wrong suffix  | `invalid_private_request`  |
//! | peer pid differs from the recorded pid | `private_owner_mismatch`   |
//! | peer start time differs from recorded  | `private_owner_mismatch`   |
//!
//! The socket path rule mirrors the TS `unix_socket` owner (`BrowserCustody.ts`): absolute, no `..`,
//! at most 100 bytes, ending in `-browser.sock`, and the derived wait endpoint
//! (`...-browser-wait.sock`) fits the 104 byte `sun_path` of macOS.

/// Largest request frame in bytes (`private_owner_request` on Windows).
pub(crate) const MAX_REQUEST_FRAME: usize = 30_000;
/// Largest reply frame in bytes (the Windows read buffer).
pub(crate) const MAX_REPLY_FRAME: usize = 32_768;
/// The acknowledgement the client writes after it has read the reply.
pub(crate) const ACK: &[u8] = b"ACK";
pub(crate) const SOCKET_SUFFIX: &str = "-browser.sock";
pub(crate) const SOCKET_WAIT_SUFFIX: &str = "-browser-wait.sock";
pub(crate) const SOCKET_PATH_MAX_BYTES: usize = 100;
pub(crate) const SOCKET_DERIVED_MAX_BYTES: usize = 104;
/// Mode of the private directory that holds the socket.
pub(crate) const PRIVATE_DIR_MODE: u32 = 0o700;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FrameError {
    InvalidRequest,
    OwnerMismatch,
}

impl FrameError {
    /// The error text, spelled as on the Windows transport.
    pub(crate) fn text(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_private_request",
            Self::OwnerMismatch => "private_owner_mismatch",
        }
    }
}

pub(crate) fn validate_frame(frame: &str) -> Result<(), FrameError> {
    if frame.is_empty() || frame.len() > MAX_REQUEST_FRAME || frame.contains('\n') || frame.contains('\r') {
        return Err(FrameError::InvalidRequest);
    }
    Ok(())
}

pub(crate) fn validate_socket_path(path: &str) -> Result<(), FrameError> {
    let ok = path.starts_with('/')
        && !path.contains('\0')
        && !path.split('/').any(|part| part == "..")
        && path.ends_with(SOCKET_SUFFIX)
        && path.len() <= SOCKET_PATH_MAX_BYTES
        && path.len() - SOCKET_SUFFIX.len() + SOCKET_WAIT_SUFFIX.len() <= SOCKET_DERIVED_MAX_BYTES;
    if ok {
        Ok(())
    } else {
        Err(FrameError::InvalidRequest)
    }
}

/// Who an owner process is: its pid and the start time recorded when the owner was born. The start
/// time guards against pid reuse. The unit is the platform's own (Linux: `starttime` clock ticks of
/// `/proc/<pid>/stat`; macOS: microseconds since the epoch of `proc_bsdinfo`); the owner records its
/// own value with the same function the client verifies with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PeerIdentity {
    pub pid: u32,
    pub created_at: String,
}

pub(crate) fn verify_peer(actual: &PeerIdentity, recorded: &PeerIdentity) -> Result<(), FrameError> {
    if actual == recorded {
        Ok(())
    } else {
        Err(FrameError::OwnerMismatch)
    }
}

/// Field 22 (`starttime`) of a Linux `/proc/<pid>/stat` line. The command name (field 2) may hold
/// spaces and parentheses, so fields are counted after the last `)`.
pub(crate) fn parse_linux_start_ticks(stat: &str) -> Option<String> {
    let rest = &stat[stat.rfind(')')? + 1..];
    let ticks = rest.split_whitespace().nth(19)?;
    (!ticks.is_empty() && ticks.len() <= 24 && ticks.bytes().all(|b| b.is_ascii_digit())).then(|| ticks.to_string())
}

/// macOS start time as one decimal number: `seconds * 1_000_000 + microseconds`.
pub(crate) fn macos_created_at(seconds: u64, micros: u64) -> String {
    seconds.saturating_mul(1_000_000).saturating_add(micros).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn long(n: usize) -> String {
        format!("/{}{SOCKET_SUFFIX}", "a".repeat(n))
    }

    #[test]
    fn frame_rules_table() {
        let big = "x".repeat(MAX_REQUEST_FRAME + 1);
        let max = "x".repeat(MAX_REQUEST_FRAME);
        let cases: [(&str, bool); 6] = [
            ("ASSERT 00 1 cap", true),
            ("", false),
            ("a\nb", false),
            ("a\rb", false),
            (big.as_str(), false),
            (max.as_str(), true),
        ];
        for (frame, ok) in cases {
            assert_eq!(validate_frame(frame).is_ok(), ok, "{}", frame.len());
        }
    }

    #[test]
    fn socket_path_rules_table() {
        // the derived wait endpoint is 5 bytes longer, so 99 bytes is the longest usable path
        let max_ok = long(SOCKET_DERIVED_MAX_BYTES - SOCKET_WAIT_SUFFIX.len() - 1);
        let too_long = long(SOCKET_DERIVED_MAX_BYTES - SOCKET_WAIT_SUFFIX.len());
        let cases: [(&str, bool); 8] = [
            ("/run/user/1000/ah/x-browser.sock", true),
            ("relative/x-browser.sock", false),
            ("/tmp/../x-browser.sock", false),
            ("/tmp/x.sock", false),
            ("/tmp/x-browser.sock\0", false),
            ("/tmp/a\0b-browser.sock", false),
            (max_ok.as_str(), true),
            (too_long.as_str(), false),
        ];
        assert_eq!((max_ok.len(), too_long.len()), (99, SOCKET_PATH_MAX_BYTES));
        for (path, ok) in cases {
            assert_eq!(validate_socket_path(path).is_ok(), ok, "{path}");
        }
    }

    #[test]
    fn peer_must_match_pid_and_start_time() {
        let recorded = PeerIdentity { pid: 42, created_at: "1000".into() };
        let cases = [(42, "1000", true), (43, "1000", false), (42, "1001", false)];
        for (pid, created_at, ok) in cases {
            let actual = PeerIdentity { pid, created_at: created_at.into() };
            assert_eq!(verify_peer(&actual, &recorded).is_ok(), ok);
        }
        assert_eq!(FrameError::OwnerMismatch.text(), "private_owner_mismatch");
    }

    #[test]
    fn linux_start_ticks_survive_a_hostile_command_name() {
        let tail = "S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 99887 20";
        assert_eq!(parse_linux_start_ticks(&format!("42 (bash) {tail}")).as_deref(), Some("99887"));
        assert_eq!(parse_linux_start_ticks(&format!("42 (a) b (c) {tail}")).as_deref(), Some("99887"));
        assert_eq!(parse_linux_start_ticks("42 (x) S 1 2"), None);
        assert_eq!(parse_linux_start_ticks("no parenthesis"), None);
    }

    #[test]
    fn macos_created_at_joins_seconds_and_micros() {
        assert_eq!(macos_created_at(3, 7), "3000007");
    }
}
