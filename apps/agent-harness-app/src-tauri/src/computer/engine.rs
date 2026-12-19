//! The engine seam of computer use: one trait, typed errors and the pure decisions every engine shares.
//! Wire words mirror `packages/protocol/src/ComputerAutomation.ts`; they live in `refusal` and nowhere else.

/// Refusal codes of the wire (`ComputerRefusalCode`). The one home of these strings on the native side.
pub(crate) mod refusal {
    pub(crate) const NATIVE_UNAVAILABLE: &str = "native_unavailable";
    pub(crate) const STALE_TARGET: &str = "stale_target";
    pub(crate) const STALE_SNAPSHOT: &str = "stale_snapshot";
    pub(crate) const STALE_ELEMENT: &str = "stale_element";
    pub(crate) const PASSWORD_FIELD: &str = "password_field";
    pub(crate) const ELEVATED_WINDOW: &str = "elevated_window";
    pub(crate) const UNSUPPORTED_TARGET: &str = "unsupported_target";
    pub(crate) const EXPIRED: &str = "expired";
    pub(crate) const CANCELLED_BEFORE_DISPATCH: &str = "cancelled_before_dispatch";
    pub(crate) const NOT_ACTIONABLE: &str = "not_actionable";
    pub(crate) const SECURE_INPUT: &str = "secure_input";
    pub(crate) const MODE_OBSERVE_ONLY: &str = "mode_observe_only";
    pub(crate) const CAPTURE_UNAVAILABLE: &str = "capture_unavailable";
}

/// Uncertain codes of the wire (`ComputerUncertainCode`): the engine acted and the outcome is not known. Never replayed.
pub(crate) mod uncertain {
    pub(crate) const MUTATION_OUTCOME_UNKNOWN: &str = "mutation_outcome_unknown";
    pub(crate) const CANCELLED_AFTER_DISPATCH: &str = "cancelled_after_dispatch";
}

/// Snapshot limits (`COMPUTER_CONTROLLER_LIMITS` on the TypeScript side).
pub(crate) const MAX_APPS_LISTED: usize = 50;
pub(crate) const MAX_DISPLAYS: usize = 16;
pub(crate) const MAX_SNAPSHOT_NODES: usize = 500;
pub(crate) const MAX_SNAPSHOT_TEXT_CHARS: usize = 20_000;
pub(crate) const MAX_NAME_CHARS: usize = 2000;
/// Pause between two typed characters in ms (`COMPUTER_CONTROLLER_LIMITS.typingPaceMs`).
pub(crate) const TYPING_PACE_MS: u64 = 15;

/// What one engine can do. The host reads these flags and never assumes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct EngineCapabilities {
    pub can_observe: bool,
    pub can_drive: bool,
    pub can_screenshot: bool,
    pub reports_elevated: bool,
    /// The engine listens for the person's input and reports takeover facts (`takeover.rs`).
    pub reports_takeover: bool,
}

impl EngineCapabilities {
    /// The engine of a target that has no native code (macOS, Linux).
    pub(crate) const NONE: EngineCapabilities =
        EngineCapabilities { can_observe: false, can_drive: false, can_screenshot: false, reports_elevated: false, reports_takeover: false };
}

/// The binding of one window: the window id alone is reused by the OS, so process id and creation time (epoch ms) pin the process.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct WindowIdentity {
    pub window_id: String,
    pub process_id: u32,
    pub process_creation_time: u64,
}

/// One active display monitor in virtual-screen coordinates (origin at primary top-left; secondary monitors left/above can have negative x/y).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DisplayInfo {
    pub display_id: u32,
    pub index: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

/// One top-level window as the OS reports it, before filtering.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct WindowInfo {
    pub identity: WindowIdentity,
    pub title: String,
    /// File name of the process image (no directory), empty when unknown.
    pub process_name: String,
    pub visible: bool,
    pub elevated: bool,
    /// The display_id of the monitor this window resides on, when known.
    pub display_id: Option<u32>,
}

/// One raw element of the accessibility tree, before sanitising.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RawNode {
    pub element_ref: String,
    pub role: String,
    pub name: String,
    /// Text value of an edit-like element; never read for a password field.
    pub value: Option<String>,
    pub is_password: bool,
}

/// One element of a snapshot, after sanitising.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SnapshotNode {
    pub element_ref: String,
    pub role: String,
    pub name: String,
    pub value: Option<String>,
}

