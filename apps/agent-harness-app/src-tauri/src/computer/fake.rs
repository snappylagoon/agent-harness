//! A scripted engine for tests: a fixed window list and tree, deterministic ids, failure injection.
//! Drive actions run the real planner and `run_plan`; the executor records each step as text (typed text shows only as its length).
use super::engine::*;
use super::input::*;
use std::sync::{Arc, Mutex};

/// What the next call should do instead of its normal work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Unavailable,
    StaleTarget,
}

/// A scripted fault of the next drive action.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DriveFault {
    /// Every step that changes the target fails: the outcome is uncertain.
    DispatchFails,
    /// The foreground is a secure desktop.
    SecureInput,
}

/// The size of the one fixed frame the fake engine returns.
pub(crate) const FAKE_FRAME: (u32, u32) = (8, 6);

pub(crate) struct FakeEngine {
    own_process_id: u32,
    windows: Vec<WindowInfo>,
    tree: Vec<RawNode>,
    attached: Option<WindowIdentity>,
    failure: Option<Failure>,
    drive_fault: Option<DriveFault>,
    patterns: bool,
    held: HeldInput,
    log: Arc<Mutex<Vec<String>>>,
}

impl FakeEngine {
    pub(crate) fn new(own_process_id: u32, windows: Vec<WindowInfo>, tree: Vec<RawNode>) -> Self {
        FakeEngine { own_process_id, windows, tree, attached: None, failure: None, drive_fault: None, patterns: false, held: HeldInput::default(), log: Arc::default() }
    }

    /// Fail the next call once with this failure.
    pub(crate) fn inject(&mut self, failure: Failure) {
        self.failure = Some(failure);
    }

    /// Make the next drive action fault once.
    pub(crate) fn inject_drive(&mut self, fault: DriveFault) {
        self.drive_fault = Some(fault);
    }

    /// Elements have UI Automation patterns: invoke and set-value work, so input is not needed.
    pub(crate) fn with_patterns(mut self) -> Self {
        self.patterns = true;
        self
    }

    /// The record of executed steps, shared so a test can read it after the engine moved into a controller.
    pub(crate) fn log(&self) -> Arc<Mutex<Vec<String>>> {
        self.log.clone()
    }

    pub(crate) fn attached(&self) -> Option<&WindowIdentity> {
        self.attached.as_ref()
    }

    fn take_failure(&mut self) -> EngineResult<()> {
        match self.failure.take() {
            Some(Failure::Unavailable) => Err(EngineError::NativeUnavailable),
            Some(Failure::StaleTarget) => Err(EngineError::StaleTarget),
            None => Ok(()),
        }
    }

    fn facts(&self, element_ref: &str) -> EngineResult<ElementFacts> {
        if self.attached.is_none() {
            return Err(EngineError::StaleTarget);
        }
        let node = self.tree.iter().find(|n| n.element_ref == element_ref).ok_or(EngineError::StaleElement)?;
        let empty = node.value.as_deref().map_or(true, str::is_empty);
        Ok(ElementFacts { is_password: node.is_password, value_settable_empty: self.patterns && empty, ..ElementFacts::USABLE })
    }

    fn drive(&mut self, plan: EngineResult<Plan>) -> EngineResult<()> {
        let plan = plan?;
        let fault = self.drive_fault.take();
        let patterns = self.patterns;
        let log = self.log.clone();
        let mut held = std::mem::take(&mut self.held);
        let result = run_plan(&plan, &mut held, &|| false, &mut |step| {
            log.lock().unwrap().push(format!("{step:?}"));
            match step {
                Step::Foreground if fault == Some(DriveFault::SecureInput) => StepResult::Refuse(EngineError::SecureInput),
                Step::UiaInvoke { .. } | Step::UiaSetValue { .. } if !patterns => StepResult::NotSupported,
                s if s.dispatches() && fault == Some(DriveFault::DispatchFails) => StepResult::Failed,
                _ => StepResult::Done,
            }
        });
        self.held = held;
        result
    }
}

