//! A scripted engine for tests: a fixed window list and tree, deterministic ids, failure injection.
use super::engine::*;

/// What the next call should do instead of its normal work.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Unavailable,
    StaleTarget,
}

pub(crate) struct FakeEngine {
    own_process_id: u32,
    windows: Vec<WindowInfo>,
    tree: Vec<RawNode>,
    attached: Option<WindowIdentity>,
    failure: Option<Failure>,
}

impl FakeEngine {
    pub(crate) fn new(own_process_id: u32, windows: Vec<WindowInfo>, tree: Vec<RawNode>) -> Self {
        FakeEngine { own_process_id, windows, tree, attached: None, failure: None }
    }

    /// Fail the next call once with this failure.
    pub(crate) fn inject(&mut self, failure: Failure) {
        self.failure = Some(failure);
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
}

impl ComputerEngine for FakeEngine {
    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities { can_observe: true, can_drive: false, can_screenshot: false, reports_elevated: true }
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
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(window: &str, pid: u32) -> WindowIdentity {
        WindowIdentity { window_id: window.into(), process_id: pid, process_creation_time: 10 }
    }
    fn window(window: &str, pid: u32, elevated: bool) -> WindowInfo {
        WindowInfo { identity: identity(window, pid), title: format!("title {window}"), process_name: String::new(), visible: true, elevated }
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
}