/// The raw pixels of the attached window: 8 bit RGB, rows top to bottom, no padding (`rgb.len() == width * height * 3`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Snapshot {
    pub nodes: Vec<SnapshotNode>,
    pub truncated: bool,
}

/// Why an engine call failed. `code` gives the wire refusal code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum EngineError {
    NativeUnavailable,
    StaleTarget,
    StaleElement,
    ElevatedWindow,
    UnsupportedTarget,
    /// The element cannot take this action (disabled, off screen, unreachable, a key that does not parse).
    NotActionable,
    /// `type` into a password field: refused before any input.
    PasswordField,
    /// The foreground is a secure desktop (for example a UAC prompt): no input goes there.
    SecureInput,
    /// The window cannot be captured now (minimised, empty, the OS refused) or the capture cannot fit the limits.
    CaptureUnavailable,
    /// A fault after input was dispatched: the outcome is unknown and the controller never replays it. Holds an `uncertain` code.
    Uncertain(&'static str),
}

impl EngineError {
    pub(crate) fn code(&self) -> &'static str {
        match self {
            EngineError::NativeUnavailable => refusal::NATIVE_UNAVAILABLE,
            EngineError::StaleTarget => refusal::STALE_TARGET,
            EngineError::StaleElement => refusal::STALE_ELEMENT,
            EngineError::ElevatedWindow => refusal::ELEVATED_WINDOW,
            EngineError::UnsupportedTarget => refusal::UNSUPPORTED_TARGET,
            EngineError::NotActionable => refusal::NOT_ACTIONABLE,
            EngineError::PasswordField => refusal::PASSWORD_FIELD,
            EngineError::SecureInput => refusal::SECURE_INPUT,
            EngineError::CaptureUnavailable => refusal::CAPTURE_UNAVAILABLE,
            EngineError::Uncertain(code) => code,
        }
    }

    /// True for a fault after dispatch: the receipt is `uncertain`, not `refused`.
    pub(crate) fn is_uncertain(&self) -> bool {
        matches!(self, EngineError::Uncertain(_))
    }
}

pub(crate) type EngineResult<T> = Result<T, EngineError>;

/// The seam between the controller and the OS. Synchronous: the real engine runs on its own thread.
pub(crate) trait ComputerEngine {
    fn capabilities(&self) -> EngineCapabilities;
    /// Visible windows of other processes, at most `MAX_APPS_LISTED`.
    fn list_windows(&self) -> EngineResult<Vec<WindowInfo>>;
    /// Active displays sorted primary-first, then left-to-right, top-to-bottom (1..N).
    fn list_displays(&self) -> EngineResult<Vec<DisplayInfo>> {
        Ok(Vec::new())
    }
    /// Bind one window. Fails with `StaleTarget` when the identity no longer matches.
    fn attach(&mut self, identity: &WindowIdentity) -> EngineResult<WindowInfo>;
    /// Bounded snapshot of the attached window.
    fn snapshot(&mut self) -> EngineResult<Snapshot>;
    /// Release the attached window. Detaching with nothing attached is not an error.
    fn close(&mut self) -> EngineResult<()>;
    /// Click an element of the latest snapshot: a UI Automation pattern first, input second.
    fn click(&mut self, _element_ref: &str) -> EngineResult<()> {
        Err(EngineError::NativeUnavailable)
    }
    /// Type text into an element of the latest snapshot. Refuses a password field before any input.
    fn type_text(&mut self, _element_ref: &str, _text: &str) -> EngineResult<()> {
        Err(EngineError::NativeUnavailable)
    }
    /// Press a key or a key combination (`Ctrl+Shift+A`, `Enter`, `F5`).
    fn press_key(&mut self, _key: &str) -> EngineResult<()> {
        Err(EngineError::NativeUnavailable)
    }
    /// The pixels of the attached window and of nothing else (never the desktop or another window).
    fn screenshot(&mut self) -> EngineResult<Frame> {
        Err(EngineError::NativeUnavailable)
    }
    /// Release every key and button still held. Called on reset, close and drop. Nothing held is not an error.
    fn release_input(&mut self) -> EngineResult<()> {
        Ok(())
    }
    /// The person gave the window back: listen for takeover again. Nothing to do for an engine that does not report takeover.
    fn resume_takeover(&mut self) {}
    /// Enable or disable human-input takeover detection for the attached window (on in drive mode, off in observe mode).
    fn set_takeover_detection(&mut self, _enabled: bool) {}
}

