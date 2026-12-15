//! Observation primitives: a pure line diff and the network ledger reducer.
//! Compiled on every platform. Page-derived strings are untrusted: they are bounded here and
//! fenced by the caller.
//!
//! Ledger transitions (`NetworkLedger::apply`):
//!
//! | event                        | condition                    | effect                                   |
//! |------------------------------|------------------------------|------------------------------------------|
//! | `RequestStarted{id,..}`      | id unknown                   | add to pending                           |
//! | `RequestStarted{id,..}`      | id pending or already done   | ignored (duplicate delivery)             |
//! | `RequestFinished{id}`        | id pending                   | remove from pending, remember as done    |
//! | `RequestFinished{id}`        | id unknown or done           | ignored (stale / duplicate)              |
//! | `RequestFailed{id,reason}`   | id pending                   | remove from pending, record failure      |
//! | `RequestFailed{id,reason}`   | id unknown or done           | ignored (stale / duplicate)              |
//! | `PageError{message}`         | message not yet recorded     | record page error                        |
//! | `PageError{message}`         | message already recorded     | ignored (duplicate delivery)             |
//! | `Navigated`                  | any                          | clear pending and done ids; keep failed  |
//! |                              |                              | requests and page errors recorded so far |
//!
//! Events that arrive after `Navigated` belong to the new document. Reported lists are capped at
//! `MAX_OBSERVE_LIST_LEN` entries and every string at `MAX_OBSERVE_STRING_CHARS` UTF-16 units.
use super::engine::*;
use std::collections::{HashMap, HashSet};

/// Lines of `after` that are not matched by a line of `before` (multiset semantics: a line that
/// occurs twice in `after` and once in `before` is reported once). Order of `after` is preserved.
/// The flag is true when more than `max_lines` lines changed.
pub(crate) fn diff_lines(before: &str, after: &str, max_lines: usize) -> (Vec<String>, bool) {
    let mut available: HashMap<&str, usize> = HashMap::new();
    for line in before.lines() {
        *available.entry(line).or_insert(0) += 1;
    }
    let mut changed = Vec::new();
    let mut truncated = false;
    for line in after.lines() {
        if let Some(n) = available.get_mut(line) {
            if *n > 0 {
                *n -= 1;
                continue;
            }
        }
        if changed.len() >= max_lines {
            truncated = true;
            break;
        }
        changed.push(bound_string(line));
    }
    (changed, truncated)
}