impl ComputerEngine for FakeEngine {
    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities { can_observe: true, can_drive: true, can_screenshot: true, reports_elevated: true, reports_takeover: false }
    }

    fn screenshot(&mut self) -> EngineResult<Frame> {
        self.take_failure()?;
        if self.attached.is_none() {
            return Err(EngineError::StaleTarget);
        }
        Ok(Frame { width: FAKE_FRAME.0, height: FAKE_FRAME.1, rgb: (0..FAKE_FRAME.0 * FAKE_FRAME.1 * 3).map(|n| (n % 251) as u8).collect() })
    }

    fn list_windows(&self) -> EngineResult<Vec<WindowInfo>> {
        if self.failure == Some(Failure::Unavailable) {
            return Err(EngineError::NativeUnavailable);
        }
        Ok(filter_windows(self.windows.clone(), self.own_process_id))
    }

    fn attach(&mut self, identity: &WindowIdentity) -> EngineResult<WindowInfo> {
        self.take_failure()?;
        let live = self
            .windows
            .iter()
            .find(|w| w.identity.window_id == identity.window_id)
            .cloned()
            .ok_or(EngineError::StaleTarget)?;
        check_attach(identity, &live)?;
        self.attached = Some(identity.clone());
        Ok(live)
    }

    fn snapshot(&mut self) -> EngineResult<Snapshot> {
        self.take_failure()?;
        if self.attached.is_none() {
            return Err(EngineError::StaleTarget);
        }
        Ok(build_snapshot(self.tree.clone(), MAX_SNAPSHOT_NODES, MAX_SNAPSHOT_TEXT_CHARS))
    }

    fn close(&mut self) -> EngineResult<()> {
        self.take_failure()?;
        self.attached = None;
        Ok(())
    }

    fn click(&mut self, element_ref: &str) -> EngineResult<()> {
        let plan = self.facts(element_ref).and_then(|facts| InputPlanner::default().plan_click(element_ref, &facts));
        self.drive(plan)
    }

    fn type_text(&mut self, element_ref: &str, text: &str) -> EngineResult<()> {
        let plan = self.facts(element_ref).and_then(|facts| InputPlanner::default().plan_type(element_ref, text, &facts));
        self.drive(plan)
    }

    fn press_key(&mut self, key: &str) -> EngineResult<()> {
        let plan = if self.attached.is_some() { InputPlanner::default().plan_key(key) } else { Err(EngineError::StaleTarget) };
        self.drive(plan)
    }

    fn release_input(&mut self) -> EngineResult<()> {
        let held = self.held.release_all();
        let mut log = self.log.lock().unwrap();
        log.push("release_input".into());
        log.extend(held.iter().map(|s| format!("{s:?}")));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(window: &str, pid: u32) -> WindowIdentity {
        WindowIdentity { window_id: window.into(), process_id: pid, process_creation_time: 10 }
    }
    fn window(window: &str, pid: u32, elevated: bool) -> WindowInfo {
        WindowInfo { identity: identity(window, pid), title: format!("title {window}"), process_name: String::new(), visible: true, elevated, display_id: None }
    }
    fn node(n: u32, name: &str, pw: bool) -> RawNode {
        RawNode { element_ref: format!("e{n}"), role: "edit".into(), name: name.into(), value: None, is_password: pw }
    }
    fn engine() -> FakeEngine {
        FakeEngine::new(
            99,
            vec![window("w1", 1, false), window("own", 99, false), window("adm", 2, true)],
            vec![node(1, "Name", false), node(2, "Password", true), node(3, "OK", false)],
        )
    }

    #[test]
    fn lists_without_own_window() {
        let ids: Vec<String> = engine().list_windows().unwrap().into_iter().map(|w| w.identity.window_id).collect();
        assert_eq!(ids, ["w1", "adm"]);
    }

    #[test]
    fn attach_then_snapshot_skips_password() {
        let mut e = engine();
        e.attach(&identity("w1", 1)).unwrap();
        let refs: Vec<String> = e.snapshot().unwrap().nodes.into_iter().map(|n| n.element_ref).collect();
        assert_eq!(refs, ["e1", "e3"]);
    }

    #[test]
    fn attach_refuses_changed_process() {
        assert_eq!(engine().attach(&identity("w1", 5)).unwrap_err(), EngineError::StaleTarget);
    }

    #[test]
    fn attach_refuses_elevated_window() {
        assert_eq!(engine().attach(&identity("adm", 2)).unwrap_err(), EngineError::ElevatedWindow);
    }

    #[test]
    fn snapshot_needs_attach() {
        assert_eq!(engine().snapshot().unwrap_err(), EngineError::StaleTarget);
    }

    #[test]
    fn close_detaches_and_is_repeatable() {
        let mut e = engine();
        e.attach(&identity("w1", 1)).unwrap();
        e.close().unwrap();
        assert!(e.attached().is_none());
        assert_eq!(e.close(), Ok(()));
    }

    #[test]
    fn injected_failures_hit_once() {
        let table = [(Failure::Unavailable, EngineError::NativeUnavailable), (Failure::StaleTarget, EngineError::StaleTarget)];
        for (failure, want) in table {
            let mut e = engine();
            e.inject(failure);
            assert_eq!(e.attach(&identity("w1", 1)).unwrap_err(), want);
            assert!(e.attach(&identity("w1", 1)).is_ok());
        }
    }

    #[test]
    fn unavailable_fails_listing() {
        let mut e = engine();
        e.inject(Failure::Unavailable);
        assert_eq!(e.list_windows().unwrap_err(), EngineError::NativeUnavailable);
    }

    fn drive_engine(patterns: bool) -> FakeEngine {
        let mut tree = vec![node(1, "Name", false), node(2, "Password", true)];
        tree[0].value = Some("old".into());
        let mut e = FakeEngine::new(99, vec![window("w1", 1, false)], tree);
        e.patterns = patterns;
        e.attach(&identity("w1", 1)).unwrap();
        e
    }
    fn steps(e: &FakeEngine) -> Vec<String> {
        e.log().lock().unwrap().clone()
    }

    #[test]
    fn click_uses_the_pattern_when_there_is_one_and_the_coordinate_click_otherwise() {
        let mut with = drive_engine(true);
        with.click("e1").unwrap();
        assert_eq!(steps(&with), ["UiaInvoke { element_ref: \"e1\" }"]);
        let mut without = drive_engine(false);
        without.click("e1").unwrap();
        assert_eq!(steps(&without).len(), 5);
        assert!(steps(&without)[4].contains("MouseUp"));
    }

    #[test]
    fn type_into_a_password_field_does_no_input() {
        let mut e = drive_engine(true);
        assert_eq!(e.type_text("e2", "x").unwrap_err(), EngineError::PasswordField);
        assert!(steps(&e).is_empty());
    }

    #[test]
    fn type_records_the_length_and_never_the_text() {
        let mut e = drive_engine(true);
        e.type_text("e1", "ab").unwrap();
        let log = steps(&e);
        assert!(log.iter().any(|s| s.contains("UnicodeDown(97)")));
        assert!(!log.join(" ").contains("\"ab\""));
    }

    #[test]
    fn drive_needs_an_attached_window_and_a_known_element() {
        let mut e = engine();
        assert_eq!(e.press_key("Enter").unwrap_err(), EngineError::StaleTarget);
        e.attach(&identity("w1", 1)).unwrap();
        assert_eq!(e.click("e9").unwrap_err(), EngineError::StaleElement);
        assert_eq!(e.press_key("Ctrl+Nope").unwrap_err(), EngineError::NotActionable);
    }

    #[test]
    fn scripted_drive_faults_hit_once() {
        let mut e = drive_engine(false);
        e.inject_drive(DriveFault::DispatchFails);
        assert!(e.press_key("Enter").unwrap_err().is_uncertain());
        assert!(e.press_key("Enter").is_ok());
        e.inject_drive(DriveFault::SecureInput);
        assert_eq!(e.press_key("Enter").unwrap_err(), EngineError::SecureInput);
        assert!(e.press_key("Enter").is_ok());
    }

    #[test]
    fn release_input_is_repeatable() {
        let mut e = drive_engine(false);
        e.release_input().unwrap();
        e.release_input().unwrap();
        assert_eq!(steps(&e), ["release_input", "release_input"]);
    }
}