/// Remove Unicode format characters (category Cf: bidi controls, zero-width, tag characters) from a name.
pub(crate) fn strip_format_chars(text: &str) -> String {
    text.chars().filter(|c| !is_format_char(*c)).collect()
}

fn is_format_char(c: char) -> bool {
    matches!(c as u32,
        0x00AD | 0x0600..=0x0605 | 0x061C | 0x06DD | 0x070F | 0x08E2 | 0x180E
        | 0x200B..=0x200F | 0x202A..=0x202E | 0x2060..=0x2064 | 0x2066..=0x206F
        | 0xFEFF | 0xFFF9..=0xFFFB | 0x110BD | 0x1D173..=0x1D17A | 0xE0001 | 0xE0020..=0xE007F)
}

/// Cut a string to at most `max` characters (not bytes).
pub(crate) fn clamp_chars(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// Extract the trailing display number from a Win32 device name (`\\.\DISPLAY2` -> 2), else `fallback`.
pub(crate) fn display_number_from_device(device: &str, fallback: u32) -> u32 {
    let digits: String = device.chars().rev().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return fallback;
    }
    digits.chars().rev().collect::<String>().parse::<u32>().ok().filter(|n| *n >= 1).unwrap_or(fallback)
}

/// Sort displays primary-first, then left-to-right (`x`), then top-to-bottom (`y`), capped at `MAX_DISPLAYS`, assigning 1-based `index`.
pub(crate) fn sort_displays(mut displays: Vec<DisplayInfo>) -> Vec<DisplayInfo> {
    displays.sort_by_key(|d| (!d.is_primary, d.x, d.y, d.display_id));
    displays.truncate(MAX_DISPLAYS);
    for (i, d) in displays.iter_mut().enumerate() {
        d.index = (i + 1) as u32;
    }
    displays
}

/// Which display holds a window rectangle: the display containing its center, else the one with the largest overlap area.
pub(crate) fn display_for_rect(left: i32, top: i32, right: i32, bottom: i32, displays: &[DisplayInfo]) -> Option<u32> {
    if displays.is_empty() {
        return None;
    }
    let cx = left + (right - left) / 2;
    let cy = top + (bottom - top) / 2;
    if let Some(found) = displays.iter().find(|d| cx >= d.x && cx < d.x + d.width as i32 && cy >= d.y && cy < d.y + d.height as i32) {
        return Some(found.display_id);
    }
    displays
        .iter()
        .filter_map(|d| {
            let ox = (right.min(d.x + d.width as i32) - left.max(d.x)).max(0) as i64;
            let oy = (bottom.min(d.y + d.height as i32) - top.max(d.y)).max(0) as i64;
            let area = ox * oy;
            (area > 0).then_some((area, d.display_id))
        })
        .max_by_key(|(area, _)| *area)
        .map(|(_, id)| id)
        .or_else(|| displays.first().map(|d| d.display_id))
}

/// Keep visible windows of other processes, in order, at most `MAX_APPS_LISTED`.
pub(crate) fn filter_windows(windows: Vec<WindowInfo>, own_process_id: u32) -> Vec<WindowInfo> {
    windows
        .into_iter()
        .filter(|w| w.visible && w.identity.process_id != own_process_id)
        .take(MAX_APPS_LISTED)
        .collect()
}

/// True when the live window is the one that was granted (all three parts of the identity match).
pub(crate) fn same_window(granted: &WindowIdentity, live: &WindowIdentity) -> bool {
    granted == live
}

/// The refusal for an attach: stale when the identity changed, elevated when the window is elevated and the engine reports it.
pub(crate) fn check_attach(granted: &WindowIdentity, live: &WindowInfo) -> EngineResult<()> {
    if !same_window(granted, &live.identity) {
        return Err(EngineError::StaleTarget);
    }
    if live.elevated {
        return Err(EngineError::ElevatedWindow);
    }
    Ok(())
}

