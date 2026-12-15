//! Platform-neutral browser surface: the owner of one native view (create, navigate, geometry,
//! close, evaluate, capture) plus the pure plan that decides engine, capabilities and profile
//! isolation per OS. Compiled everywhere; the wry owners are `macos.rs` and `linux.rs`
//! (WKWebView and WebKitGTK), the Windows owner stays `windows.rs` and is not part of this plan.
//!
//! Plan (`SurfacePlan::for_target`), one row per target:
//!
//! | target        | requested engine | result                                                      |
//! |---------------|------------------|-------------------------------------------------------------|
//! | any           | not `in_page`    | refused `native_unavailable` (CDP is the Windows owner's)   |
//! | Windows       | `in_page`        | plan, isolation = WebView2 user-data folder                 |
//! | macOS >= 14   | `in_page`        | plan, isolation = data store id (`with_data_store_identifier`) |
//! | macOS < 14    | `in_page`        | refused `native_unavailable`; never the shared default store |
//! | Linux         | `in_page`        | plan, isolation = profile directory                         |
//! | other OS      | any              | refused `native_unavailable`                                |
//!
//! Capabilities are the `in_page` row of `ENGINE_CAPABILITIES_BY_PLATFORM`
//! (`packages/protocol/src/BrowserDriverCodes.ts`): `trusted_input` stays false until a
//! `NativeInputBackend` exists (none does); `dialogs` and `downloads` come from the wry hooks.
//!
//! Watchdog: dialog, download and popup events go through `driver::watchdog` (transition table in
//! its header); the resulting fact leaves on the facts channel as `watchdog_fact_body`.
use super::driver::profile::ProfileMode;
use super::driver::{code, CaptureLimits, CapturedPng, CleanupFact, EngineCapabilities, EngineFault, EngineKind, WatchdogFact};
use super::{Command, Geometry};
use serde_json::{json, Value};

pub(crate) mod owner_frame;
#[cfg(unix)]
pub(crate) mod owner_unix;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) mod wry_owner;
#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg(target_os = "linux")]
pub(crate) mod linux;

/// Owner platform strings, spelled as `BrowserOwnerPlatform` in `packages/protocol/src/BrowserDriverCodes.ts`.
pub(crate) mod platform {
    pub const WINDOWS: &str = "windows";
    pub const MACOS: &str = "macos";
    pub const LINUX: &str = "linux";
}

/// First macOS release with `with_data_store_identifier` (WKWebsiteDataStore(forIdentifier:)).
pub(crate) const MACOS_DATA_STORE_MIN_MAJOR: u32 = 14;

/// Where the surface runs; macOS carries its major version because the profile choice depends on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SurfaceTarget {
    Windows,
    Macos { major: u32 },
    Linux,
    Other,
}

impl SurfaceTarget {
    /// The target this binary was built for. `macos_major` is read by the macOS owner at run time.
    pub(crate) fn current(macos_major: u32) -> Self {
        let _ = macos_major;
        if cfg!(windows) {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::Macos { major: macos_major }
        } else if cfg!(target_os = "linux") {
            Self::Linux
        } else {
            Self::Other
        }
    }
}

/// How a page's profile is isolated from the person's browsing data and from other sites.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProfileIsolation {
    /// A WebView2 user-data folder (`WebContext::new(Some(dir))`).
    WebView2UserDataFolder,
    /// A named `WKWebsiteDataStore` (macOS 14+); a fresh page uses the non-persistent store.
    MacDataStoreId,
    /// A WebKitGTK data directory.
    LinuxDirectory,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SurfaceRefusal {
    NativeUnavailable,
}

impl SurfaceRefusal {
    /// The receipt code (`code::NATIVE_UNAVAILABLE`).
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::NativeUnavailable => code::NATIVE_UNAVAILABLE,
        }
    }
}

/// Extension point for trusted (OS level) input on a platform. No implementation exists: the
/// in-page engine dispatches synthetic page events, so `trusted_input` is false everywhere. A
/// backend, when written, is passed to `SurfacePlan::for_target` and flips that one capability.
pub(crate) trait NativeInputBackend {
    /// Platform it injects input on (one of `platform::*`).
    fn platform(&self) -> &'static str;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SurfacePlan {
    pub platform: &'static str,
    pub engine: EngineKind,
    pub capabilities: EngineCapabilities,
    pub isolation: ProfileIsolation,
    /// `true` when the profile outlives the page (`ProfileMode::Site`).
    pub persistent_profile: bool,
}

