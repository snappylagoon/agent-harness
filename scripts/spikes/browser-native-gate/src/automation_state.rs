//! Browser-specific native authority reducer, exercised before the relay ABI is activated.
//! Bind -> document -> snapshot -> reserve -> dispatch -> finish; revoke is terminal.
//! Navigation invalidates refs and callbacks; a dispatched mutation is never replayed.
use std::collections::{BTreeMap, BTreeSet};
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Denied {
    Invalid,
    Revoked,
    Expired,
    StalePage,
    StaleSnapshot,
    StaleElement,
    Busy,
    Replay,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RevokeReason {
    Overlay,
    Takeover,
    Closed,
    Cancelled,
    Rebound,
}
#[derive(Clone, Debug, PartialEq, Eq)]
enum Lease {
    Granted,
    Revoked(RevokeReason),
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Document {
    epoch: u64,
    id: String,
    frame: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
enum Page {
    Waiting { epoch: u64 },
    Ready(Document),
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Element {
    backend_id: i64,
    document: String,
    frame: String,
}
#[derive(Clone, Debug, PartialEq, Eq)]
enum Snapshot {
    Absent,
    Captured {
        id: String,
        refs: BTreeMap<String, Element>,
    },
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Reserved,
    InputDispatched,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Ticket {
    action_id: String,
    document: Document,
    element: Option<Element>,
    phase: Phase,
}
#[derive(Clone, Debug, PartialEq, Eq)]
enum Operation {
    Idle,
    InFlight(Ticket),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Interrupted {
    NoMutation,
    CancelledBeforeDispatch,
    MutationOutcomeUnknown,
}
struct Guard {
    // Exact canonical trusted identity is sealed by the future private claim owner;
    // this reducer neither parses wire requests nor mints grants/capabilities.
    binding: String,
    controller_epoch: u64,
    expires_ms: u64,
    lease: Lease,
    page: Page,
    snapshot: Snapshot,
    operation: Operation,
    consumed: BTreeSet<String>,
}
impl Guard {
    fn new(binding: String, controller_epoch: u64, expires_ms: u64) -> Result<Self, Denied> {
        if binding.is_empty()
            || binding.len() > 16384
            || controller_epoch == 0
            || controller_epoch > MAX_SAFE_INTEGER
            || expires_ms > MAX_SAFE_INTEGER
        {
            return Err(Denied::Invalid);
        }
        Ok(Self {
            binding,
            controller_epoch,
            expires_ms,
            lease: Lease::Granted,
            page: Page::Waiting { epoch: 0 },
            snapshot: Snapshot::Absent,
            operation: Operation::Idle,
            consumed: BTreeSet::new(),
        })
    }
    fn authority(&self, binding: &str, controller_epoch: u64, now_ms: u64) -> Result<(), Denied> {
        if self.lease != Lease::Granted
            || binding != self.binding
            || controller_epoch != self.controller_epoch
        {
            return Err(Denied::Revoked);
        }
        if now_ms >= self.expires_ms {
            return Err(Denied::Expired);
        }
        Ok(())
    }
    fn interrupt(&mut self) -> Interrupted {
        match std::mem::replace(&mut self.operation, Operation::Idle) {
            Operation::Idle => Interrupted::NoMutation,
            Operation::InFlight(ticket) => match ticket.phase {
                Phase::Reserved => Interrupted::CancelledBeforeDispatch,
                Phase::InputDispatched => Interrupted::MutationOutcomeUnknown,
            },
        }
    }
    fn revoke(&mut self, reason: RevokeReason) -> Interrupted {
        let outcome = self.interrupt();
        self.lease = Lease::Revoked(reason);
        self.snapshot = Snapshot::Absent;
        outcome
    }
    fn navigation_started(&mut self) -> Result<Interrupted, Denied> {
        if self.lease != Lease::Granted {
            return Err(Denied::Revoked);
        }
        let epoch = match &self.page {
            Page::Waiting { epoch } | Page::Ready(Document { epoch, .. }) => *epoch,
        };
        if epoch >= MAX_SAFE_INTEGER {
            self.revoke(RevokeReason::Rebound);
            return Err(Denied::Invalid);
        }
        let interrupted = self.interrupt();
        self.page = Page::Waiting { epoch: epoch + 1 };
        self.snapshot = Snapshot::Absent;
        Ok(interrupted)
    }
    fn document_ready(&mut self, epoch: u64, id: String, frame: String) -> Result<(), Denied> {
        if self.lease != Lease::Granted {
            return Err(Denied::Revoked);
        }
        if !matches!(self.page,Page::Waiting{epoch:pending} if pending==epoch)
            || id.is_empty()
            || frame.is_empty()
        {
            return Err(Denied::StalePage);
        }
        self.page = Page::Ready(Document { epoch, id, frame });
        Ok(())
    }
    fn snapshot(
        &mut self,
        epoch: u64,
        document: &str,
        id: String,
        refs: BTreeMap<String, Element>,
    ) -> Result<(), Denied> {
        if self.lease != Lease::Granted {
            return Err(Denied::Revoked);
        }
        let Page::Ready(current) = &self.page else {
            return Err(Denied::StalePage);
        };
        if current.epoch != epoch || current.id != document {
            return Err(Denied::StalePage);
        }
        if !matches!(self.operation, Operation::Idle) {
            return Err(Denied::Busy);
        }
        if id.is_empty()
            || refs.len() > 500
            || refs.iter().any(|(key, value)| {
                key.is_empty()
                    || value.backend_id <= 0
                    || value.document != current.id
                    || value.frame != current.frame
            })
        {
            return Err(Denied::Invalid);
        }
        self.snapshot = Snapshot::Captured { id, refs };
        Ok(())
    }
    fn reserve(
        &mut self,
        binding: &str,
        controller_epoch: u64,
        now_ms: u64,
        action_id: &str,
        epoch: u64,
        document: &str,
        snapshot: &str,
        element_ref: &str,
    ) -> Result<Ticket, Denied> {
        self.authority(binding, controller_epoch, now_ms)?;
        if !matches!(self.operation, Operation::Idle) {
            return Err(Denied::Busy);
        }
        if self.consumed.contains(action_id) {
            return Err(Denied::Replay);
        }
        // A bounded lease cannot acquire an unbounded replay cache.
        if action_id.is_empty() || action_id.len() > 128 || self.consumed.len() >= 256 {
            return Err(Denied::Invalid);
        }
        let Page::Ready(current) = &self.page else {
            return Err(Denied::StalePage);
        };
        if current.epoch != epoch || current.id != document {
            return Err(Denied::StalePage);
        }
        let Snapshot::Captured { id, refs } = &self.snapshot else {
            return Err(Denied::StaleSnapshot);
        };
        if id != snapshot {
            return Err(Denied::StaleSnapshot);
        }
        let element = refs.get(element_ref).ok_or(Denied::StaleElement)?.clone();
        let ticket = Ticket {
            action_id: action_id.into(),
            document: current.clone(),
            element: Some(element),
            phase: Phase::Reserved,
        };
        self.consumed.insert(action_id.into());
        self.operation = Operation::InFlight(ticket.clone());
        Ok(ticket)
    }
    fn before_input(
        &mut self,
        binding: &str,
        controller_epoch: u64,
        now_ms: u64,
        ticket: &Ticket,
        current_document: &str,
        current_frame: &str,
        connected_backend_ids: &BTreeSet<i64>,
    ) -> Result<(), Denied> {
        self.authority(binding, controller_epoch, now_ms)?;
        let Page::Ready(document) = &self.page else {
            return Err(Denied::StalePage);
        };
        if document != &ticket.document
            || document.id != current_document
            || document.frame != current_frame
        {
            return Err(Denied::StalePage);
        }
        let Operation::InFlight(active) = &mut self.operation else {
            return Err(Denied::StalePage);
        };
        if active.action_id != ticket.action_id || active.phase != Phase::Reserved {
            return Err(Denied::Replay);
        }
        let element = ticket.element.as_ref().ok_or(Denied::StaleElement)?;
        if element.document != current_document
            || element.frame != current_frame
            || !connected_backend_ids.contains(&element.backend_id)
        {
            return Err(Denied::StaleElement);
        }
        active.phase = Phase::InputDispatched;
        Ok(())
    }
    fn finish(
        &mut self,
        binding: &str,
        controller_epoch: u64,
        now_ms: u64,
        action_id: &str,
    ) -> Result<(), Denied> {
        self.authority(binding, controller_epoch, now_ms)?;
        let Operation::InFlight(active) = &self.operation else {
            return Err(Denied::StalePage);
        };
        if active.action_id != action_id {
            return Err(Denied::StalePage);
        }
        if active.phase != Phase::InputDispatched {
            return Err(Denied::Invalid);
        }
        self.operation = Operation::Idle;
        self.snapshot = Snapshot::Absent;
        Ok(())
    }
    fn refuse_before_dispatch(&mut self, action_id: &str) -> Result<(), Denied> {
        let Operation::InFlight(active) = &self.operation else {
            return Err(Denied::StalePage);
        };
        if active.action_id != action_id || active.phase != Phase::Reserved {
            return Err(Denied::Replay);
        }
        self.operation = Operation::Idle;
        self.snapshot = Snapshot::Absent;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn ready() -> Guard {
        let mut guard = Guard::new("tenant/session/pane/instance/grant".into(), 1, 1000).unwrap();
        guard.navigation_started().unwrap();
        guard
            .document_ready(1, "document".into(), "main-frame".into())
            .unwrap();
        guard
            .snapshot(
                1,
                "document",
                "snapshot".into(),
                BTreeMap::from([(
                    "opaque-ref".into(),
                    Element {
                        backend_id: 17,
                        document: "document".into(),
                        frame: "main-frame".into(),
                    },
                )]),
            )
            .unwrap();
        guard
    }
    fn reserve(guard: &mut Guard) -> Ticket {
        guard
            .reserve(
                "tenant/session/pane/instance/grant",
                1,
                100,
                "action",
                1,
                "document",
                "snapshot",
                "opaque-ref",
            )
            .unwrap()
    }
    #[test]
    fn exact_identity_generation_and_expiry_are_checked_before_reservation() {
        for (binding, generation, now, expected) in [
            ("other-tenant", 1, 100, Denied::Revoked),
            (
                "tenant/session/pane/instance/grant",
                2,
                100,
                Denied::Revoked,
            ),
            (
                "tenant/session/pane/instance/grant",
                1,
                1000,
                Denied::Expired,
            ),
        ] {
            let mut guard = ready();
            assert_eq!(
                guard.reserve(
                    binding,
                    generation,
                    now,
                    "action",
                    1,
                    "document",
                    "snapshot",
                    "opaque-ref"
                ),
                Err(expected)
            );
            assert_eq!(guard.operation, Operation::Idle);
        }
    }
    #[test]
    fn stale_snapshot_or_document_never_reserves_input() {
        for (epoch, document, snapshot, reference, expected) in [
            (2, "document", "snapshot", "opaque-ref", Denied::StalePage),
            (
                1,
                "other-document",
                "snapshot",
                "opaque-ref",
                Denied::StalePage,
            ),
            (
                1,
                "document",
                "old-snapshot",
                "opaque-ref",
                Denied::StaleSnapshot,
            ),
            (
                1,
                "document",
                "snapshot",
                "made-up-ref",
                Denied::StaleElement,
            ),
        ] {
            let mut guard = ready();
            assert_eq!(
                guard.reserve(
                    "tenant/session/pane/instance/grant",
                    1,
                    100,
                    "action",
                    epoch,
                    document,
                    snapshot,
                    reference
                ),
                Err(expected)
            );
        }
    }
    #[test]
    fn detached_or_replaced_original_backend_identity_cannot_rebind_by_name() {
        for connected in [BTreeSet::new(), BTreeSet::from([18])] {
            let mut guard = ready();
            let ticket = reserve(&mut guard);
            assert_eq!(
                guard.before_input(
                    "tenant/session/pane/instance/grant",
                    1,
                    101,
                    &ticket,
                    "document",
                    "main-frame",
                    &connected
                ),
                Err(Denied::StaleElement)
            );
        }
    }
    #[test]
    fn native_revalidation_rejects_another_frame_before_input() {
        let mut guard = ready();
        let ticket = reserve(&mut guard);
        assert_eq!(
            guard.before_input(
                "tenant/session/pane/instance/grant",
                1,
                101,
                &ticket,
                "document",
                "another-frame",
                &BTreeSet::from([17])
            ),
            Err(Denied::StalePage)
        );
    }
    #[test]
    fn one_mutation_owner_and_consumed_action_prevent_blind_replay() {
        let mut guard = ready();
        let ticket = reserve(&mut guard);
        assert_eq!(
            guard.reserve(
                "tenant/session/pane/instance/grant",
                1,
                100,
                "second",
                1,
                "document",
                "snapshot",
                "opaque-ref"
            ),
            Err(Denied::Busy)
        );
        guard
            .before_input(
                "tenant/session/pane/instance/grant",
                1,
                101,
                &ticket,
                "document",
                "main-frame",
                &BTreeSet::from([17]),
            )
            .unwrap();
        assert_eq!(
            guard.before_input(
                "tenant/session/pane/instance/grant",
                1,
                101,
                &ticket,
                "document",
                "main-frame",
                &BTreeSet::from([17])
            ),
            Err(Denied::Replay)
        );
        guard
            .finish("tenant/session/pane/instance/grant", 1, 102, "action")
            .unwrap();
        assert_eq!(
            guard.reserve(
                "tenant/session/pane/instance/grant",
                1,
                103,
                "action",
                1,
                "document",
                "snapshot",
                "opaque-ref"
            ),
            Err(Denied::Replay)
        );
    }
    #[test]
    fn overlay_takeover_close_cancel_and_rebind_are_terminal_authority_revocations() {
        for reason in [
            RevokeReason::Overlay,
            RevokeReason::Takeover,
            RevokeReason::Closed,
            RevokeReason::Cancelled,
            RevokeReason::Rebound,
        ] {
            let mut guard = ready();
            reserve(&mut guard);
            assert_eq!(guard.revoke(reason), Interrupted::CancelledBeforeDispatch);
            assert_eq!(
                guard.authority("tenant/session/pane/instance/grant", 1, 101),
                Err(Denied::Revoked)
            );
        }
    }
    #[test]
    fn cancel_after_native_dispatch_is_uncertain_and_late_result_is_fenced() {
        let mut guard = ready();
        let ticket = reserve(&mut guard);
        guard
            .before_input(
                "tenant/session/pane/instance/grant",
                1,
                101,
                &ticket,
                "document",
                "main-frame",
                &BTreeSet::from([17]),
            )
            .unwrap();
        assert_eq!(
            guard.revoke(RevokeReason::Cancelled),
            Interrupted::MutationOutcomeUnknown
        );
        assert_eq!(
            guard.finish("tenant/session/pane/instance/grant", 1, 102, "action"),
            Err(Denied::Revoked)
        );
    }
    #[test]
    fn reserved_action_cannot_claim_completion_and_refusal_requires_fresh_snapshot() {
        let mut guard = ready();
        let ticket = reserve(&mut guard);
        assert_eq!(
            guard.finish("tenant/session/pane/instance/grant", 1, 101, "action"),
            Err(Denied::Invalid)
        );
        assert_eq!(
            guard.before_input(
                "tenant/session/pane/instance/grant",
                1,
                101,
                &ticket,
                "document",
                "main-frame",
                &BTreeSet::new()
            ),
            Err(Denied::StaleElement)
        );
        guard.refuse_before_dispatch("action").unwrap();
        assert_eq!(
            guard.reserve(
                "tenant/session/pane/instance/grant",
                1,
                102,
                "new-action",
                1,
                "document",
                "snapshot",
                "opaque-ref"
            ),
            Err(Denied::StaleSnapshot)
        );
    }
    #[test]
    fn safe_integer_epoch_ceiling_fails_closed_instead_of_wrapping() {
        assert!(matches!(
            Guard::new("bound".into(), MAX_SAFE_INTEGER + 1, 1000),
            Err(Denied::Invalid)
        ));
        let mut guard = ready();
        guard.page = Page::Waiting {
            epoch: MAX_SAFE_INTEGER,
        };
        assert_eq!(guard.navigation_started(), Err(Denied::Invalid));
        assert_eq!(guard.lease, Lease::Revoked(RevokeReason::Rebound));
    }
    #[test]
    fn navigation_invalidates_current_snapshot_and_pending_callback_without_reviving_old_document()
    {
        let mut guard = ready();
        let ticket = reserve(&mut guard);
        assert_eq!(
            guard.navigation_started().unwrap(),
            Interrupted::CancelledBeforeDispatch
        );
        assert_eq!(
            guard.document_ready(1, "document".into(), "main-frame".into()),
            Err(Denied::StalePage)
        );
        assert_eq!(
            guard.before_input(
                "tenant/session/pane/instance/grant",
                1,
                101,
                &ticket,
                "document",
                "main-frame",
                &BTreeSet::from([17])
            ),
            Err(Denied::StalePage)
        );
    }
}
