//! Computer use, takeover detection: the person's own input wins over the agent.
//!
//! Facts sent through the `computer_connect` channel (snake_case wire keys, one JSON object per fact):
//!   `{ "kind": "takeover_detected" }`        a person input (any input without our `OWN_INPUT_TAG`) while a window is attached; once, until `resume`.
//!   `{ "kind": "elevated_window_focused" }`  the foreground window belongs to an elevated process and the app is not elevated; once per focus.
//!   `{ "kind": "stop_all" }`                 the person pressed Escape twice within 500 ms; every time.
//! Command of `computer_command`: `{ "kind": "resume" }` re-arms the detector (the person gave the window back).
//!
//! The decisions are pure and tested below. The Windows layer (`win`) only LISTENS: its low-level hooks always call the next hook,
//! never swallow and never inject, ignore our tagged input, and run on their own thread. They exist only while a window is attached.
#![allow(dead_code)]
use super::input::is_own_input;
use serde_json::{json, Value};
use std::sync::Mutex;

/// Wire words of the facts. The one home on the native side.
pub(crate) mod fact_kind {
    pub(crate) const TAKEOVER_DETECTED: &str = "takeover_detected";
    pub(crate) const ELEVATED_WINDOW_FOCUSED: &str = "elevated_window_focused";
    pub(crate) const STOP_ALL: &str = "stop_all";
}

/// Two Escape presses within this many milliseconds are a stop-all.
pub(crate) const DOUBLE_ESC_MS: u64 = 500;
/// Virtual key code of Escape.
pub(crate) const VK_ESCAPE: u32 = 0x1B;

/// What the OS reported, reduced to what the decisions need.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InputKind {
    KeyDown { vk: u32 },
    KeyUp { vk: u32 },
    MouseButton,
    MouseWheel,
    MouseMove,
}

/// Who made an input event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InputSource {
    /// Tagged with `OWN_INPUT_TAG`: ours, ignored.
    Own,
    /// Not ours and a deliberate act (key press, button, wheel): the person.
    Person,
    /// Not a deliberate act (key release, pointer move): no takeover on its own.
    Ignored,
}

/// Tagged input is ours. Everything else that is a deliberate act is the person, also an event the OS flags as injected:
/// remote-desktop tools, the on-screen keyboard and assistive tools act for the person. `injected` is kept in the signature
/// so that this decision stays in one place if that changes.
pub(crate) fn classify_input(extra_info: usize, _injected: bool, kind: InputKind) -> InputSource {
    if is_own_input(extra_info) {
        return InputSource::Own;
    }
    match kind {
        InputKind::KeyDown { .. } | InputKind::MouseButton | InputKind::MouseWheel => InputSource::Person,
        InputKind::KeyUp { .. } | InputKind::MouseMove => InputSource::Ignored,
    }
}

/// One edge of the Escape key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeyEdge {
    Down,
    Up,
}

/// Double-Escape debounce. A key held down (repeat, no release between) is one press.
#[derive(Debug, Default)]
pub(crate) struct DoubleEsc {
    last_press_ms: Option<u64>,
    held: bool,
}

impl DoubleEsc {
    /// True on the second press within `DOUBLE_ESC_MS`; the pair is then used up and the next press starts a new one.
    pub(crate) fn feed(&mut self, edge: KeyEdge, now_ms: u64) -> bool {
        match edge {
            KeyEdge::Up => {
                self.held = false;
                false
            }
            KeyEdge::Down if self.held => false,
            KeyEdge::Down => {
                self.held = true;
                match self.last_press_ms {
                    Some(first) if now_ms.saturating_sub(first) <= DOUBLE_ESC_MS => {
                        self.last_press_ms = None;
                        true
                    }
                    _ => {
                        self.last_press_ms = Some(now_ms);
                        false
                    }
                }
            }
        }
    }
}

/// States of the takeover detector.
/// Detached --attach--> Armed --person input (fact)--> Tripped --resume--> Armed; detach from any state --> Detached.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DetectorState {
    Detached,
    Armed,
    Tripped,
}

