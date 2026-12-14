//! One private browser-specific adapter to the retained native parent. There is
//! no IPC installer, endpoint selector, credential getter or generic signer.
use super::automation_contract::Reference;
use serde_json::Value;
use std::{
    sync::{Arc, OnceLock},
    time::Instant,
};
pub(crate) const CAPTURE_MAX_BYTES: usize = 16 * 1024 * 1024;
pub(crate) trait BrowserRelay: Send + Sync {
    fn reference(&self, deadline: Instant) -> Result<Option<Reference>, String>;
    fn assert(&self, reference: &Reference, deadline: Instant) -> Result<bool, String>;
    fn claim(
        &self,
        reference: &Reference,
        action_id: &str,
        deadline: Instant,
    ) -> Result<Option<Value>, String>;
    fn receipt(&self, receipt: &Value, deadline: Instant) -> Result<(), String>;
    fn capture(
        &self,
        reference: &Reference,
        action_id: &str,
        artifact_id: &str,
        png: &[u8],
        deadline: Instant,
    ) -> Result<(), String>;
    fn release(&self, receipt: &Value, deadline: Instant) -> Result<(), String>;
    /// Cleanup-only fixed page-release. An older parent cannot acknowledge
    /// native disposal; absence of its implementation remains explicit.
    fn page_release(&self, _receipt: &Value, _deadline: Instant) -> Result<(), String> {
        Err("Native page cleanup relay unavailable".into())
    }
    /// Only bounded native-produced PNG reaches this internal digest port. The
    /// parent implementation delegates to reviewed_artifact::digest; it is not
    /// a capability-signing operation and is never registered as an IPC verb.
    fn digest_png(&self, png: &[u8], deadline: Instant) -> Result<String, String>;
}
static RELAY: OnceLock<Arc<dyn BrowserRelay>> = OnceLock::new();
pub(crate) fn install_relay(relay: Arc<dyn BrowserRelay>) -> Result<(), String> {
    RELAY
        .set(relay)
        .map_err(|_| "Native browser relay already installed".into())
}
pub(super) fn relay() -> Result<Arc<dyn BrowserRelay>, String> {
    RELAY
        .get()
        .cloned()
        .ok_or_else(|| "Retained native browser controller unavailable".into())
}