impl SurfacePlan {
    pub(crate) fn for_target(
        target: SurfaceTarget,
        requested: Option<EngineKind>,
        mode: ProfileMode,
        input: Option<&dyn NativeInputBackend>,
    ) -> Result<Self, SurfaceRefusal> {
        if requested != Some(EngineKind::InPage) {
            return Err(SurfaceRefusal::NativeUnavailable);
        }
        let (platform, isolation) = match target {
            SurfaceTarget::Windows => (platform::WINDOWS, ProfileIsolation::WebView2UserDataFolder),
            SurfaceTarget::Macos { major } if major >= MACOS_DATA_STORE_MIN_MAJOR => (platform::MACOS, ProfileIsolation::MacDataStoreId),
            SurfaceTarget::Linux => (platform::LINUX, ProfileIsolation::LinuxDirectory),
            SurfaceTarget::Macos { .. } | SurfaceTarget::Other => return Err(SurfaceRefusal::NativeUnavailable),
        };
        let trusted_input = input.is_some_and(|backend| backend.platform() == platform);
        Ok(Self {
            platform,
            engine: EngineKind::InPage,
            capabilities: EngineCapabilities { trusted_input, dialogs: true, downloads: true, screenshot: true, ..Default::default() },
            isolation,
            persistent_profile: mode == ProfileMode::Site,
        })
    }
}

/// Major version of a `sw_vers -productVersion` style string (`14.5` -> 14, `15` -> 15).
pub(crate) fn parse_macos_major(version: &str) -> Option<u32> {
    version.trim().split('.').next()?.parse().ok()
}

/// A stable 16 byte `WKWebsiteDataStore` identifier for a site profile key: two FNV-1a 64 rounds
/// (different offsets) over a namespaced key. Not a secret and not a hash for security: it only
/// names the store, so the same site always reopens the same store.
pub(crate) fn data_store_identifier(site_key: &str) -> [u8; 16] {
    fn fnv(offset: u64, bytes: &[u8]) -> u64 {
        bytes.iter().fold(offset, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3))
    }
    let key = format!("agent-harness.browser-profile.v1|{site_key}");
    let mut out = [0u8; 16];
    out[..8].copy_from_slice(&fnv(0xcbf2_9ce4_8422_2325, key.as_bytes()).to_be_bytes());
    out[8..].copy_from_slice(&fnv(0x84222325_cbf29ce4, key.as_bytes()).to_be_bytes());
    out
}

/// What the facts channel carries for one watchdog fact. Same envelope as the other facts of the
/// surface (`kind`, then scope, pane, instance and `seq` added by the sender); the watchdog kind
/// string is `BrowserWatchdogKind`. Page-derived detail is bounded by the reducer before this.
pub(crate) fn watchdog_fact_body(fact: WatchdogFact, detail: Option<&str>) -> Value {
    let mut body = json!({ "kind": "watchdog", "watchdog": fact.kind() });
    if let Some(detail) = detail {
        body["detail"] = detail.into();
    }
    body
}

/// Width and height from the IHDR chunk of a PNG, `None` when `bytes` is not a PNG.
pub(crate) fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    if bytes.len() < 24 || bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let word = |at: usize| u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    Some((word(16), word(20)))
}

/// Loopback host: `localhost`, `*.localhost` or a loopback IP literal (the Windows owner's rule).
pub(crate) fn loopback(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or("");
    host == "localhost"
        || host.ends_with(".localhost")
        || host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().is_ok_and(|ip| {
            ip.is_loopback() || matches!(ip, std::net::IpAddr::V6(v6) if v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback()))
        })
}

/// May a pane navigate to `value`? http(s) only, no credentials, never the app's own UI or API
/// origin (same rule as `windows.rs` `page_allowed`).
pub(crate) fn page_allowed(value: &str, api: &tauri::Url) -> bool {
    let Ok(url) = tauri::Url::parse(value) else {
        return false;
    };
    let api_endpoint = url.origin() == api.origin()
        || (loopback(&url) && loopback(api) && url.port_or_known_default() == api.port_or_known_default());
    matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && !matches!(url.host_str(), Some("tauri.localhost" | "agh-ui.localhost" | "ipc.localhost"))
        && !(loopback(&url) && url.port_or_known_default() == Some(1420))
        && !api_endpoint
}

/// Finite, positive scale, bounded size (the bounds `windows.rs` `geometry` enforces; the clip
/// region is Windows only).
pub(crate) fn geometry_valid(g: &Geometry) -> bool {
    [g.x, g.y, g.width, g.height, g.scale].iter().all(|n| n.is_finite())
        && g.width >= 0.
        && g.height >= 0.
        && g.scale > 0.
        && g.width <= 32768.
        && g.height <= 32768.
}

/// Everything a surface needs to be created.
pub(crate) struct SurfaceSpec<'a> {
    pub command: &'a Command,
    pub plan: &'a SurfacePlan,
    pub url: &'a str,
    pub geometry: &'a Geometry,
}

/// Sends one fact body on the session facts channel (adds identity and `seq`).
pub(crate) type FactSink = std::rc::Rc<dyn Fn(Value)>;