/// Truncate to `MAX_OBSERVE_STRING_CHARS` UTF-16 units without splitting a character.
pub(crate) fn bound_string(s: &str) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for c in s.chars() {
        units += c.len_utf16();
        if units > MAX_OBSERVE_STRING_CHARS {
            break;
        }
        out.push(c);
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NetworkEvent {
    RequestStarted { id: String, url: String, method: String },
    RequestFinished { id: String },
    RequestFailed { id: String, reason: String },
    PageError { message: String },
    Navigated,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct NetworkLedger {
    pending: Vec<(String, NetworkRequestFact)>,
    done: HashSet<String>,
    failed: Vec<NetworkFailureFact>,
    page_errors: Vec<String>,
}

impl NetworkLedger {
    pub fn apply(&mut self, event: NetworkEvent) {
        match event {
            NetworkEvent::RequestStarted { id, url, method } => {
                if self.done.contains(&id) || self.pending.iter().any(|(p, _)| *p == id) {
                    return;
                }
                self.pending.push((id, NetworkRequestFact { url: bound_string(&url), method: bound_string(&method) }));
            }
            NetworkEvent::RequestFinished { id } => {
                if self.take_pending(&id).is_some() {
                    self.done.insert(id);
                }
            }
            NetworkEvent::RequestFailed { id, reason } => {
                if let Some(fact) = self.take_pending(&id) {
                    self.done.insert(id);
                    if self.failed.len() < MAX_OBSERVE_LIST_LEN {
                        self.failed.push(NetworkFailureFact { url: fact.url, method: fact.method, reason: bound_string(&reason) });
                    }
                }
            }
            NetworkEvent::PageError { message } => {
                let message = bound_string(&message);
                if self.page_errors.len() < MAX_OBSERVE_LIST_LEN && !self.page_errors.contains(&message) {
                    self.page_errors.push(message);
                }
            }
            NetworkEvent::Navigated => {
                self.pending.clear();
                self.done.clear();
            }
        }
    }

    fn take_pending(&mut self, id: &str) -> Option<NetworkRequestFact> {
        let at = self.pending.iter().position(|(p, _)| p == id)?;
        Some(self.pending.remove(at).1)
    }

    /// `settled_quiet` is true when the caller saw no network event for the settle window.
    /// The report is settled only when quiet and nothing is pending.
    pub fn report(&self, settled_quiet: bool) -> NetworkSettleReport {
        NetworkSettleReport {
            settled: settled_quiet && self.pending.is_empty(),
            pending: self.pending.iter().take(MAX_OBSERVE_LIST_LEN).map(|(_, f)| f.clone()).collect(),
            failed: self.failed.clone(),
            page_errors: self.page_errors.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use NetworkEvent::*;

    fn start(id: &str) -> NetworkEvent {
        RequestStarted { id: id.into(), url: format!("https://x/{id}"), method: "GET".into() }
    }
    fn fin(id: &str) -> NetworkEvent {
        RequestFinished { id: id.into() }
    }
    fn fail(id: &str) -> NetworkEvent {
        RequestFailed { id: id.into(), reason: "net::ERR".into() }
    }
    fn err(m: &str) -> NetworkEvent {
        PageError { message: m.into() }
    }

    #[test]
    fn observe_diff_table() {
        let cases: [(&str, &str, &str, &[&str]); 5] = [
            ("identical", "a\nb", "a\nb", &[]),
            ("added", "a", "a\nb", &["b"]),
            ("changed", "a\nb", "a\nc", &["c"]),
            ("removed_only", "a\nb", "a", &[]),
            ("duplicate_line_multiset", "a", "a\na", &["a"]),
        ];
        for (name, before, after, want) in cases {
            let (got, truncated) = diff_lines(before, after, 10);
            assert_eq!(got, want, "{name}");
            assert!(!truncated, "{name}");
        }
    }

    #[test]
    fn observe_diff_truncates() {
        let (got, truncated) = diff_lines("", "a\nb\nc", 2);
        assert_eq!(got, ["a", "b"]);
        assert!(truncated);
        let (got, truncated) = diff_lines("", "a\nb", 2);
        assert_eq!(got.len(), 2);
        assert!(!truncated);
    }

    #[test]
    fn observe_bound_string_uses_utf16_units() {
        let long = "\u{1F600}".repeat(MAX_OBSERVE_STRING_CHARS);
        assert_eq!(bound_string(&long).encode_utf16().count(), MAX_OBSERVE_STRING_CHARS);
        assert_eq!(bound_string("short"), "short");
    }

    #[test]
    fn observe_ledger_transition_table() {
        // (name, events, quiet, pending, failed, page_errors, settled)
        let cases: Vec<(&str, Vec<NetworkEvent>, bool, usize, usize, usize, bool)> = vec![
            ("start_pending", vec![start("1")], true, 1, 0, 0, false),
            ("start_finish", vec![start("1"), fin("1")], true, 0, 0, 0, true),
            ("not_quiet", vec![start("1"), fin("1")], false, 0, 0, 0, false),
            ("start_fail", vec![start("1"), fail("1")], true, 0, 1, 0, true),
            ("stale_finish", vec![fin("9")], true, 0, 0, 0, true),
            ("stale_fail", vec![fail("9")], true, 0, 0, 0, true),
            ("duplicate_start", vec![start("1"), start("1")], true, 1, 0, 0, false),
            ("start_after_finish", vec![start("1"), fin("1"), start("1")], true, 0, 0, 0, true),
            ("duplicate_finish", vec![start("1"), fin("1"), fin("1")], true, 0, 0, 0, true),
            ("duplicate_fail", vec![start("1"), fail("1"), fail("1")], true, 0, 1, 0, true),
            ("navigated_clears_pending", vec![start("1"), Navigated], true, 0, 0, 0, true),
            ("navigated_keeps_failed_and_errors", vec![start("1"), fail("1"), err("e"), Navigated], true, 0, 1, 1, true),
            ("stale_finish_after_navigated", vec![start("1"), Navigated, fin("1")], true, 0, 0, 0, true),
            ("page_error", vec![err("boom")], true, 0, 0, 1, true),
            ("duplicate_page_error", vec![err("boom"), err("boom")], true, 0, 0, 1, true),
        ];
        for (name, events, quiet, pending, failed, errors, settled) in cases {
            let mut ledger = NetworkLedger::default();
            for e in events {
                ledger.apply(e);
            }
            let r = ledger.report(quiet);
            assert_eq!(
                (r.pending.len(), r.failed.len(), r.page_errors.len(), r.settled),
                (pending, failed, errors, settled),
                "{name}"
            );
        }
    }

    #[test]
    fn observe_ledger_caps_lists_and_strings() {
        let mut ledger = NetworkLedger::default();
        for i in 0..(MAX_OBSERVE_LIST_LEN + 10) {
            ledger.apply(start(&format!("p{i}")));
            ledger.apply(err(&format!("e{i}")));
            ledger.apply(start(&format!("f{i}")));
            ledger.apply(fail(&format!("f{i}")));
        }
        let r = ledger.report(true);
        assert_eq!(r.pending.len(), MAX_OBSERVE_LIST_LEN);
        assert_eq!(r.failed.len(), MAX_OBSERVE_LIST_LEN);
        assert_eq!(r.page_errors.len(), MAX_OBSERVE_LIST_LEN);
        assert!(!r.settled);
        let mut ledger = NetworkLedger::default();
        ledger.apply(err(&"x".repeat(MAX_OBSERVE_STRING_CHARS + 5)));
        assert_eq!(ledger.report(true).page_errors[0].len(), MAX_OBSERVE_STRING_CHARS);
    }
}
