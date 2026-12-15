//! Per-view nonce authority for the in-page engine. Pure and platform independent.
//!
//! The page world is hostile: it can call `window.ipc.postMessage` with anything. A reply is
//! accepted only when it carries this view's secret nonce, which exists in the page only inside
//! the initialization script (the bundle reads it once and deletes it, see `Bridge.ts`) and is
//! never sent to the page by the host. Every rejected message is counted and never reaches the
//! engine.
//!
//! | check (in this order)      | reject            |
//! |----------------------------|-------------------|
//! | message bytes > cap        | Oversize          |
//! | sender view id != ours     | WrongView         |
//! | sender origin not allowed  | WrongOrigin       |
//! | not a JSON object envelope | Malformed         |
//! | nonce missing / not text   | MissingNonce      |
//! | nonce differs (const time) | WrongNonce        |
//! | request id already answered| Replay            |
//! | request id never issued    | UnknownRequest    |
use serde_json::Value;
use std::collections::HashSet;
use std::fmt;

/// Largest accepted reply (bytes). A snapshot is capped far below this by the script.
pub(crate) const MAX_IPC_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum IpcReject {
    Oversize,
    WrongView,
    WrongOrigin,
    Malformed,
    MissingNonce,
    WrongNonce,
    Replay,
    UnknownRequest,
}

/// A reply that passed every check. `outcome` is the bridge result or its fault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct InnerMessage {
    pub request_id: String,
    pub frame_id: String,
    pub outcome: Result<Value, DriverFault>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DriverFault {
    pub code: String,
    pub message: String,
}

pub(crate) struct NonceGuard {
    nonce: String,
    view_id: String,
    allowed_origins: Vec<String>,
    pending: HashSet<String>,
    answered: HashSet<String>,
    rejected: u64,
    max_bytes: usize,
}

impl fmt::Debug for NonceGuard {
    /// The nonce is a secret: it never appears in a log or a panic message.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NonceGuard").field("view_id", &self.view_id).field("rejected", &self.rejected).finish()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// 32 bytes from the OS-seeded `RandomState` keys (no new crate): each hasher draws fresh random
/// keys, so no two calls share output and the values are not derivable from the clock.
pub(crate) fn random_bytes() -> [u8; 32] {
    use std::hash::{BuildHasher, Hasher};
    let mut out = [0u8; 32];
    for (index, chunk) in out.chunks_mut(8).enumerate() {
        let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
        hasher.write_usize(index);
        chunk.copy_from_slice(&hasher.finish().to_le_bytes());
    }
    out
}

fn same_text(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0));
    }
    diff == 0
}

impl NonceGuard {
    pub fn new(random: [u8; 32], view_id: impl Into<String>) -> Self {
        Self {
            nonce: hex(&random),
            view_id: view_id.into(),
            allowed_origins: Vec::new(),
            pending: HashSet::new(),
            answered: HashSet::new(),
            rejected: 0,
            max_bytes: MAX_IPC_BYTES,
        }
    }
    #[cfg(test)]
    pub fn with_cap(mut self, max_bytes: usize) -> Self {
        self.max_bytes = max_bytes;
        self
    }
    /// Replace the origins replies may come from (the origin of the current document).
    pub fn allow_origins(&mut self, origins: Vec<String>) {
        self.allowed_origins = origins;
    }
    /// The nonce for the initialization script string. Never put it in a reply to the page.
    pub fn nonce(&self) -> &str {
        &self.nonce
    }
    /// `bundle` preceded by the one-shot nonce bootstrap (`window.__driverInit = { nonce }`).
    /// Inject it in every frame; the bundle deletes the property after reading it.
    pub fn init_script(&self, bundle: &str) -> String {
        format!("window.__driverInit={{nonce:{}}};\n{bundle}", Value::String(self.nonce.clone()))
    }
    pub fn rejected(&self) -> u64 {
        self.rejected
    }
    /// A command with this id is about to be sent; only a reply to an issued id is accepted, once.
    pub fn issue(&mut self, request_id: &str) {
        self.pending.insert(request_id.to_string());
    }
    /// Forget everything in flight: late replies to these ids are `UnknownRequest`.
    pub fn cancel_all(&mut self) {
        self.pending.clear();
    }
    pub fn clear(&mut self) {
        self.pending.clear();
        self.answered.clear();
    }

    pub fn verify(&mut self, view_id: &str, origin: &str, message: &str) -> Result<InnerMessage, IpcReject> {
        let result = self.check(view_id, origin, message);
        if result.is_err() {
            self.rejected += 1;
        }
        result
    }

