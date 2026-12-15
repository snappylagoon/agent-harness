//! Pure operation state machine.
//!
//! | state      | event          | next / outcome                                              |
//! |------------|----------------|-------------------------------------------------------------|
//! | Reserved   | Dispatch       | Dispatched, NoChange                                        |
//! | Reserved   | Cancel         | Done, refused cancelled_before_dispatch                     |
//! | Reserved   | StaleRef       | Done, refused stale_element                                 |
//! | Reserved   | Navigated      | Done, refused stale_page                                    |
//! | Reserved   | Expired        | Done, refused expired                                       |
//! | Reserved   | LeaseRevoked   | Done, refused lease_revoked                                 |
//! | Reserved   | EngineFault    | Done, refused native_unavailable                            |
//! | Dispatched | Complete       | Done, Success                                               |
//! | Dispatched | Cancel/Expired/LeaseRevoked/EngineFault | Done, uncertain mutation_outcome_unknown (read-only + Unavailable: refused native_unavailable); never replayed |
//! | Done       | any            | Done, NoChange (absorbing)                                  |
use super::engine::{code, EngineFault};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Page {
    Loading(u64),
    Ready(u64),
    Revoked,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Visibility {
    Unshown,
    Shown,
    Occluded,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Disposal {
    Open,
    Pending,
    Settled,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    Reserved,
    Dispatched,
    Done,
}

impl Page {
    /// Navigation starts a new document: Ready(n)/Loading(n) -> Loading(n + 1). Revoked is terminal.
    pub fn navigated(self) -> Page {
        match self {
            Page::Loading(n) | Page::Ready(n) => Page::Loading(n + 1),
            Page::Revoked => Page::Revoked,
        }
    }
    pub fn epoch(self) -> Option<u64> {
        match self {
            Page::Ready(n) => Some(n),
            Page::Loading(_) | Page::Revoked => None,
        }
    }
}

/// Snapshot id and element refs; navigation clears it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct RefTable {
    pub snapshot_id: Option<u64>,
    pub refs: HashMap<String, u64>,
}
impl RefTable {
    pub fn clear(&mut self) {
        self.snapshot_id = None;
        self.refs.clear();
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Receipt {
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum OperationEvent {
    Dispatch,
    Complete(Receipt),
    Cancel,
    EngineFault(EngineFault),
    StaleRef,
    Navigated,
    Expired,
    LeaseRevoked,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Refused(&'static str),
    Uncertain(&'static str),
    Success,
    NoChange,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct OperationState {
    pub phase: Phase,
    /// A read-only operation cannot have changed the page once dispatched.
    pub read_only: bool,
}
impl OperationState {
    pub fn reserved(read_only: bool) -> Self {
        Self { phase: Phase::Reserved, read_only }
    }
}

pub(crate) fn step(state: OperationState, event: OperationEvent) -> (OperationState, Outcome) {
    let done = |outcome| (OperationState { phase: Phase::Done, ..state }, outcome);
    match state.phase {
        Phase::Done => (state, Outcome::NoChange),
        Phase::Reserved => match event {
            OperationEvent::Dispatch => (OperationState { phase: Phase::Dispatched, ..state }, Outcome::NoChange),
            OperationEvent::Complete(_) => (state, Outcome::NoChange),
            OperationEvent::Cancel => done(Outcome::Refused(code::CANCELLED_BEFORE_DISPATCH)),
            OperationEvent::StaleRef => done(Outcome::Refused(code::STALE_ELEMENT)),
            OperationEvent::Navigated => done(Outcome::Refused(code::STALE_PAGE)),
            OperationEvent::Expired => done(Outcome::Refused(code::EXPIRED)),
            OperationEvent::LeaseRevoked => done(Outcome::Refused(code::LEASE_REVOKED)),
            OperationEvent::EngineFault(_) => done(Outcome::Refused(code::NATIVE_UNAVAILABLE)),
        },
        Phase::Dispatched => match event {
            OperationEvent::Dispatch | OperationEvent::StaleRef | OperationEvent::Navigated => (state, Outcome::NoChange),
            OperationEvent::Complete(_) => done(Outcome::Success),
            OperationEvent::EngineFault(EngineFault::Unavailable) if state.read_only => done(Outcome::Refused(code::NATIVE_UNAVAILABLE)),
            OperationEvent::Cancel | OperationEvent::Expired | OperationEvent::LeaseRevoked | OperationEvent::EngineFault(_) => {
                done(Outcome::Uncertain(code::MUTATION_OUTCOME_UNKNOWN))
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::driver::EngineCapabilities;

    fn all_events() -> Vec<OperationEvent> {
        vec![
            OperationEvent::Dispatch,
            OperationEvent::Complete(Receipt { body: String::new() }),
            OperationEvent::Cancel,
            OperationEvent::EngineFault(EngineFault::Crashed),
            OperationEvent::StaleRef,
            OperationEvent::Navigated,
            OperationEvent::Expired,
            OperationEvent::LeaseRevoked,
        ]
    }
    fn run(phase: Phase, read_only: bool, e: OperationEvent) -> (Phase, Outcome) {
        let (s, o) = step(OperationState { phase, read_only }, e);
        (s.phase, o)
    }

    #[test]
    fn driver_stale_epoch_refuses_reserved() {
        assert_eq!(run(Phase::Reserved, false, OperationEvent::Navigated), (Phase::Done, Outcome::Refused("stale_page")));
    }
    #[test]
    fn driver_cancel_before_dispatch_refuses() {
        assert_eq!(run(Phase::Reserved, false, OperationEvent::Cancel), (Phase::Done, Outcome::Refused("cancelled_before_dispatch")));
    }
    #[test]
    fn driver_cancel_after_dispatch_is_uncertain() {
        assert_eq!(run(Phase::Dispatched, false, OperationEvent::Cancel), (Phase::Done, Outcome::Uncertain("mutation_outcome_unknown")));
    }
    #[test]
    fn driver_engine_fault_table() {
        let cases = [
            (Phase::Dispatched, false, EngineFault::Crashed, Outcome::Uncertain("mutation_outcome_unknown")),
            (Phase::Dispatched, false, EngineFault::Unavailable, Outcome::Uncertain("mutation_outcome_unknown")),
            (Phase::Dispatched, true, EngineFault::Unavailable, Outcome::Refused("native_unavailable")),
            (Phase::Dispatched, true, EngineFault::Timeout, Outcome::Uncertain("mutation_outcome_unknown")),
            (Phase::Reserved, false, EngineFault::Unavailable, Outcome::Refused("native_unavailable")),
        ];
        for (phase, ro, fault, want) in cases {
            assert_eq!(run(phase, ro, OperationEvent::EngineFault(fault.clone())), (Phase::Done, want), "{phase:?} {fault:?}");
        }
    }
    #[test]
    fn driver_engine_fault_is_never_replayed() {
        use super::super::fake::FakeEngine;
        use super::super::{BrowserEngine, ScriptCall};
        let mut engine = FakeEngine::default();
        engine.fail_next(EngineFault::Crashed);
        let call = ScriptCall { command: "click".into(), args: serde_json::json!({}), deadline: std::time::Instant::now(), observe: None };
        let mut state = OperationState::reserved(false);
        state = step(state, OperationEvent::Dispatch).0;
        let fault = engine.evaluate_script(call).unwrap_err();
        let (state, outcome) = step(state, OperationEvent::EngineFault(fault));
        assert_eq!((state.phase, outcome), (Phase::Done, Outcome::Uncertain("mutation_outcome_unknown")));
        assert_eq!(engine.calls().len(), 1);
    }
    #[test]
    fn driver_stale_ref_refuses_reserved() {
        assert_eq!(run(Phase::Reserved, false, OperationEvent::StaleRef), (Phase::Done, Outcome::Refused("stale_element")));
    }
    #[test]
    fn driver_navigation_clears_refs_and_bumps_epoch() {
        let mut refs = RefTable { snapshot_id: Some(3), refs: HashMap::from([("e1".to_string(), 7)]) };
        let page = Page::Ready(4).navigated();
        refs.clear();
        assert_eq!(page, Page::Loading(5));
        assert_eq!(refs, RefTable::default());
        assert_eq!(Page::Revoked.navigated(), Page::Revoked);
    }
    #[test]
    fn driver_done_is_absorbing() {
        for ro in [false, true] {
            for e in all_events() {
                assert_eq!(run(Phase::Done, ro, e.clone()), (Phase::Done, Outcome::NoChange), "{e:?}");
            }
        }
    }
    #[test]
    fn driver_complete_succeeds_only_when_dispatched() {
        let e = OperationEvent::Complete(Receipt { body: String::new() });
        assert_eq!(run(Phase::Dispatched, false, e.clone()), (Phase::Done, Outcome::Success));
        assert_eq!(run(Phase::Reserved, false, e), (Phase::Reserved, Outcome::NoChange));
    }
    #[test]
    fn driver_expiry_and_revocation_table() {
        let cases = [
            (Phase::Reserved, OperationEvent::Expired, Outcome::Refused("expired")),
            (Phase::Reserved, OperationEvent::LeaseRevoked, Outcome::Refused("lease_revoked")),
            (Phase::Dispatched, OperationEvent::Expired, Outcome::Uncertain("mutation_outcome_unknown")),
            (Phase::Dispatched, OperationEvent::LeaseRevoked, Outcome::Uncertain("mutation_outcome_unknown")),
        ];
        for (phase, e, want) in cases {
            assert_eq!(run(phase, false, e), (Phase::Done, want));
        }
    }
    #[test]
    fn driver_capabilities_default_to_none() {
        let c = EngineCapabilities::default();
        assert!(!(c.trusted_input || c.ax_tree || c.cross_origin_frames || c.network_observe || c.dialogs || c.downloads || c.file_upload || c.screenshot));
    }
}
