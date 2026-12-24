//! Restart guard for the managed host (owner + engine).
//! The shell restarts a dead host with a backoff. After too many exits inside one
//! rolling window it gives up. The type is pure: the caller passes the time.

use std::{collections::VecDeque, time::{Duration, Instant}};

/// Delay before restart attempt 1, 2, 3 and 4. Later attempts reuse the last delay.
pub(crate) const BACKOFF_SECS: [u64; 4] = [1, 2, 4, 8];
/// Restarts allowed inside one window. The next exit gives up.
pub(crate) const MAX_RESTARTS: usize = 5;
/// The rolling window.
pub(crate) const WINDOW: Duration = Duration::from_secs(120);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Decision {
    Restart { after: Duration },
    GiveUp,
}

#[derive(Default)]
pub(crate) struct RestartGuard {
    restarts: VecDeque<Instant>,
}

impl RestartGuard {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// The host exited at `now`. Decide whether to restart it.
    pub(crate) fn on_exit(&mut self, now: Instant) -> Decision {
        while let Some(first) = self.restarts.front() {
            if now.saturating_duration_since(*first) >= WINDOW {
                self.restarts.pop_front();
            } else {
                break;
            }
        }
        if self.restarts.len() >= MAX_RESTARTS {
            return Decision::GiveUp;
        }
        let index = self.restarts.len().min(BACKOFF_SECS.len() - 1);
        self.restarts.push_back(now);
        Decision::Restart {
            after: Duration::from_secs(BACKOFF_SECS[index]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn restart(secs: u64) -> Decision {
        Decision::Restart { after: Duration::from_secs(secs) }
    }

    #[test]
    fn delays_grow_then_the_sixth_exit_gives_up() {
        let start = Instant::now();
        let mut guard = RestartGuard::new();
        let seen: Vec<Decision> = (0..6)
            .map(|n| guard.on_exit(start + Duration::from_secs(n * 10)))
            .collect();
        assert_eq!(
            seen,
            vec![restart(1), restart(2), restart(4), restart(8), restart(8), Decision::GiveUp]
        );
    }

    #[test]
    fn an_exit_after_the_window_starts_again_at_one_second() {
        let start = Instant::now();
        let mut guard = RestartGuard::new();
        for n in 0..5 {
            guard.on_exit(start + Duration::from_secs(n));
        }
        assert_eq!(guard.on_exit(start + Duration::from_secs(5)), Decision::GiveUp);
        assert_eq!(guard.on_exit(start + Duration::from_secs(4) + WINDOW), restart(1));
    }

    #[test]
    fn exits_spread_over_more_than_the_window_never_give_up() {
        let start = Instant::now();
        let mut guard = RestartGuard::new();
        for n in 0..50 {
            let decision = guard.on_exit(start + Duration::from_secs(n * 40));
            assert_ne!(decision, Decision::GiveUp, "exit {n}");
        }
    }
}
