//! Computer use, input decisions: no OS call lives here.
//! The planner turns a click, a type or a key action into attempts of steps (UI Automation pattern first, `SendInput` second,
//! a coordinate click only as a flagged fallback). `run_plan` walks the attempts over any executor and always releases what is
//! still held. The real executor (`windows.rs`) and the fake one (`fake.rs`) only perform single steps.
//! Typed text never appears in a log or a `Debug` output: `Secret` hides it.
#![allow(dead_code)]
use super::engine::*;
use std::fmt;

/// Every synthetic event of ours carries this tag in `dwExtraInfo`, so the takeover detector can tell our input from the person's ("AGHA").
pub(crate) const OWN_INPUT_TAG: usize = 0x4147_4841;

/// True when an input event carries our tag.
pub(crate) fn is_own_input(extra_info: usize) -> bool {
    extra_info == OWN_INPUT_TAG
}

/// Text that must not leak: equal by content, printed as its length only.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Secret(pub String);

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "<{} chars>", self.0.chars().count())
    }
}

/// A virtual key. `extended` marks the keys that need the extended-key flag (arrows, Home, End, Insert, Delete, Page keys, the Windows key).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Key {
    pub vk: u16,
    pub extended: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Button {
    Left,
}

/// One single thing the executor does. A step that changes the target (`dispatches`) cannot be undone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    UiaInvoke { element_ref: String },
    UiaSetValue { element_ref: String, text: Secret },
    UiaFocus { element_ref: String },
    /// Make the granted window the foreground window when it is not (no input before this succeeded).
    Foreground,
    /// Move the pointer to the centre of an element (only inside the granted window).
    MoveToElement { element_ref: String },
    KeyDown(Key),
    KeyUp(Key),
    /// One UTF-16 unit as a `KEYEVENTF_UNICODE` event.
    UnicodeDown(u16),
    UnicodeUp(u16),
    MouseDown(Button),
    MouseUp(Button),
    Pause(u64),
}

impl Step {
    /// True for a step that can change the target: a failure after it leaves the outcome unknown.
    pub(crate) fn dispatches(&self) -> bool {
        !matches!(self, Step::UiaFocus { .. } | Step::Foreground | Step::MoveToElement { .. } | Step::Pause(_))
    }
}

/// Steps tried in order; the next attempt only starts when this one was not supported (nothing dispatched).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Attempt {
    pub steps: Vec<Step>,
    /// True for the coordinate click: it can hit something else than the element, so it is the last resort.
    pub fallback: bool,
}

pub(crate) type Plan = Vec<Attempt>;

/// A screen rectangle (left, top, right, bottom exclusive).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub(crate) fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }
    pub(crate) fn center(&self) -> (i32, i32) {
        (self.left + (self.right - self.left) / 2, self.top + (self.bottom - self.top) / 2)
    }
    pub(crate) fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
}

/// The pointer target of an element: its centre, only when the element has an area and the centre lies inside the granted window.
pub(crate) fn pointer_target(element: Option<Rect>, window: Rect) -> Option<(i32, i32)> {
    let rect = element.filter(|r| !r.is_empty())?;
    let (x, y) = rect.center();
    window.contains(x, y).then_some((x, y))
}

/// Pixel position to the `0..=65535` range of `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`, over the virtual desktop.
pub(crate) fn normalize_absolute(x: i32, y: i32, desktop: Rect) -> (i32, i32) {
    let scale = |value: i32, origin: i32, size: i32| ((value - origin) as i64 * 65_535 / (size as i64 - 1).max(1)).clamp(0, 65_535) as i32;
    (scale(x, desktop.left, desktop.right - desktop.left), scale(y, desktop.top, desktop.bottom - desktop.top))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ForegroundState {
    /// The granted window (or a window of its process, such as a menu) has the foreground.
    Ready,
    /// No foreground window: the secure desktop owns the screen.
    Secure,
    /// Another window has the foreground: bring ours.
    Bring,
}

pub(crate) fn foreground_state(foreground: isize, target: isize, foreground_pid: u32, target_pid: u32) -> ForegroundState {
    if foreground == 0 {
        ForegroundState::Secure
    } else if foreground == target || foreground_pid == target_pid {
        ForegroundState::Ready
    } else {
        ForegroundState::Bring
    }
}

/// What the engine reads of a live element before it plans.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ElementFacts {
    pub is_password: bool,
    pub enabled: bool,
    pub offscreen: bool,
    /// The value pattern is there, writable, and the value is empty (so setting it equals typing).
    pub value_settable_empty: bool,
}