/// Completion of a non-blocking owner call; runs on whichever thread finishes the work.
pub(crate) type Done<T> = Box<dyn FnOnce(Result<T, EngineFault>) + Send>;

/// The owner of one native view. Every method runs on the UI thread and returns at once: the
/// result of `evaluate` and `capture_viewport` arrives through `done` (a blocking wait on the UI
/// thread would deadlock the callbacks that complete it). `wry_owner::MarshalHost` turns these into
/// blocking calls for the engine, which runs off the UI thread.
pub(crate) trait SurfaceOwner: Sized {
    fn create(window: &tauri::Window, spec: SurfaceSpec<'_>, facts: FactSink) -> Result<Self, String>;
    fn navigate(&self, url: &str) -> Result<(), String>;
    fn set_geometry(&self, geometry: &Geometry) -> Result<(), String>;
    /// Tear the view down; the cleanup fact says what was released.
    fn close(&mut self) -> CleanupFact;
    /// Run `script` in the top frame; the JSON result arrives in `done` (`null` stays `null`).
    fn evaluate(&self, script: &str, done: Done<Value>);
    fn capture_viewport(&self, limits: CaptureLimits, done: Done<CapturedPng>);
    /// The facts the watchdog produced since the last call.
    fn drain_watchdog(&self) -> Vec<WatchdogFact>;
}

#[cfg(test)]
mod tests {
    use super::super::driver::{DialogKind, PopupPolicy, WatchdogEvent, WatchdogState};
    use super::*;

    struct MacInput;
    impl NativeInputBackend for MacInput {
        fn platform(&self) -> &'static str {
            platform::MACOS
        }
    }

    const IN_PAGE: Option<EngineKind> = Some(EngineKind::InPage);

    #[test]
    fn plan_per_target_table() {
        let cases: [(SurfaceTarget, Option<EngineKind>, Result<(&str, ProfileIsolation), SurfaceRefusal>); 10] = [
            (SurfaceTarget::Windows, IN_PAGE, Ok((platform::WINDOWS, ProfileIsolation::WebView2UserDataFolder))),
            (SurfaceTarget::Macos { major: 14 }, IN_PAGE, Ok((platform::MACOS, ProfileIsolation::MacDataStoreId))),
            (SurfaceTarget::Macos { major: 15 }, IN_PAGE, Ok((platform::MACOS, ProfileIsolation::MacDataStoreId))),
            (SurfaceTarget::Macos { major: 13 }, IN_PAGE, Err(SurfaceRefusal::NativeUnavailable)),
            (SurfaceTarget::Macos { major: 0 }, IN_PAGE, Err(SurfaceRefusal::NativeUnavailable)),
            (SurfaceTarget::Linux, IN_PAGE, Ok((platform::LINUX, ProfileIsolation::LinuxDirectory))),
            (SurfaceTarget::Other, IN_PAGE, Err(SurfaceRefusal::NativeUnavailable)),
            (SurfaceTarget::Linux, Some(EngineKind::Cdp), Err(SurfaceRefusal::NativeUnavailable)),
            (SurfaceTarget::Macos { major: 14 }, None, Err(SurfaceRefusal::NativeUnavailable)),
            (SurfaceTarget::Windows, Some(EngineKind::Cdp), Err(SurfaceRefusal::NativeUnavailable)),
        ];
        for (target, engine, want) in cases {
            let got = SurfacePlan::for_target(target, engine, ProfileMode::Fresh, None).map(|p| (p.platform, p.isolation));
            assert_eq!(got, want, "{target:?} {engine:?}");
        }
    }

    #[test]
    fn capabilities_match_the_protocol_row_and_trusted_input_needs_a_backend() {
        for target in [SurfaceTarget::Windows, SurfaceTarget::Macos { major: 14 }, SurfaceTarget::Linux] {
            let plan = SurfacePlan::for_target(target, IN_PAGE, ProfileMode::Site, None).unwrap();
            let c = plan.capabilities;
            // ENGINE_CAPABILITIES_BY_PLATFORM: dialogs, downloads, screenshot only
            assert_eq!(
                [c.trusted_input, c.ax_tree, c.cross_origin_frames, c.network_observe, c.dialogs, c.downloads, c.file_upload, c.screenshot],
                [false, false, false, false, true, true, false, true],
                "{target:?}"
            );
            assert_eq!(plan.engine, EngineKind::InPage);
        }
        let with = |target| SurfacePlan::for_target(target, IN_PAGE, ProfileMode::Fresh, Some(&MacInput)).unwrap().capabilities.trusted_input;
        assert_eq!([with(SurfaceTarget::Macos { major: 14 }), with(SurfaceTarget::Linux)], [true, false]);
    }