    fn check(&mut self, view_id: &str, origin: &str, message: &str) -> Result<InnerMessage, IpcReject> {
        if message.len() > self.max_bytes {
            return Err(IpcReject::Oversize);
        }
        if !same_text(view_id, &self.view_id) {
            return Err(IpcReject::WrongView);
        }
        if !self.allowed_origins.iter().any(|allowed| allowed == origin) {
            return Err(IpcReject::WrongOrigin);
        }
        let Ok(Value::Object(map)) = serde_json::from_str::<Value>(message) else {
            return Err(IpcReject::Malformed);
        };
        let Some(given) = map.get("nonce").and_then(Value::as_str) else {
            return Err(IpcReject::MissingNonce);
        };
        if !same_text(given, &self.nonce) {
            return Err(IpcReject::WrongNonce);
        }
        let text = |key: &str| map.get(key).and_then(Value::as_str).map(str::to_string);
        let (Some(request_id), Some(frame_id)) = (text("requestId"), text("frameId")) else {
            return Err(IpcReject::Malformed);
        };
        let outcome = match map.get("ok").and_then(Value::as_bool) {
            Some(true) => Ok(map.get("result").cloned().unwrap_or(Value::Null)),
            Some(false) => {
                let fault = map.get("fault").and_then(Value::as_object).ok_or(IpcReject::Malformed)?;
                let code = fault.get("code").and_then(Value::as_str).ok_or(IpcReject::Malformed)?;
                let message = fault.get("message").and_then(Value::as_str).unwrap_or("");
                Err(DriverFault { code: code.to_string(), message: message.chars().take(200).collect() })
            }
            None => return Err(IpcReject::Malformed),
        };
        if self.answered.contains(&request_id) {
            return Err(IpcReject::Replay);
        }
        if !self.pending.remove(&request_id) {
            return Err(IpcReject::UnknownRequest);
        }
        self.answered.insert(request_id.clone());
        Ok(InnerMessage { request_id, frame_id, outcome })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ORIGIN: &str = "https://example.com";

    fn guard() -> NonceGuard {
        let mut g = NonceGuard::new([7; 32], "view-1");
        g.allow_origins(vec![ORIGIN.into()]);
        g.issue("r1");
        g
    }
    fn reply(nonce: &str, id: &str) -> String {
        format!(r#"{{"nonce":"{nonce}","requestId":"{id}","frameId":"f0","ok":true,"result":{{"n":1}}}}"#)
    }

    #[test]
    fn verify_table() {
        let good = hex(&[7; 32]);
        let no_nonce = r#"{"requestId":"r1","frameId":"f0","ok":true,"result":1}"#.to_string();
        let cases: Vec<(&str, &str, &str, String, Result<(), IpcReject>)> = vec![
            ("valid", "view-1", ORIGIN, reply(&good, "r1"), Ok(())),
            ("wrong nonce", "view-1", ORIGIN, reply("00", "r1"), Err(IpcReject::WrongNonce)),
            ("same length wrong nonce", "view-1", ORIGIN, reply(&"0".repeat(64), "r1"), Err(IpcReject::WrongNonce)),
            ("missing nonce", "view-1", ORIGIN, no_nonce, Err(IpcReject::MissingNonce)),
            ("unknown id", "view-1", ORIGIN, reply(&good, "zz"), Err(IpcReject::UnknownRequest)),
            ("malformed json", "view-1", ORIGIN, "{not json".into(), Err(IpcReject::Malformed)),
            ("not an object", "view-1", ORIGIN, "[1]".into(), Err(IpcReject::Malformed)),
            ("wrong view", "view-2", ORIGIN, reply(&good, "r1"), Err(IpcReject::WrongView)),
            ("wrong origin", "view-1", "https://evil.example", reply(&good, "r1"), Err(IpcReject::WrongOrigin)),
        ];
        for (name, view, origin, message, expected) in cases {
            let mut g = guard();
            let got = g.verify(view, origin, &message).map(|_| ());
            assert_eq!(got, expected, "{name}");
            assert_eq!(g.rejected(), u64::from(expected.is_err()), "{name}: rejected count");
        }
    }

    #[test]
    fn oversize_is_rejected_before_parsing() {
        let mut g = guard().with_cap(10);
        assert_eq!(g.verify("view-1", ORIGIN, &reply(&hex(&[7; 32]), "r1")).map(|_| ()), Err(IpcReject::Oversize));
    }

    #[test]
    fn a_reply_is_accepted_once_then_replay() {
        let mut g = guard();
        let message = reply(&hex(&[7; 32]), "r1");
        assert!(g.verify("view-1", ORIGIN, &message).is_ok());
        assert_eq!(g.verify("view-1", ORIGIN, &message).map(|_| ()), Err(IpcReject::Replay));
        assert_eq!(g.rejected(), 1);
    }

    #[test]
    fn cancel_all_makes_a_late_reply_unknown() {
        let mut g = guard();
        g.cancel_all();
        assert_eq!(g.verify("view-1", ORIGIN, &reply(&hex(&[7; 32]), "r1")).map(|_| ()), Err(IpcReject::UnknownRequest));
    }

    #[test]
    fn fault_reply_is_parsed() {
        let mut g = guard();
        let message = format!(r#"{{"nonce":"{}","requestId":"r1","frameId":"f0","ok":false,"fault":{{"code":"occluded","message":"m"}}}}"#, hex(&[7; 32]));
        let inner = g.verify("view-1", ORIGIN, &message).unwrap();
        assert_eq!(inner.outcome, Err(DriverFault { code: "occluded".into(), message: "m".into() }));
    }

    #[test]
    fn nonce_is_in_the_init_script_only_and_not_in_debug() {
        let g = guard();
        assert!(g.init_script("BUNDLE").contains(g.nonce()));
        assert!(!format!("{g:?}").contains(g.nonce()));
        assert_eq!(g.nonce().len(), 64);
    }

    #[test]
    fn random_bytes_differ_between_calls() {
        assert_ne!(random_bytes(), random_bytes());
    }
}