/// Build a bounded snapshot. Password fields are skipped, names lose format characters and are clamped,
/// and the walk stops at `max_nodes` nodes or `max_text_chars` UTF-16 code units of role + name + value (matching the wire schema; the node that would cross is dropped).
pub(crate) fn build_snapshot(raw: Vec<RawNode>, max_nodes: usize, max_text_chars: usize) -> Snapshot {
    let mut nodes = Vec::new();
    let mut text = 0usize;
    let mut truncated = false;
    for node in raw.into_iter().filter(|n| !n.is_password) {
        let name = clamp_chars(&strip_format_chars(&node.name), MAX_NAME_CHARS);
        let value = node.value.map(|v| clamp_chars(&strip_format_chars(&v), MAX_NAME_CHARS));
        let size = node.role.encode_utf16().count()
            + name.encode_utf16().count()
            + value.as_ref().map_or(0, |v| v.encode_utf16().count());
        if nodes.len() >= max_nodes || text + size > max_text_chars {
            truncated = true;
            break;
        }
        text += size;
        nodes.push(SnapshotNode { element_ref: node.element_ref, role: node.role, name, value });
    }
    Snapshot { nodes, truncated }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(window: &str, pid: u32, created: u64) -> WindowIdentity {
        WindowIdentity { window_id: window.into(), process_id: pid, process_creation_time: created }
    }
    fn win(window: &str, pid: u32, visible: bool) -> WindowInfo {
        WindowInfo { identity: id(window, pid, 1), title: window.into(), process_name: String::new(), visible, elevated: false, display_id: None }
    }
    fn raw(n: usize, name: &str, pw: bool) -> RawNode {
        RawNode { element_ref: format!("e{n}"), role: "button".into(), name: name.into(), value: None, is_password: pw }
    }

    #[test]
    fn error_codes_are_wire_words() {
        let table = [
            (EngineError::NativeUnavailable, "native_unavailable"),
            (EngineError::StaleTarget, "stale_target"),
            (EngineError::StaleElement, "stale_element"),
            (EngineError::ElevatedWindow, "elevated_window"),
            (EngineError::UnsupportedTarget, "unsupported_target"),
            (EngineError::NotActionable, "not_actionable"),
            (EngineError::PasswordField, "password_field"),
            (EngineError::SecureInput, "secure_input"),
            (EngineError::CaptureUnavailable, "capture_unavailable"),
            (EngineError::Uncertain(uncertain::MUTATION_OUTCOME_UNKNOWN), "mutation_outcome_unknown"),
            (EngineError::Uncertain(uncertain::CANCELLED_AFTER_DISPATCH), "cancelled_after_dispatch"),
        ];
        for (error, code) in table {
            assert_eq!(error.code(), code);
        }
    }

    #[test]
    fn only_a_fault_after_dispatch_is_uncertain() {
        assert!(EngineError::Uncertain(uncertain::MUTATION_OUTCOME_UNKNOWN).is_uncertain());
        assert!(!EngineError::NotActionable.is_uncertain());
    }

    #[test]
    fn strip_removes_format_characters_only() {
        let table = [("a\u{200B}b", "ab"), ("x\u{202E}y", "xy"), ("\u{FEFF}hi", "hi"), ("tag\u{E0041}", "tag"), ("plain é", "plain é")];
        for (input, want) in table {
            assert_eq!(strip_format_chars(input), want);
        }
    }

    #[test]
    fn clamp_counts_characters() {
        assert_eq!(clamp_chars("éééé", 2), "éé");
        assert_eq!(clamp_chars("ab", 5), "ab");
    }

    #[test]
    fn filter_drops_own_and_invisible_windows() {
        let list = vec![win("a", 1, true), win("own", 9, true), win("hidden", 2, false), win("b", 3, true)];
        let kept: Vec<String> = filter_windows(list, 9).into_iter().map(|w| w.identity.window_id).collect();
        assert_eq!(kept, ["a", "b"]);
    }

    #[test]
    fn filter_caps_the_list() {
        let list: Vec<WindowInfo> = (0..60).map(|n| win(&format!("w{n}"), 1, true)).collect();
        assert_eq!(filter_windows(list, 9).len(), MAX_APPS_LISTED);
    }

    #[test]
    fn same_window_needs_all_three_parts() {
        let granted = id("w", 4, 100);
        let table = [(id("w", 4, 100), true), (id("x", 4, 100), false), (id("w", 5, 100), false), (id("w", 4, 101), false)];
        for (live, want) in table {
            assert_eq!(same_window(&granted, &live), want);
        }
    }

    #[test]
    fn attach_check_refuses_stale_then_elevated() {
        let granted = id("w", 4, 100);
        let mut live = WindowInfo { identity: id("w", 4, 100), title: "t".into(), process_name: String::new(), visible: true, elevated: false, display_id: None };
        assert_eq!(check_attach(&granted, &live), Ok(()));
        live.elevated = true;
        assert_eq!(check_attach(&granted, &live), Err(EngineError::ElevatedWindow));
        live.identity = id("w", 4, 7);
        assert_eq!(check_attach(&granted, &live), Err(EngineError::StaleTarget));
    }

    #[test]
    fn snapshot_skips_password_fields() {
        let snap = build_snapshot(vec![raw(1, "ok", false), raw(2, "secret", true), raw(3, "next", false)], 10, 100);
        let refs: Vec<&str> = snap.nodes.iter().map(|n| n.element_ref.as_str()).collect();
        assert_eq!(refs, ["e1", "e3"]);
        assert!(!snap.truncated);
    }

    #[test]
    fn snapshot_truncates_by_node_count() {
        let snap = build_snapshot((0..5).map(|n| raw(n, "x", false)).collect(), 3, 100);
        assert_eq!(snap.nodes.len(), 3);
        assert!(snap.truncated);
    }

    #[test]
    fn snapshot_truncates_by_text_budget() {
        // Each node has role "button" (6) + name (4) = 10 UTF-16 units; budget 15 fits only the first.
        let snap = build_snapshot(vec![raw(1, "aaaa", false), raw(2, "bbbb", false), raw(3, "cc", false)], 10, 15);
        assert_eq!(snap.nodes.len(), 1);
        assert!(snap.truncated);
    }

    #[test]
    fn snapshot_exact_fit_is_not_truncated() {
        // Each node has role "button" (6) + name (3) = 9 UTF-16 units; two nodes fit 18 exactly.
        let snap = build_snapshot(vec![raw(1, "aaa", false), raw(2, "bbb", false)], 2, 18);
        assert_eq!(snap.nodes.len(), 2);
        assert!(!snap.truncated);
    }

    #[test]
    fn snapshot_counts_utf16_surrogates_and_role() {
        // role "button" (6) + "😀" (2 UTF-16 units) = 8; budget 7 truncates, budget 8 fits.
        assert!(build_snapshot(vec![raw(1, "😀", false)], 10, 7).truncated);
        assert!(!build_snapshot(vec![raw(1, "😀", false)], 10, 8).truncated);
    }

    #[test]
    fn snapshot_strips_and_clamps_names() {
        let long = "z".repeat(MAX_NAME_CHARS + 10);
        let snap = build_snapshot(vec![raw(1, "a\u{200B}b", false), raw(2, &long, false)], 10, 100_000);
        assert_eq!(snap.nodes[0].name, "ab");
        assert_eq!(snap.nodes[1].name.chars().count(), MAX_NAME_CHARS);
    }

    #[test]
    fn snapshot_cleans_values_and_counts_them() {
        let mut node = raw(1, "box", false);
        node.value = Some("a\u{200B}b".into());
        let snap = build_snapshot(vec![node.clone()], 10, 100);
        assert_eq!(snap.nodes[0].value.as_deref(), Some("ab"));
        // role "button" (6) + name "box" (3) + value "ab" (2) = 11; budget 10 truncates.
        let snap = build_snapshot(vec![node], 10, 10);
        assert!(snap.truncated);
    }

    #[test]
    fn no_capabilities_are_all_off() {
        let c = EngineCapabilities::NONE;
        assert!(!(c.can_observe || c.can_drive || c.can_screenshot || c.reports_elevated || c.reports_takeover));
    }

    #[test]
    fn displays_sort_primary_first_and_map_negative_virtual_coords() {
        assert_eq!(display_number_from_device(r"\\.\DISPLAY2", 1), 2);
        assert_eq!(display_number_from_device("unknown", 3), 3);
        let sorted = sort_displays(vec![
            DisplayInfo { display_id: 3, index: 0, x: 1920, y: 0, width: 1920, height: 1080, is_primary: false },
            DisplayInfo { display_id: 2, index: 0, x: -1920, y: 0, width: 1920, height: 1080, is_primary: false },
            DisplayInfo { display_id: 1, index: 0, x: 0, y: 0, width: 1920, height: 1080, is_primary: true },
        ]);
        assert_eq!(sorted.iter().map(|d| (d.index, d.display_id)).collect::<Vec<_>>(), vec![(1, 1), (2, 2), (3, 3)]);
        assert_eq!(display_for_rect(-1800, 100, -100, 800, &sorted), Some(2));
        assert_eq!(display_for_rect(100, 100, 900, 700, &sorted), Some(1));
        assert_eq!(display_for_rect(2000, 100, 3000, 700, &sorted), Some(3));
    }
}
