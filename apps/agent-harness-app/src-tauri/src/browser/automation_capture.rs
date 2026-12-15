//! Native PNG ownership and exact cleanup debt, independent of page disposal.
use super::{automation_contract::Request, automation_relay::BrowserRelay};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Condvar, Mutex, OnceLock},
    time::Instant,
};

enum Phase {
    HeldPrivate,
    HeldPublishing,
    Released,
    Releasing,
}
struct Entry {
    phase: Phase,
    bytes: usize,
    receipt: Value,
}
#[derive(Default)]
struct State {
    next: u64,
    entries: BTreeMap<u64, Entry>,
}
#[derive(Default)]
struct Custody {
    state: Mutex<State>,
    changed: Condvar,
}
fn custody() -> Arc<Custody> {
    static OWNER: OnceLock<Arc<Custody>> = OnceLock::new();
    OWNER.get_or_init(|| Arc::new(Custody::default())).clone()
}
pub(super) struct CaptureBytes {
    owner: Arc<Custody>,
    id: u64,
    bytes: Vec<u8>,
}
impl Custody {
    fn retain(self: &Arc<Self>, receipt: Value, bytes: Vec<u8>) -> Result<CaptureBytes, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Native capture custody unavailable")?;
        if bytes.len() > super::automation_relay::CAPTURE_MAX_BYTES
            || state.entries.len() >= 32
            || state.entries.values().map(|e| e.bytes).sum::<usize>() + bytes.len()
                > 64 * 1024 * 1024
        {
            return Err("Native capture custody limit".into());
        }
        state.next = state
            .next
            .checked_add(1)
            .ok_or("Native capture identity exhausted")?;
        let id = state.next;
        state.entries.insert(
            id,
            Entry {
                phase: Phase::HeldPrivate,
                bytes: bytes.len(),
                receipt,
            },
        );
        Ok(CaptureBytes {
            owner: self.clone(),
            id,
            bytes,
        })
    }
    fn acknowledge(
        &self,
        id: u64,
        relay: &dyn BrowserRelay,
        deadline: Instant,
    ) -> Result<(), String> {
        if Instant::now() >= deadline {
            return Err("Native capture cleanup deadline expired".into());
        }
        let receipt = loop {
            if Instant::now() >= deadline {
                return Err("Native capture cleanup deadline expired".into());
            }
            let mut state = self
                .state
                .lock()
                .map_err(|_| "Native capture custody unavailable")?;
            match state.entries.get_mut(&id) {
                None => return Ok(()),
                Some(e) if matches!(e.phase, Phase::Released) => {
                    e.phase = Phase::Releasing;
                    break e.receipt.clone();
                }
                Some(e) if matches!(e.phase, Phase::Releasing) => {
                    let (_state, timeout) = self
                        .changed
                        .wait_timeout(state, deadline.saturating_duration_since(Instant::now()))
                        .map_err(|_| "Native capture custody unavailable")?;
                    if timeout.timed_out() {
                        return Err("Native capture release pending".into());
                    }
                }
                _ => return Err("Native PNG buffer still retained".into()),
            }
        };
        // Reserve one transport owner. Unknown completion can retry only this
        // idempotent native release, never PNG upload or browser effects.
        let result = relay.release(&receipt, deadline);
        let mut state = self
            .state
            .lock()
            .map_err(|_| "Native capture custody unavailable")?;
        if result.is_ok() {
            state.entries.remove(&id);
        } else if let Some(e) = state.entries.get_mut(&id) {
            e.phase = Phase::Released;
        }
        self.changed.notify_all();
        result?;
        Ok(())
    }
    fn drain(&self, relay: Option<&dyn BrowserRelay>, deadline: Instant) -> usize {
        let mut attempted = BTreeSet::new();
        loop {
            let pending = match self.state.lock() {
                Ok(state) => {
                    if state.entries.is_empty() {
                        return 0;
                    }
                    state
                        .entries
                        .iter()
                        .filter(|(id, e)| {
                            matches!(e.phase, Phase::Released) && !attempted.contains(*id)
                        })
                        .map(|(id, _)| *id)
                        .collect::<Vec<_>>()
                }
                Err(_) => return 1,
            };
            for id in pending {
                attempted.insert(id);
                if let Some(relay) = relay {
                    let _ = self.acknowledge(id, relay, deadline);
                }
            }
            let state = match self.state.lock() {
                Ok(s) => s,
                Err(_) => return 1,
            };
            if state.entries.is_empty() {
                return 0;
            }
            if Instant::now() >= deadline {
                return state.entries.len();
            }
            // A buffer may have dropped between the preceding scan and lock.
            if state
                .entries
                .iter()
                .any(|(id, e)| matches!(e.phase, Phase::Released) && !attempted.contains(id))
            {
                continue;
            }
            let waited = self
                .changed
                .wait_timeout(state, deadline.saturating_duration_since(Instant::now()));
            if let Ok((state, timeout)) = waited {
                if timeout.timed_out() {
                    return state.entries.len();
                }
            } else {
                return 1;
            }
        }
    }
}
impl CaptureBytes {
    pub(super) fn retain(
        request: &Request,
        artifact: &str,
        bytes: Vec<u8>,
    ) -> Result<Self, String> {
        custody().retain(json!({"identity":request.identity,"action_id":request.action_id,"artifact_id":artifact,"kind":"released"}),bytes)
    }
    pub(super) fn bytes(&self) -> &[u8] {
        &self.bytes
    }
    pub(super) fn publishing(&self) -> Result<(), String> {
        let mut state = self
            .owner
            .state
            .lock()
            .map_err(|_| "Native capture custody unavailable")?;
        let entry = state
            .entries
            .get_mut(&self.id)
            .ok_or("Native capture missing")?;
        if !matches!(entry.phase, Phase::HeldPrivate) {
            return Err("Native capture already published".into());
        }
        // A failed receipt transport can have committed remotely, so retain
        // cleanup debt before starting that transport, not after its response.
        entry.phase = Phase::HeldPublishing;
        Ok(())
    }
    pub(super) fn release(self, relay: &dyn BrowserRelay, deadline: Instant) -> Result<(), String> {
        let owner = self.owner.clone();
        let id = self.id;
        drop(self);
        owner.acknowledge(id, relay, deadline)
    }
    #[cfg(debug_assertions)]
    #[allow(dead_code)]
    pub(super) fn fixture_bytes(mut self) -> Vec<u8> {
        std::mem::take(&mut self.bytes)
    }
}
impl Drop for CaptureBytes {
    fn drop(&mut self) {
        // Free the actual allocation before making release eligible.
        drop(std::mem::take(&mut self.bytes));
        if let Ok(mut state) = self.owner.state.lock() {
            match state.entries.get_mut(&self.id) {
                Some(e) if matches!(e.phase, Phase::HeldPublishing) => {
                    e.phase = Phase::Released;
                    e.bytes = 0;
                }
                _ => {
                    state.entries.remove(&self.id);
                }
            }
            self.owner.changed.notify_all();
        }
    }
}
pub(super) fn drain(deadline: Instant) -> usize {
    let owner = custody();
    let relay = super::automation_relay::relay().ok();
    owner.drain(relay.as_deref(), deadline)
}

