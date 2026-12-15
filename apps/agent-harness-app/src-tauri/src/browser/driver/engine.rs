//! Engine traits and value types. Wire strings (codes) are defined once here, spelled as in
//! `packages/protocol/src/BrowserAutomation.ts`.
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Instant;

pub(crate) mod code {
    pub const CANCELLED_BEFORE_DISPATCH: &str = "cancelled_before_dispatch";
    pub const EXPIRED: &str = "expired";
    pub const LEASE_REVOKED: &str = "lease_revoked";
    pub const STALE_PAGE: &str = "stale_page";
    pub const STALE_ELEMENT: &str = "stale_element";
    pub const NATIVE_UNAVAILABLE: &str = "native_unavailable";
    pub const MUTATION_OUTCOME_UNKNOWN: &str = "mutation_outcome_unknown";
    pub const CANCELLED_AFTER_DISPATCH: &str = "cancelled_after_dispatch";
    pub const INVALID_REQUEST: &str = "invalid_request";
    pub const UNSUPPORTED_TARGET: &str = "unsupported_target";
    pub const OCCLUDED: &str = "occluded";
    pub const NOT_STABLE: &str = "not_stable";
    pub const NOT_ACTIONABLE: &str = "not_actionable";
}

/// Failure codes of the in-page driver script, spelled as `BrowserDriverResultCode` in
/// `packages/protocol/src/BrowserDriverCodes.ts`.
pub(crate) mod driver_code {
    pub const STALE_ELEMENT: &str = "stale_element";
    pub const NOT_FOUND: &str = "not_found";
    pub const DETACHED: &str = "detached";
    pub const NOT_VISIBLE: &str = "not_visible";
    pub const NOT_ENABLED: &str = "not_enabled";
    pub const OCCLUDED: &str = "occluded";
    pub const NOT_STABLE: &str = "not_stable";
    pub const UNSUPPORTED_KIND: &str = "unsupported_kind";
    pub const INVALID_REQUEST: &str = "invalid_request";
    pub const TIMEOUT: &str = "timeout";
    pub const OUTCOME_UNKNOWN: &str = "outcome_unknown";
    pub const CANCELLED: &str = "cancelled";
}

/// Mirror of `BROWSER_DRIVER_RESULT_CODE_MAP`: driver code -> (status, receipt code). `None` for an unknown code.
pub(crate) fn receipt_for_driver_code(driver: &str) -> Option<(ScriptStatus, &'static str)> {
    use driver_code as d;
    Some(match driver {
        d::STALE_ELEMENT | d::NOT_FOUND | d::DETACHED => (ScriptStatus::Refused, code::STALE_ELEMENT),
        d::NOT_VISIBLE | d::NOT_ENABLED => (ScriptStatus::Refused, code::NOT_ACTIONABLE),
        d::OCCLUDED => (ScriptStatus::Refused, code::OCCLUDED),
        d::NOT_STABLE => (ScriptStatus::Refused, code::NOT_STABLE),
        d::UNSUPPORTED_KIND => (ScriptStatus::Refused, code::UNSUPPORTED_TARGET),
        d::INVALID_REQUEST => (ScriptStatus::Refused, code::INVALID_REQUEST),
        d::TIMEOUT | d::OUTCOME_UNKNOWN => (ScriptStatus::Uncertain, code::MUTATION_OUTCOME_UNKNOWN),
        d::CANCELLED => (ScriptStatus::Uncertain, code::CANCELLED_AFTER_DISPATCH),
        _ => return None,
    })
}

/// Which engine drives a page (protocol `BrowserEngineKind`): `cdp` is the default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum EngineKind {
    #[default]
    Cdp,
    InPage,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct EngineCapabilities {
    pub trusted_input: bool,
    pub ax_tree: bool,
    pub cross_origin_frames: bool,
    pub network_observe: bool,
    pub dialogs: bool,
    pub downloads: bool,
    pub file_upload: bool,
    pub screenshot: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum EngineFault {
    Unavailable,
    Crashed,
    Timeout,
    Interrupted,
}

#[derive(Clone, Debug)]
pub(crate) struct ScriptCall {
    pub command: String,
    pub args: serde_json::Value,
    pub deadline: Instant,
    /// Optional observation request (line diff, network settle). `None` keeps the call unchanged.
    pub observe: Option<ObserveRequest>,
}

/// Caps shared with the TS contract (`packages/protocol/src/BrowserDriverScript.ts`).
pub(crate) const MAX_CHANGED_LINES: usize = 200;
pub(crate) const MAX_OBSERVE_STRING_CHARS: usize = 1000;
pub(crate) const MAX_OBSERVE_LIST_LEN: usize = 50;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct ObserveRequest {
    pub diff: bool,
    pub settle_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct NetworkRequestFact {
    pub url: String,
    pub method: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct NetworkFailureFact {
    pub url: String,
    pub method: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct NetworkSettleReport {
    pub settled: bool,
    pub pending: Vec<NetworkRequestFact>,
    pub failed: Vec<NetworkFailureFact>,
    pub page_errors: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) struct Observation {
    pub changed_lines: Vec<String>,
    pub changed_lines_truncated: bool,
    pub network: NetworkSettleReport,
}

/// Status of a script run, mirroring the TS script contract.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ScriptStatus {
    Ok,
    Refused,
    Uncertain,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ScriptOutcome {
    pub status: ScriptStatus,
    pub code: Option<String>,
    pub mutated: bool,
    pub value: serde_json::Value,
    pub observation: Option<Observation>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DocumentFact {
    pub epoch: u64,
    pub url: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CleanupFact {
    pub native_closed: bool,
    pub profile_released: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CaptureLimits {
    pub max_bytes: usize,
    pub max_width: u32,
    pub max_height: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CapturedPng {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PageSpec {
    pub url: String,
    pub width: u32,
    pub height: u32,
}

pub(crate) trait BrowserEngine {
    fn capabilities(&self) -> EngineCapabilities;
    fn evaluate_script(&mut self, call: ScriptCall) -> Result<ScriptOutcome, EngineFault>;
    fn capture_viewport(&mut self, limits: CaptureLimits) -> Result<CapturedPng, EngineFault>;
    fn current_document(&self) -> DocumentFact;
    fn interrupt(&mut self);
    fn close(&mut self) -> CleanupFact;
}

pub(crate) trait BrowserEngineFactory {
    fn open_page(&mut self, spec: PageSpec) -> Result<Box<dyn BrowserEngine>, EngineFault>;
}

pub(crate) trait BrowserProfileGuard {
    fn preflight(&self) -> Result<(), String>;
    fn attest(&self, profile: &Path) -> Result<(), String>;
}