impl ElementFacts {
    pub(crate) const USABLE: ElementFacts = ElementFacts { is_password: false, enabled: true, offscreen: false, value_settable_empty: false };
}

// Virtual keys.
const VK_BACK: u16 = 0x08;
const VK_TAB: u16 = 0x09;
const VK_RETURN: u16 = 0x0D;
const VK_SHIFT: u16 = 0x10;
const VK_CONTROL: u16 = 0x11;
const VK_MENU: u16 = 0x12;
const VK_ESCAPE: u16 = 0x1B;
const VK_SPACE: u16 = 0x20;
const VK_LWIN: u16 = 0x5B;

fn key(vk: u16) -> Key {
    Key { vk, extended: matches!(vk, 0x21..=0x28 | 0x2D | 0x2E | VK_LWIN) }
}

/// The main key of a combination.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MainKey {
    Virtual(Key),
    /// A printable character without a letter or digit key (punctuation): sent as a Unicode event.
    Char(char),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct KeyCombo {
    pub modifiers: Vec<Key>,
    pub main: MainKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum KeyParseError {
    Empty,
    UnknownKey,
    UnknownModifier,
    DuplicateModifier,
    /// A punctuation character cannot carry Ctrl, Alt or the Windows key.
    CharWithModifier,
}

fn modifier_key(name: &str) -> Option<Key> {
    Some(key(match name.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => VK_CONTROL,
        "shift" => VK_SHIFT,
        "alt" | "option" => VK_MENU,
        "meta" | "win" | "windows" | "super" | "cmd" | "command" => VK_LWIN,
        _ => return None,
    }))
}

fn named_key(name: &str) -> Option<Key> {
    let lower = name.to_ascii_lowercase();
    let vk = match lower.as_str() {
        "enter" | "return" => VK_RETURN,
        "escape" | "esc" => VK_ESCAPE,
        "tab" => VK_TAB,
        "space" | "spacebar" => VK_SPACE,
        "backspace" => VK_BACK,
        "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "left" | "arrowleft" => 0x25,
        "up" | "arrowup" => 0x26,
        "right" | "arrowright" => 0x27,
        "down" | "arrowdown" => 0x28,
        other => {
            let number = other.strip_prefix('f')?.parse::<u16>().ok()?;
            if !(1..=24).contains(&number) || other.len() > 3 {
                return None;
            }
            0x6F + number
        }
    };
    Some(key(vk))
}

fn main_key(name: &str) -> Option<MainKey> {
    if let Some(named) = named_key(name) {
        return Some(MainKey::Virtual(named));
    }
    let mut chars = name.chars();
    let (first, rest) = (chars.next()?, chars.next());
    if rest.is_some() || first.is_control() || first == ' ' {
        return None;
    }
    if first.is_ascii_alphanumeric() {
        return Some(MainKey::Virtual(key(first.to_ascii_uppercase() as u16)));
    }
    Some(MainKey::Char(first))
}