#[cfg(test)]
mod tests {
    use super::super::automation_contract::Reference;
    use super::*;
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        time::Duration,
    };
    struct Relay {
        calls: AtomicUsize,
        accept: bool,
        block: Option<(
            std::sync::mpsc::SyncSender<()>,
            Mutex<std::sync::mpsc::Receiver<()>>,
        )>,
    }
    impl BrowserRelay for Relay {
        fn reference(&self, _: Instant) -> Result<Option<Reference>, String> {
            unreachable!()
        }
        fn assert(&self, _: &Reference, _: Instant) -> Result<bool, String> {
            unreachable!()
        }
        fn claim(&self, _: &Reference, _: &str, _: Instant) -> Result<Option<Value>, String> {
            unreachable!()
        }
        fn receipt(&self, _: &Value, _: Instant) -> Result<(), String> {
            unreachable!()
        }
        fn capture(
            &self,
            _: &Reference,
            _: &str,
            _: &str,
            _: &[u8],
            _: Instant,
        ) -> Result<(), String> {
            unreachable!()
        }
        fn digest_png(&self, _: &[u8], _: Instant) -> Result<String, String> {
            unreachable!()
        }
        fn release(&self, r: &Value, _: Instant) -> Result<(), String> {
            assert_eq!(r["artifact_id"], "owned");
            self.calls.fetch_add(1, Ordering::SeqCst);
            if let Some((entered, finish)) = &self.block {
                let _ = entered.try_send(());
                finish
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(2))
                    .map_err(|_| "Blocked release deadline")?;
            }
            if self.accept {
                Ok(())
            } else {
                Err("transport uncertainty".into())
            }
        }
    }
    #[test]
    fn capture_release_waits_for_actual_buffer_drop_and_keeps_failed_ack_as_cleanup_debt() {
        let owner = Arc::new(Custody::default());
        let relay = Relay {
            calls: AtomicUsize::new(0),
            accept: false,
            block: None,
        };
        let bytes = owner
            .retain(json!({"artifact_id":"owned"}), vec![1, 2, 3])
            .unwrap();
        bytes.publishing().unwrap();
        assert_eq!(
            owner.drain(Some(&relay), Instant::now() + Duration::from_millis(5)),
            1
        );
        assert_eq!(relay.calls.load(Ordering::SeqCst), 0);
        assert!(bytes
            .release(&relay, Instant::now() + Duration::from_secs(1))
            .is_err());
        let confirmed = Relay {
            calls: AtomicUsize::new(0),
            accept: true,
            block: None,
        };
        assert_eq!(
            owner.drain(Some(&confirmed), Instant::now() + Duration::from_secs(1)),
            0
        );
        assert_eq!(confirmed.calls.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn unpublished_capture_drop_has_no_host_release_and_explicit_empty_drain_succeeds() {
        let owner = Arc::new(Custody::default());
        let bytes = owner
            .retain(json!({"artifact_id":"owned"}), vec![1])
            .unwrap();
        drop(bytes);
        assert_eq!(owner.drain(None, Instant::now()), 0);
    }
    #[test]
    fn shutdown_waits_for_publication_owner_to_drop_and_then_acknowledges_exact_release() {
        let owner = Arc::new(Custody::default());
        let bytes = owner
            .retain(json!({"artifact_id":"owned"}), vec![1])
            .unwrap();
        bytes.publishing().unwrap();
        let pending = owner.clone();
        let relay = Arc::new(Relay {
            calls: AtomicUsize::new(0),
            accept: true,
            block: None,
        });
        let callback = relay.clone();
        let waiter = std::thread::spawn(move || {
            pending.drain(
                Some(callback.as_ref()),
                Instant::now() + Duration::from_secs(2),
            )
        });
        drop(bytes);
        assert_eq!(waiter.join().unwrap(), 0);
        assert_eq!(relay.calls.load(Ordering::SeqCst), 1);
        assert_eq!(owner.drain(Some(relay.as_ref()), Instant::now()), 0);
        assert_eq!(relay.calls.load(Ordering::SeqCst), 1);
    }
    #[test]
    fn publisher_and_shutdown_share_one_in_flight_release_transport() {
        let owner = Arc::new(Custody::default());
        let bytes = owner
            .retain(json!({"artifact_id":"owned"}), vec![1])
            .unwrap();
        bytes.publishing().unwrap();
        let (entered, observed) = std::sync::mpsc::sync_channel(1);
        let (finish, completion) = std::sync::mpsc::sync_channel(1);
        let relay = Arc::new(Relay {
            calls: AtomicUsize::new(0),
            accept: true,
            block: Some((entered, Mutex::new(completion))),
        });
        let publisher = relay.clone();
        let sending = std::thread::spawn(move || {
            bytes.release(publisher.as_ref(), Instant::now() + Duration::from_secs(2))
        });
        observed.recv_timeout(Duration::from_secs(1)).unwrap();
        assert_eq!(
            owner.drain(
                Some(relay.as_ref()),
                Instant::now() + Duration::from_millis(10)
            ),
            1
        );
        assert_eq!(relay.calls.load(Ordering::SeqCst), 1);
        finish.send(()).unwrap();
        sending.join().unwrap().unwrap();
        assert_eq!(owner.drain(Some(relay.as_ref()), Instant::now()), 0);
        assert_eq!(relay.calls.load(Ordering::SeqCst), 1);
    }
}