    #[test]
    fn profile_lifetime_follows_the_mode() {
        for (mode, persistent) in [(ProfileMode::Fresh, false), (ProfileMode::Site, true)] {
            assert_eq!(SurfacePlan::for_target(SurfaceTarget::Linux, IN_PAGE, mode, None).unwrap().persistent_profile, persistent);
        }
    }

    #[test]
    fn macos_major_parses() {
        let cases = [("14.5", Some(14)), ("15\n", Some(15)), ("10.15.7", Some(10)), ("", None), ("x.1", None)];
        for (text, want) in cases {
            assert_eq!(parse_macos_major(text), want, "{text:?}");
        }
    }

    #[test]
    fn data_store_identifier_is_stable_and_per_site() {
        assert_eq!(data_store_identifier("example.com"), data_store_identifier("example.com"));
        assert_ne!(data_store_identifier("example.com"), data_store_identifier("example.org"));
    }

    fn watchdog(policy: PopupPolicy) -> WatchdogState {
        let plan = SurfacePlan::for_target(SurfaceTarget::Linux, IN_PAGE, ProfileMode::Fresh, None).unwrap();
        WatchdogState::new(&plan.capabilities, policy)
    }

    fn popup(shares: bool) -> WatchdogEvent {
        WatchdogEvent::PopupRequested { id: "p1".into(), opener_instance: "w1".into(), url: "https://p.test".into(), shares_opener_controller: shares }
    }

    #[test]
    fn popup_sharing_the_opener_controller_is_always_blocked() {
        let cases = [
            (PopupPolicy::Block, false, WatchdogFact::PopupBlocked),
            (PopupPolicy::Block, true, WatchdogFact::PopupBlocked),
            (PopupPolicy::Handle, true, WatchdogFact::PopupBlocked),
            (PopupPolicy::Handle, false, WatchdogFact::PopupHandled),
        ];
        for (policy, shares, want) in cases {
            assert_eq!(watchdog(policy).apply(popup(shares)), Some(want), "{policy:?} {shares}");
        }
    }

    #[test]
    fn download_without_a_path_completes_without_one() {
        let mut state = watchdog(PopupPolicy::Block);
        state.apply(WatchdogEvent::DownloadStarted { id: "d".into(), url: "https://x.test/f".into() });
        assert_eq!(state.apply(WatchdogEvent::DownloadCompleted { id: "d".into(), path: None }), Some(WatchdogFact::DownloadCompleted));
    }

    #[test]
    fn dialog_lane_is_on_for_every_plan() {
        let mut state = watchdog(PopupPolicy::Block);
        let open = WatchdogEvent::DialogOpened { id: "a".into(), kind: DialogKind::Alert, message: "hi".into() };
        assert_eq!(state.apply(open), Some(WatchdogFact::DialogOpened));
    }

    #[test]
    fn watchdog_fact_body_uses_the_protocol_kind_string() {
        let body = watchdog_fact_body(WatchdogFact::PopupBlocked, Some("https://p.test"));
        assert_eq!(body, json!({ "kind": "watchdog", "watchdog": "popup_blocked", "detail": "https://p.test" }));
        assert_eq!(watchdog_fact_body(WatchdogFact::WatchdogFault, None), json!({ "kind": "watchdog", "watchdog": "watchdog_fault" }));
    }

    #[test]
    fn page_policy_table() {
        let api = tauri::Url::parse("http://127.0.0.1:4100").unwrap();
        let cases = [
            ("https://example.com/a", true),
            ("http://example.com", true),
            ("file:///etc/passwd", false),
            ("https://user:pw@example.com", false),
            ("http://127.0.0.1:4100/x", false),
            ("http://localhost:4100/x", false),
            ("http://localhost:1420", false),
            ("http://tauri.localhost", false),
            ("javascript:alert(1)", false),
            ("not a url", false),
        ];
        for (url, ok) in cases {
            assert_eq!(page_allowed(url, &api), ok, "{url}");
        }
    }

    #[test]
    fn geometry_bounds_table() {
        let g = |w: f64, s: f64| Geometry { x: 0., y: 0., width: w, height: 10., scale: s, revision: 1, visible: true, clip: None };
        let cases = [(10., 1., true), (-1., 1., false), (10., 0., false), (40000., 1., false), (f64::NAN, 1., false)];
        for (w, s, ok) in cases {
            assert_eq!(geometry_valid(&g(w, s)), ok, "{w} {s}");
        }
    }

    #[test]
    fn png_size_reads_ihdr() {
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&640u32.to_be_bytes());
        png.extend_from_slice(&480u32.to_be_bytes());
        assert_eq!(png_size(&png), Some((640, 480)));
        assert_eq!(png_size(&png[..20]), None);
        assert_eq!(png_size(b"GIF89a-not-a-png-at-all-xxxxxx"), None);
    }
}