/// Parse `Ctrl+Shift+A`, `Enter`, `Escape`, `F5`. Names are case-insensitive. A trailing `+` is the plus key.
pub(crate) fn parse_combo(text: &str) -> Result<KeyCombo, KeyParseError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(KeyParseError::Empty);
    }
    let (head, main_text) = match trimmed.strip_suffix('+') {
        Some("") => ("", "+"),
        Some(before) => (before.strip_suffix('+').ok_or(KeyParseError::UnknownKey)?, "+"),
        None => match trimmed.rfind('+') {
            Some(at) => (&trimmed[..at], &trimmed[at + 1..]),
            None => ("", trimmed),
        },
    };
    let mut modifiers: Vec<Key> = Vec::new();
    if !head.is_empty() {
        for name in head.split('+') {
            let modifier = modifier_key(name.trim()).ok_or(KeyParseError::UnknownModifier)?;
            if modifiers.contains(&modifier) {
                return Err(KeyParseError::DuplicateModifier);
            }
            modifiers.push(modifier);
        }
    }
    let main = main_key(main_text).ok_or(KeyParseError::UnknownKey)?;
    if matches!(main, MainKey::Char(_)) && modifiers.iter().any(|m| m.vk != VK_SHIFT) {
        return Err(KeyParseError::CharWithModifier);
    }
    Ok(KeyCombo { modifiers, main })
}

/// Events of one character: Unicode down and up per UTF-16 unit; a line break is Enter and a tab is Tab.
fn char_steps(c: char) -> Vec<Step> {
    match c {
        '\n' | '\r' => vec![Step::KeyDown(key(VK_RETURN)), Step::KeyUp(key(VK_RETURN))],
        '\t' => vec![Step::KeyDown(key(VK_TAB)), Step::KeyUp(key(VK_TAB))],
        _ => {
            let mut units = [0u16; 2];
            c.encode_utf16(&mut units).iter().flat_map(|u| [Step::UnicodeDown(*u), Step::UnicodeUp(*u)]).collect()
        }
    }
}

/// Plans for the three drive actions.
pub(crate) struct InputPlanner {
    pace_ms: u64,
}

impl Default for InputPlanner {
    fn default() -> Self {
        InputPlanner { pace_ms: TYPING_PACE_MS }
    }
}

impl InputPlanner {
    pub(crate) fn with_pace(pace_ms: u64) -> Self {
        InputPlanner { pace_ms }
    }

    /// Pattern first; the coordinate click is the flagged last resort.
    pub(crate) fn plan_click(&self, element_ref: &str, facts: &ElementFacts) -> EngineResult<Plan> {
        if !facts.enabled || facts.offscreen {
            return Err(EngineError::NotActionable);
        }
        let element = element_ref.to_string();
        Ok(vec![
            Attempt { steps: vec![Step::UiaInvoke { element_ref: element.clone() }], fallback: false },
            Attempt { steps: vec![Step::Foreground, Step::MoveToElement { element_ref: element }, Step::MouseDown(Button::Left), Step::MouseUp(Button::Left)], fallback: true },
        ])
    }

    /// A password field is refused before any step. An empty writable value is set by pattern; otherwise the text is typed by character.
    pub(crate) fn plan_type(&self, element_ref: &str, text: &str, facts: &ElementFacts) -> EngineResult<Plan> {
        if facts.is_password {
            return Err(EngineError::PasswordField);
        }
        if text.is_empty() || !facts.enabled || facts.offscreen {
            return Err(EngineError::NotActionable);
        }
        let element = element_ref.to_string();
        let mut plan = Vec::new();
        if facts.value_settable_empty {
            plan.push(Attempt { steps: vec![Step::UiaSetValue { element_ref: element.clone(), text: Secret(text.to_string()) }], fallback: false });
        }
        let mut steps = vec![Step::Foreground, Step::UiaFocus { element_ref: element }];
        for (index, c) in text.chars().enumerate() {
            if index > 0 && self.pace_ms > 0 {
                steps.push(Step::Pause(self.pace_ms));
            }
            steps.extend(char_steps(c));
        }
        plan.push(Attempt { steps, fallback: false });
        Ok(plan)
    }