#[derive(Debug)]
pub(crate) struct TakeoverDetector {
    state: DetectorState,
}

impl Default for TakeoverDetector {
    fn default() -> Self {
        TakeoverDetector { state: DetectorState::Detached }
    }
}

impl TakeoverDetector {
    pub(crate) fn state(&self) -> DetectorState {
        self.state
    }
    /// A window is attached: listen (also re-arms after a trip).
    pub(crate) fn attach(&mut self) {
        self.state = DetectorState::Armed;
    }
    pub(crate) fn detach(&mut self) {
        self.state = DetectorState::Detached;
    }
    /// The person gave the window back.
    pub(crate) fn resume(&mut self) {
        if self.state == DetectorState::Tripped {
            self.state = DetectorState::Armed;
        }
    }
    /// True exactly once per trip: a person input while armed.
    pub(crate) fn feed(&mut self, source: InputSource) -> bool {
        if self.state == DetectorState::Armed && source == InputSource::Person {
            self.state = DetectorState::Tripped;
            return true;
        }
        false
    }
}

/// Edge trigger for the elevated focus: true when the foreground turns elevated, then quiet until it turns normal again.
#[derive(Debug, Default)]
pub(crate) struct ElevatedLatch {
    reported: bool,
}

impl ElevatedLatch {
    pub(crate) fn feed(&mut self, foreground_blocks: bool) -> bool {
        let fire = foreground_blocks && !self.reported;
        self.reported = foreground_blocks;
        fire
    }
    pub(crate) fn reset(&mut self) {
        self.reported = false;
    }
}

/// A fact for the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Fact {
    TakeoverDetected,
    ElevatedWindowFocused,
    StopAll,
}

impl Fact {
    pub(crate) fn to_json(self) -> Value {
        let kind = match self {
            Fact::TakeoverDetected => fact_kind::TAKEOVER_DETECTED,
            Fact::ElevatedWindowFocused => fact_kind::ELEVATED_WINDOW_FOCUSED,
            Fact::StopAll => fact_kind::STOP_ALL,
        };
        json!({ "kind": kind })
    }
}

/// The three pieces together: what one input event or one timer tick turns into.
#[derive(Debug, Default)]
pub(crate) struct WatchCore {
    pub(crate) detector: TakeoverDetector,
    detect_takeover: bool,
    esc: DoubleEsc,
    elevated: ElevatedLatch,
}

impl WatchCore {
    pub(crate) fn attach(&mut self) {
        self.attach_mode(true);
    }
    pub(crate) fn attach_mode(&mut self, detect_takeover: bool) {
        self.detect_takeover = detect_takeover;
        self.detector.attach();
    }
    pub(crate) fn detach(&mut self) {
        self.detect_takeover = false;
        self.detector.detach();
        self.esc = DoubleEsc::default();
        self.elevated.reset();
    }
    pub(crate) fn resume(&mut self) {
        self.detector.resume();
    }

    /// One input event (outside Agent Harness). Nothing while detached. Our tagged input is ignored, also for the Escape count.
    pub(crate) fn on_input(&mut self, extra_info: usize, injected: bool, kind: InputKind, now_ms: u64) -> Vec<Fact> {
        self.on_input_for(extra_info, injected, kind, now_ms, false)
    }

    /// One input event. `in_own_app` suppresses takeover (interacting with Agent Harness itself is not taking over the target window)
    /// while still allowing Double-Escape `StopAll`. `detect_takeover` is false in observe mode (no input is driven).
    pub(crate) fn on_input_for(&mut self, extra_info: usize, injected: bool, kind: InputKind, now_ms: u64, in_own_app: bool) -> Vec<Fact> {
        let mut facts = Vec::new();
        if self.detector.state() == DetectorState::Detached {
            return facts;
        }
        let source = classify_input(extra_info, injected, kind);
        if source == InputSource::Own {
            return facts;
        }
        if self.detect_takeover && !in_own_app && self.detector.feed(source) {
            facts.push(Fact::TakeoverDetected);
        }
        let edge = match kind {
            InputKind::KeyDown { vk } if vk == VK_ESCAPE => Some(KeyEdge::Down),
            InputKind::KeyUp { vk } if vk == VK_ESCAPE => Some(KeyEdge::Up),
            _ => None,
        };
        if let Some(edge) = edge {
            if self.esc.feed(edge, now_ms) {
                facts.push(Fact::StopAll);
            }
        }
        facts
    }

    /// One timer tick with the elevation of the foreground window. Nothing while detached.
    pub(crate) fn on_tick(&mut self, foreground_blocks: bool) -> Option<Fact> {
        if self.detector.state() == DetectorState::Detached {
            return None;
        }
        self.elevated.feed(foreground_blocks).then_some(Fact::ElevatedWindowFocused)
    }
}

/// Window message numbers of the low-level hooks, mapped to an `InputKind` (pure, so it is tested).
pub(crate) fn kind_from_key_message(message: u32, vk: u32) -> Option<InputKind> {
    match message {
        0x0100 | 0x0104 => Some(InputKind::KeyDown { vk }),
        0x0101 | 0x0105 => Some(InputKind::KeyUp { vk }),
        _ => None,
    }
}

pub(crate) fn kind_from_mouse_message(message: u32) -> Option<InputKind> {
    match message {
        0x0200 => Some(InputKind::MouseMove),
        0x0201 | 0x0204 | 0x0207 | 0x020B => Some(InputKind::MouseButton),
        0x020A | 0x020E => Some(InputKind::MouseWheel),
        _ => None,
    }
}

type Sink = Box<dyn Fn(Value) + Send>;

static SINK: Mutex<Option<Sink>> = Mutex::new(None);

/// Where the facts go: the `computer_connect` channel of the main shell. The latest connect wins.
pub(crate) fn set_fact_sink(sink: impl Fn(Value) + Send + 'static) {
    if let Ok(mut slot) = SINK.lock() {
        *slot = Some(Box::new(sink));
    }
}

pub(crate) fn emit(fact: Fact) {
    if let Ok(slot) = SINK.lock() {
        if let Some(sink) = slot.as_ref() {
            sink(fact.to_json());
        }
    }
}

#[cfg(windows)]
pub(crate) use win::InputWatch;