    /// Modifiers down in order, the main key down and up, modifiers up in reverse order.
    pub(crate) fn plan_key(&self, text: &str) -> EngineResult<Plan> {
        let combo = parse_combo(text).map_err(|_| EngineError::NotActionable)?;
        let mut steps = vec![Step::Foreground];
        steps.extend(combo.modifiers.iter().map(|m| Step::KeyDown(*m)));
        match combo.main {
            MainKey::Virtual(main) => steps.extend([Step::KeyDown(main), Step::KeyUp(main)]),
            MainKey::Char(c) => steps.extend(char_steps(c)),
        }
        steps.extend(combo.modifiers.iter().rev().map(|m| Step::KeyUp(*m)));
        Ok(vec![Attempt { steps, fallback: false }])
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Held {
    Key(Key),
    Unicode(u16),
    Button(Button),
}

/// The keys and buttons that are down right now, in press order.
#[derive(Debug, Default)]
pub(crate) struct HeldInput {
    held: Vec<Held>,
}

impl HeldInput {
    /// Record a step the executor did: a down adds, an up removes.
    pub(crate) fn apply(&mut self, step: &Step) {
        match step {
            Step::KeyDown(k) => self.down(Held::Key(*k)),
            Step::UnicodeDown(u) => self.down(Held::Unicode(*u)),
            Step::MouseDown(b) => self.down(Held::Button(*b)),
            Step::KeyUp(k) => self.up(Held::Key(*k)),
            Step::UnicodeUp(u) => self.up(Held::Unicode(*u)),
            Step::MouseUp(b) => self.up(Held::Button(*b)),
            _ => {}
        }
    }

    fn down(&mut self, held: Held) {
        if !self.held.contains(&held) {
            self.held.push(held);
        }
    }

    fn up(&mut self, held: Held) {
        self.held.retain(|h| *h != held);
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.held.is_empty()
    }

    /// The up steps of everything still held, last pressed first. Empties the set.
    pub(crate) fn release_all(&mut self) -> Vec<Step> {
        self.held
            .drain(..)
            .rev()
            .map(|h| match h {
                Held::Key(k) => Step::KeyUp(k),
                Held::Unicode(u) => Step::UnicodeUp(u),
                Held::Button(b) => Step::MouseUp(b),
            })
            .collect()
    }
}

/// What the executor says about one step.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum StepResult {
    Done,
    /// The element has no such pattern, or the step cannot be done here: nothing happened, try the next attempt.
    NotSupported,
    /// The step failed.
    Failed,
    /// Stop with this refusal (for example `SecureInput`).
    Refuse(EngineError),
}

/// Walk the attempts. The next attempt starts only when a step was `NotSupported` before anything was dispatched.
/// A failure after dispatch is `Uncertain` and ends the plan: nothing is replayed. `stop` is asked before each step
/// once something was dispatched. Whatever the exit, everything still held is released through `exec`.
pub(crate) fn run_plan(plan: &[Attempt], held: &mut HeldInput, stop: &dyn Fn() -> bool, exec: &mut dyn FnMut(&Step) -> StepResult) -> EngineResult<()> {
    let mut outcome: EngineResult<()> = Err(EngineError::NotActionable);
    let mut dispatched = false;
    'attempts: for attempt in plan {
        for step in &attempt.steps {
            if dispatched && stop() {
                outcome = Err(EngineError::Uncertain(uncertain::CANCELLED_AFTER_DISPATCH));
                break 'attempts;
            }
            let before = dispatched;
            dispatched |= step.dispatches();
            match exec(step) {
                StepResult::Done => held.apply(step),
                StepResult::NotSupported if !before => {
                    dispatched = false;
                    continue 'attempts;
                }
                StepResult::Refuse(error) if !before => {
                    outcome = Err(error);
                    break 'attempts;
                }
                StepResult::Failed if !dispatched => {
                    outcome = Err(EngineError::NotActionable);
                    break 'attempts;
                }
                _ => {
                    // A failed down may still have gone out: hold it so it is released with the rest.
                    held.apply(step);
                    outcome = Err(EngineError::Uncertain(uncertain::MUTATION_OUTCOME_UNKNOWN));
                    break 'attempts;
                }
            }
        }
        outcome = Ok(());
        break;
    }
    for release in held.release_all() {
        let _ = exec(&release);
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctrl() -> Key {
        key(VK_CONTROL)
    }
    fn shift() -> Key {
        key(VK_SHIFT)
    }
    fn a() -> Key {
        key(0x41)
    }
    fn texts(attempt: &Attempt) -> Vec<String> {
        attempt.steps.iter().map(|s| format!("{s:?}")).collect()
    }
    fn planner() -> InputPlanner {
        InputPlanner::default()
    }

    #[test]
    fn the_pace_mirrors_the_wire_limit_and_the_tag_is_fixed() {
        assert_eq!(TYPING_PACE_MS, 15);
        assert_eq!(OWN_INPUT_TAG, 0x4147_4841);
    }

    #[test]
    fn own_input_is_recognised_by_the_tag_only() {
        let table = [(OWN_INPUT_TAG, true), (0, false), (OWN_INPUT_TAG + 1, false), (usize::MAX, false)];
        for (extra, want) in table {
            assert_eq!(is_own_input(extra), want, "{extra}");
        }
    }

    #[test]
    fn a_click_tries_the_pattern_then_the_flagged_coordinate_click() {
        let plan = planner().plan_click("e1-3", &ElementFacts::USABLE).unwrap();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0], Attempt { steps: vec![Step::UiaInvoke { element_ref: "e1-3".into() }], fallback: false });
        assert!(plan[1].fallback);
        assert_eq!(
            plan[1].steps,
            [Step::Foreground, Step::MoveToElement { element_ref: "e1-3".into() }, Step::MouseDown(Button::Left), Step::MouseUp(Button::Left)]
        );
    }

    #[test]
    fn a_click_on_a_disabled_or_hidden_element_is_not_actionable() {
        let table = [(false, false), (true, true), (false, true)];
        for (enabled, offscreen) in table {
            let facts = ElementFacts { enabled, offscreen, ..ElementFacts::USABLE };
            assert_eq!(planner().plan_click("e", &facts), Err(EngineError::NotActionable));
        }
    }

    #[test]
    fn typing_makes_one_event_pair_per_character_paced_by_15_ms() {
        let plan = planner().plan_type("e1", "ab", &ElementFacts::USABLE).unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(
            plan[0].steps,
            [
                Step::Foreground,
                Step::UiaFocus { element_ref: "e1".into() },
                Step::UnicodeDown(b'a' as u16),
                Step::UnicodeUp(b'a' as u16),
                Step::Pause(15),
                Step::UnicodeDown(b'b' as u16),
                Step::UnicodeUp(b'b' as u16),
            ]
        );
    }

    #[test]
    fn typing_pauses_between_characters_only() {
        let plan = planner().plan_type("e1", "abcd", &ElementFacts::USABLE).unwrap();
        let pauses = plan[0].steps.iter().filter(|s| matches!(s, Step::Pause(15))).count();
        assert_eq!(pauses, 3);
        assert!(!matches!(plan[0].steps.last(), Some(Step::Pause(_))));
    }

    #[test]
    fn a_character_outside_the_basic_plane_is_two_units() {
        let plan = planner().plan_type("e", "\u{1F600}", &ElementFacts::USABLE).unwrap();
        let units: Vec<u16> = "\u{1F600}".encode_utf16().collect();
        assert_eq!(units.len(), 2);
        assert_eq!(
            plan[0].steps[2..],
            [Step::UnicodeDown(units[0]), Step::UnicodeUp(units[0]), Step::UnicodeDown(units[1]), Step::UnicodeUp(units[1])]
        );
    }

    #[test]
    fn line_breaks_and_tabs_are_keys() {
        let plan = planner().plan_type("e", "\n\t", &ElementFacts::USABLE).unwrap();
        let steps = &plan[0].steps;
        assert!(steps.contains(&Step::KeyDown(key(VK_RETURN))));
        assert!(steps.contains(&Step::KeyUp(key(VK_TAB))));
        assert!(!steps.iter().any(|s| matches!(s, Step::UnicodeDown(_))));
    }

    #[test]
    fn typing_into_an_empty_writable_value_sets_it_by_pattern_first() {
        let facts = ElementFacts { value_settable_empty: true, ..ElementFacts::USABLE };
        let plan = planner().plan_type("e1", "hi", &facts).unwrap();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0].steps, [Step::UiaSetValue { element_ref: "e1".into(), text: Secret("hi".into()) }]);
        assert!(!plan[1].fallback);
    }

    #[test]
    fn type_refusals_come_before_any_step() {
        let usable = ElementFacts::USABLE;
        let table = [
            ("hi", ElementFacts { is_password: true, ..usable }, EngineError::PasswordField),
            ("", usable, EngineError::NotActionable),
            ("hi", ElementFacts { enabled: false, ..usable }, EngineError::NotActionable),
            ("hi", ElementFacts { offscreen: true, ..usable }, EngineError::NotActionable),
            ("", ElementFacts { is_password: true, ..usable }, EngineError::PasswordField),
        ];
        for (text, facts, want) in table {
            assert_eq!(planner().plan_type("e", text, &facts), Err(want), "{text:?} {facts:?}");
        }
    }

    #[test]
    fn the_debug_output_never_shows_typed_text() {
        let plan = planner().plan_type("e", "s3cret", &ElementFacts { value_settable_empty: true, ..ElementFacts::USABLE }).unwrap();
        assert!(texts(&plan[0])[0].contains("<6 chars>"));
        assert!(!texts(&plan[0])[0].contains("s3cret"));
    }

    #[test]
    fn key_combos_parse() {
        let vk = |k: Key| MainKey::Virtual(k);
        let table: Vec<(&str, Vec<Key>, MainKey)> = vec![
            ("Ctrl+Shift+A", vec![ctrl(), shift()], vk(a())),
            ("ctrl+a", vec![ctrl()], vk(a())),
            ("Enter", vec![], vk(key(VK_RETURN))),
            ("Escape", vec![], vk(key(VK_ESCAPE))),
            ("esc", vec![], vk(key(VK_ESCAPE))),
            ("F5", vec![], vk(key(0x74))),
            ("f24", vec![], vk(key(0x87))),
            ("Alt+F4", vec![key(VK_MENU)], vk(key(0x73))),
            ("Win+d", vec![key(VK_LWIN)], vk(key(0x44))),
            ("Down", vec![], vk(Key { vk: 0x28, extended: true })),
            ("7", vec![], vk(key(0x37))),
            ("+", vec![], MainKey::Char('+')),
            ("Shift+?", vec![shift()], MainKey::Char('?')),
            (" Tab ", vec![], vk(key(VK_TAB))),
        ];
        for (text, modifiers, main) in table {
            assert_eq!(parse_combo(text), Ok(KeyCombo { modifiers, main }), "{text}");
        }
    }

    #[test]
    fn bad_key_combos_do_not_parse() {
        let table = [
            ("", KeyParseError::Empty),
            ("  ", KeyParseError::Empty),
            ("Ctrl+", KeyParseError::UnknownKey),
            ("Ctrl+Ctrl+A", KeyParseError::DuplicateModifier),
            ("Foo+A", KeyParseError::UnknownModifier),
            ("Ctrl+Nope", KeyParseError::UnknownKey),
            ("F25", KeyParseError::UnknownKey),
            ("F0", KeyParseError::UnknownKey),
            ("F005", KeyParseError::UnknownKey),
            ("AB", KeyParseError::UnknownKey),
            ("Ctrl+?", KeyParseError::CharWithModifier),
            ("Ctrl++", KeyParseError::CharWithModifier),
            ("Ctrl", KeyParseError::UnknownKey),
        ];
        for (text, want) in table {
            assert_eq!(parse_combo(text), Err(want), "{text:?}");
        }
    }

    #[test]
    fn a_key_plan_presses_modifiers_in_order_and_releases_them_in_reverse() {
        let plan = planner().plan_key("Ctrl+Shift+A").unwrap();
        assert_eq!(plan.len(), 1);
        assert_eq!(
            plan[0].steps,
            [Step::Foreground, Step::KeyDown(ctrl()), Step::KeyDown(shift()), Step::KeyDown(a()), Step::KeyUp(a()), Step::KeyUp(shift()), Step::KeyUp(ctrl())]
        );
    }

    #[test]
    fn an_unparsable_key_is_not_actionable() {
        assert_eq!(planner().plan_key("Ctrl+Nope"), Err(EngineError::NotActionable));
    }

    #[test]
    fn a_pace_of_zero_has_no_pauses() {
        let plan = InputPlanner::with_pace(0).plan_type("e", "ab", &ElementFacts::USABLE).unwrap();
        assert!(!plan[0].steps.iter().any(|s| matches!(s, Step::Pause(_))));
    }

    #[test]
    fn held_input_releases_in_reverse_order_and_empties() {
        let mut held = HeldInput::default();
        for step in [Step::KeyDown(ctrl()), Step::KeyDown(shift()), Step::MouseDown(Button::Left), Step::UnicodeDown(65), Step::UnicodeUp(65)] {
            held.apply(&step);
        }
        assert_eq!(held.release_all(), [Step::MouseUp(Button::Left), Step::KeyUp(shift()), Step::KeyUp(ctrl())]);
        assert!(held.is_empty());
        assert!(held.release_all().is_empty());
    }

    #[test]
    fn a_pressed_twice_key_is_released_once() {
        let mut held = HeldInput::default();
        held.apply(&Step::KeyDown(ctrl()));
        held.apply(&Step::KeyDown(ctrl()));
        assert_eq!(held.release_all(), [Step::KeyUp(ctrl())]);
    }

    /// An executor that records what it did and answers from a script by call number.
    fn run(plan: &[Attempt], script: &[(usize, StepResult)], stop_after: Option<usize>) -> (EngineResult<()>, Vec<Step>, HeldInput) {
        let mut held = HeldInput::default();
        let mut log: Vec<Step> = Vec::new();
        let calls = std::cell::Cell::new(0usize);
        let result = {
            let mut exec = |step: &Step| {
                let n = calls.get();
                calls.set(n + 1);
                log.push(step.clone());
                script.iter().find(|(at, _)| *at == n).map(|(_, r)| r.clone()).unwrap_or(StepResult::Done)
            };
            run_plan(plan, &mut held, &|| stop_after.is_some_and(|limit| calls.get() > limit), &mut exec)
        };
        (result, log, held)
    }

    #[test]
    fn a_complete_plan_succeeds_and_holds_nothing() {
        let plan = planner().plan_key("Ctrl+A").unwrap();
        let (result, log, held) = run(&plan, &[], None);
        assert_eq!(result, Ok(()));
        assert_eq!(log.len(), plan[0].steps.len());
        assert!(held.is_empty());
    }

    #[test]
    fn an_error_mid_key_press_releases_what_is_held_in_reverse_order() {
        // Steps: Foreground(0) Ctrl down(1) Shift down(2) A down(3: fails) ...
        let plan = planner().plan_key("Ctrl+Shift+A").unwrap();
        let (result, log, held) = run(&plan, &[(3, StepResult::Failed)], None);
        assert_eq!(result, Err(EngineError::Uncertain(uncertain::MUTATION_OUTCOME_UNKNOWN)));
        assert_eq!(log[4..], [Step::KeyUp(a()), Step::KeyUp(shift()), Step::KeyUp(ctrl())]);
        assert!(held.is_empty());
    }

    #[test]
    fn a_stop_after_dispatch_is_uncertain_and_releases_everything() {
        let plan = planner().plan_key("Ctrl+A").unwrap();
        // Calls 0 (foreground) and 1 (Ctrl down) happen; the stop is seen before call 2.
        let (result, log, held) = run(&plan, &[], Some(1));
        assert_eq!(result, Err(EngineError::Uncertain(uncertain::CANCELLED_AFTER_DISPATCH)));
        assert_eq!(log.last(), Some(&Step::KeyUp(ctrl())));
        assert!(held.is_empty());
    }

    #[test]
    fn an_unsupported_pattern_moves_to_the_next_attempt_without_dispatch() {
        let plan = planner().plan_click("e", &ElementFacts::USABLE).unwrap();
        let (result, log, _) = run(&plan, &[(0, StepResult::NotSupported)], None);
        assert_eq!(result, Ok(()));
        assert_eq!(log[0], Step::UiaInvoke { element_ref: "e".into() });
        assert_eq!(log[1], Step::Foreground);
        assert_eq!(log.len(), 5);
    }

    #[test]
    fn every_attempt_unsupported_is_not_actionable() {
        let plan = planner().plan_click("e", &ElementFacts::USABLE).unwrap();
        let (result, _, _) = run(&plan, &[(0, StepResult::NotSupported), (1, StepResult::NotSupported)], None);
        assert_eq!(result, Err(EngineError::NotActionable));
    }

    #[test]
    fn a_failed_pattern_is_uncertain_and_never_falls_back_to_a_click() {
        let plan = planner().plan_click("e", &ElementFacts::USABLE).unwrap();
        let (result, log, _) = run(&plan, &[(0, StepResult::Failed)], None);
        assert_eq!(result, Err(EngineError::Uncertain(uncertain::MUTATION_OUTCOME_UNKNOWN)));
        assert_eq!(log.len(), 1);
    }

    #[test]
    fn a_failure_before_dispatch_is_a_refusal_not_uncertain() {
        let plan = planner().plan_key("Enter").unwrap();
        let (secure, log, _) = run(&plan, &[(0, StepResult::Refuse(EngineError::SecureInput))], None);
        assert_eq!(secure, Err(EngineError::SecureInput));
        assert_eq!(log.len(), 1);
        let (foreground, _, _) = run(&plan, &[(0, StepResult::Failed)], None);
        assert_eq!(foreground, Err(EngineError::NotActionable));
    }

    #[test]
    fn a_click_that_fails_between_down_and_up_releases_the_button() {
        let plan = planner().plan_click("e", &ElementFacts::USABLE).unwrap();
        // UiaInvoke(0) unsupported; Foreground(1) Move(2) MouseDown(3) MouseUp(4: fails).
        let (result, log, held) = run(&plan, &[(0, StepResult::NotSupported), (4, StepResult::Failed)], None);
        assert!(matches!(result, Err(EngineError::Uncertain(_))));
        assert_eq!(log.last(), Some(&Step::MouseUp(Button::Left)));
        assert!(held.is_empty());
    }

    #[test]
    fn the_pointer_stays_inside_the_granted_window() {
        let window = Rect { left: 100, top: 100, right: 500, bottom: 400 };
        let inside = Rect { left: 110, top: 120, right: 210, bottom: 160 };
        let outside = Rect { left: 600, top: 120, right: 700, bottom: 160 };
        let empty = Rect { left: 110, top: 120, right: 110, bottom: 160 };
        assert_eq!(pointer_target(Some(inside), window), Some((160, 140)));
        assert_eq!(pointer_target(Some(outside), window), None);
        assert_eq!(pointer_target(Some(empty), window), None);
        assert_eq!(pointer_target(None, window), None);
    }

    #[test]
    fn absolute_coordinates_span_the_virtual_desktop() {
        let desktop = Rect { left: -1920, top: 0, right: 1920, bottom: 1080 };
        assert_eq!(normalize_absolute(-1920, 0, desktop), (0, 0));
        assert_eq!(normalize_absolute(1919, 1079, desktop), (65_535, 65_535));
        assert_eq!(normalize_absolute(5000, -50, desktop), (65_535, 0));
    }

    #[test]
    fn the_foreground_decision() {
        let table = [
            (0, 7, 1, 1, ForegroundState::Secure),
            (7, 7, 9, 1, ForegroundState::Ready),
            (8, 7, 1, 1, ForegroundState::Ready),
            (8, 7, 2, 1, ForegroundState::Bring),
        ];
        for (fg, target, fg_pid, target_pid, want) in table {
            assert_eq!(foreground_state(fg, target, fg_pid, target_pid), want);
        }
    }
}