/// The thin Windows layer: two low-level hooks and a timer on one thread with its own message loop.
#[cfg(windows)]
mod win {
    use super::*;
    use ::windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use ::windows::Win32::System::Threading::{GetCurrentProcessId, GetCurrentThreadId};
    use ::windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, KillTimer, PostThreadMessageW, SetTimer, SetWindowsHookExW,
        UnhookWindowsHookEx, KBDLLHOOKSTRUCT, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL, WM_QUIT, WM_TIMER,
    };
    use std::sync::mpsc::{channel, Sender};
    use std::thread::JoinHandle;

    const LLKHF_INJECTED: u32 = 0x10;
    const LLMHF_INJECTED: u32 = 0x01;
    const TICK_MS: u32 = 500;

    static CORE: Mutex<Option<WatchCore>> = Mutex::new(None);
    static FACTS: Mutex<Option<Sender<Fact>>> = Mutex::new(None);

    fn now_ms() -> u64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
    }

    fn with_core<R>(f: impl FnOnce(&mut WatchCore) -> R) -> Option<R> {
        CORE.lock().ok().and_then(|mut core| core.as_mut().map(f))
    }

    /// Hand facts to the forwarder: a hook callback must return fast, so it never calls the sink itself.
    fn send(facts: impl IntoIterator<Item = Fact>) {
        if let Ok(tx) = FACTS.lock() {
            if let Some(tx) = tx.as_ref() {
                facts.into_iter().for_each(|f| {
                    let _ = tx.send(f);
                });
            }
        }
    }

    fn foreground_is_own_process() -> bool {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            pid != 0 && pid == GetCurrentProcessId()
        }
    }

    unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
            if let Some(kind) = kind_from_key_message(wparam.0 as u32, info.vkCode) {
                let injected = info.flags.0 & LLKHF_INJECTED != 0;
                let in_own = foreground_is_own_process();
                if let Some(facts) = with_core(|c| c.on_input_for(info.dwExtraInfo, injected, kind, now_ms(), in_own)) {
                    send(facts);
                }
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
            if let Some(kind) = kind_from_mouse_message(wparam.0 as u32) {
                let injected = info.flags & LLMHF_INJECTED != 0;
                let in_own = foreground_is_own_process();
                if let Some(facts) = with_core(|c| c.on_input_for(info.dwExtraInfo, injected, kind, now_ms(), in_own)) {
                    send(facts);
                }
            }
        }
        CallNextHookEx(None, code, wparam, lparam)
    }

    /// The hook thread: install, loop until `WM_QUIT`, remove. Returns the thread id through `ready` (0 when a hook failed).
    fn hook_thread(ready: Sender<u32>) {
        unsafe {
            let keyboard = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0);
            let mouse = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), None, 0);
            if keyboard.is_err() || mouse.is_err() {
                for hook in [keyboard, mouse].into_iter().flatten() {
                    let _ = UnhookWindowsHookEx(hook);
                }
                let _ = ready.send(0);
                return;
            }
            let (Ok(keyboard), Ok(mouse)) = (keyboard, mouse) else { return };
            let timer = SetTimer(None, 0, TICK_MS, None);
            let _ = ready.send(GetCurrentThreadId());
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                if msg.message == WM_TIMER {
                    let blocks = super::super::windows::foreground_blocks_us();
                    if let Some(Some(fact)) = with_core(|c| c.on_tick(blocks)) {
                        send([fact]);
                    }
                }
            }
            if timer != 0 {
                let _ = KillTimer(None, timer);
            }
            let _ = UnhookWindowsHookEx(keyboard);
            let _ = UnhookWindowsHookEx(mouse);
        }
    }

    /// Owner of the hook thread. `arm` starts it (once), `disarm` stops it; `Drop` disarms.
    #[derive(Default)]
    pub(crate) struct InputWatch {
        running: Option<(u32, JoinHandle<()>)>,
    }

    impl InputWatch {
        pub(crate) fn arm(&mut self, detect_takeover: bool) {
            if let Ok(mut core) = CORE.lock() {
                core.get_or_insert_with(WatchCore::default).attach_mode(detect_takeover);
            }
            if self.running.is_some() {
                return;
            }
            let (tx, rx) = channel::<Fact>();
            if let Ok(mut slot) = FACTS.lock() {
                *slot = Some(tx);
            }
            std::thread::Builder::new().name("computer-facts".into()).spawn(move || rx.iter().for_each(emit)).ok();
            let (ready, ready_rx) = channel::<u32>();
            let Ok(join) = std::thread::Builder::new().name("computer-input-hooks".into()).spawn(move || hook_thread(ready)) else { return };
            match ready_rx.recv_timeout(std::time::Duration::from_secs(5)) {
                Ok(id) if id != 0 => self.running = Some((id, join)),
                _ => {
                    let _ = join.join();
                    self.stop_facts();
                }
            }
        }

        /// Re-arm the detector after a trip.
        pub(crate) fn resume(&self) {
            with_core(|c| c.resume());
        }

        pub(crate) fn disarm(&mut self) {
            with_core(|c| c.detach());
            if let Some((id, join)) = self.running.take() {
                unsafe {
                    let _ = PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0));
                }
                let _ = join.join();
            }
            self.stop_facts();
        }

        /// Dropping the sender ends the forwarder thread.
        fn stop_facts(&self) {
            if let Ok(mut slot) = FACTS.lock() {
                *slot = None;
            }
        }
    }

    impl Drop for InputWatch {
        fn drop(&mut self) {
            self.disarm();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer::input::OWN_INPUT_TAG;

    const DOWN: InputKind = InputKind::KeyDown { vk: 0x41 };

    #[test]
    fn classify_input_table() {
        let table = [
            ("own key", OWN_INPUT_TAG, false, DOWN, InputSource::Own),
            ("own click", OWN_INPUT_TAG, false, InputKind::MouseButton, InputSource::Own),
            ("own and injected", OWN_INPUT_TAG, true, DOWN, InputSource::Own),
            ("person key", 0, false, DOWN, InputSource::Person),
            ("person click", 0, false, InputKind::MouseButton, InputSource::Person),
            ("person wheel", 0, false, InputKind::MouseWheel, InputSource::Person),
            ("injected by another tool", 7, true, DOWN, InputSource::Person),
            ("near tag", OWN_INPUT_TAG + 1, false, DOWN, InputSource::Person),
            ("key release", 0, false, InputKind::KeyUp { vk: 0x41 }, InputSource::Ignored),
            ("pointer move", 0, false, InputKind::MouseMove, InputSource::Ignored),
        ];
        for (name, extra, injected, kind, want) in table {
            assert_eq!(classify_input(extra, injected, kind), want, "{name}");
        }
    }

    #[test]
    fn double_esc_table() {
        use KeyEdge::{Down, Up};
        let table: [(&str, Vec<(KeyEdge, u64)>, Vec<bool>); 6] = [
            ("two within the window", vec![(Down, 0), (Up, 10), (Down, 300)], vec![false, false, true]),
            ("exactly at the limit", vec![(Down, 0), (Up, 10), (Down, 500)], vec![false, false, true]),
            ("two outside the window", vec![(Down, 0), (Up, 10), (Down, 501)], vec![false, false, false]),
            ("one held key", vec![(Down, 0), (Down, 30), (Down, 60), (Down, 90)], vec![false, false, false, false]),
            ("a third press starts a new pair", vec![(Down, 0), (Up, 5), (Down, 100), (Up, 110), (Down, 200), (Up, 210), (Down, 300)], vec![false, false, true, false, false, false, true]),
            ("a held key after a pair is quiet", vec![(Down, 0), (Up, 5), (Down, 100), (Down, 130)], vec![false, false, true, false]),
        ];
        for (name, events, want) in table {
            let mut esc = DoubleEsc::default();
            let got: Vec<bool> = events.into_iter().map(|(edge, at)| esc.feed(edge, at)).collect();
            assert_eq!(got, want, "{name}");
        }
    }

    #[test]
    fn detector_states() {
        let mut d = TakeoverDetector::default();
        assert!(!d.feed(InputSource::Person), "nothing while detached");
        d.attach();
        assert!(!d.feed(InputSource::Own), "own input is ignored");
        assert!(!d.feed(InputSource::Ignored));
        assert!(d.feed(InputSource::Person), "person input once");
        assert!(!d.feed(InputSource::Person), "quiet until resume");
        d.resume();
        assert_eq!(d.state(), DetectorState::Armed);
        assert!(d.feed(InputSource::Person), "resume re-arms");
        d.detach();
        assert_eq!(d.state(), DetectorState::Detached);
        d.resume();
        assert_eq!(d.state(), DetectorState::Detached, "resume does not attach");
    }

    #[test]
    fn elevated_latch_fires_on_the_edge_only() {
        let mut latch = ElevatedLatch::default();
        let got: Vec<bool> = [false, true, true, false, true].into_iter().map(|b| latch.feed(b)).collect();
        assert_eq!(got, [false, true, false, false, true]);
    }

    #[test]
    fn the_core_turns_events_into_facts() {
        let mut core = WatchCore::default();
        assert!(core.on_input(0, false, DOWN, 0).is_empty(), "detached");
        assert_eq!(core.on_tick(true), None, "detached");
        core.attach();
        assert!(core.on_input(OWN_INPUT_TAG, false, DOWN, 0).is_empty(), "own input");
        assert_eq!(core.on_input(0, false, DOWN, 0), [Fact::TakeoverDetected]);
        assert!(core.on_input(0, false, DOWN, 1).is_empty(), "no duplicate");
        core.resume();
        assert_eq!(core.on_input(0, false, InputKind::MouseButton, 2), [Fact::TakeoverDetected]);
        assert_eq!(core.on_tick(true), Some(Fact::ElevatedWindowFocused));
        assert_eq!(core.on_tick(true), None);
    }

    #[test]
    fn double_escape_is_a_stop_all_even_after_a_takeover() {
        let mut core = WatchCore::default();
        core.attach();
        let down = InputKind::KeyDown { vk: VK_ESCAPE };
        let up = InputKind::KeyUp { vk: VK_ESCAPE };
        assert_eq!(core.on_input(0, false, down, 0), [Fact::TakeoverDetected]);
        assert!(core.on_input(0, false, up, 10).is_empty());
        assert_eq!(core.on_input(0, false, down, 200), [Fact::StopAll]);
    }

    #[test]
    fn our_own_escape_never_counts() {
        let mut core = WatchCore::default();
        core.attach();
        let down = InputKind::KeyDown { vk: VK_ESCAPE };
        let up = InputKind::KeyUp { vk: VK_ESCAPE };
        for at in [0, 100] {
            assert!(core.on_input(OWN_INPUT_TAG, false, down, at).is_empty());
            assert!(core.on_input(OWN_INPUT_TAG, false, up, at + 1).is_empty());
        }
    }

    #[test]
    fn detach_forgets_a_half_pair() {
        let mut core = WatchCore::default();
        core.attach();
        let down = InputKind::KeyDown { vk: VK_ESCAPE };
        core.on_input(0, false, down, 0);
        core.detach();
        core.attach();
        assert!(!core.on_input(0, false, down, 100).contains(&Fact::StopAll));
    }

    #[test]
    fn hook_messages_map_to_kinds() {
        assert_eq!(kind_from_key_message(0x100, 5), Some(InputKind::KeyDown { vk: 5 }));
        assert_eq!(kind_from_key_message(0x104, 5), Some(InputKind::KeyDown { vk: 5 }));
        assert_eq!(kind_from_key_message(0x101, 5), Some(InputKind::KeyUp { vk: 5 }));
        assert_eq!(kind_from_key_message(0x999, 5), None);
        assert_eq!(kind_from_mouse_message(0x200), Some(InputKind::MouseMove));
        assert_eq!(kind_from_mouse_message(0x201), Some(InputKind::MouseButton));
        assert_eq!(kind_from_mouse_message(0x20A), Some(InputKind::MouseWheel));
        assert_eq!(kind_from_mouse_message(0x202), None);
    }

    #[test]
    fn facts_have_snake_case_wire_shape() {
        assert_eq!(Fact::TakeoverDetected.to_json(), json!({ "kind": "takeover_detected" }));
        assert_eq!(Fact::ElevatedWindowFocused.to_json(), json!({ "kind": "elevated_window_focused" }));
        assert_eq!(Fact::StopAll.to_json(), json!({ "kind": "stop_all" }));
    }

    #[test]
    fn own_app_input_and_observe_mode_do_not_trip_takeover_but_double_esc_still_stops() {
        let mut core = WatchCore::default();
        core.attach_mode(true);
        // Clicking inside Agent Harness itself does not trip takeover.
        assert!(core.on_input_for(0, false, InputKind::MouseButton, 10, true).is_empty());
        assert_eq!(core.detector.state(), DetectorState::Armed);
        // Double Escape inside Agent Harness still emits StopAll.
        let esc_down = InputKind::KeyDown { vk: VK_ESCAPE };
        let esc_up = InputKind::KeyUp { vk: VK_ESCAPE };
        assert!(core.on_input_for(0, false, esc_down, 100, true).is_empty());
        assert!(core.on_input_for(0, false, esc_up, 150, true).is_empty());
        assert_eq!(core.on_input_for(0, false, esc_down, 200, true), vec![Fact::StopAll]);

        // Observe mode (detect_takeover = false) never trips takeover even outside Agent Harness, while Double Escape still stops.
        core.attach_mode(false);
        assert!(core.on_input_for(0, false, InputKind::MouseButton, 300, false).is_empty());
        assert!(core.on_input_for(0, false, esc_down, 400, false).is_empty());
        assert!(core.on_input_for(0, false, esc_up, 450, false).is_empty());
        assert_eq!(core.on_input_for(0, false, esc_down, 500, false), vec![Fact::StopAll]);
    }
}
