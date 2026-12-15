//! Platform-neutral dialog, download and popup watchdog: a pure reducer, no engine or bus code.
//! Compiled on every platform. Facts leave through the facts channel owned by the surface; this
//! module only decides which fact an engine event yields. Page-derived strings (dialog message,
//! urls, paths) are untrusted: they are bounded here and fenced by the caller.
//!
//! Three independent lanes plus one phase (`WatchdogState::apply`). `Active` is the only phase in
//! which events have an effect; `Faulted` and `Closed` ignore everything (never replayed).
//!
//! | event                               | condition                         | effect and fact                          |
//! |-------------------------------------|-----------------------------------|------------------------------------------|
//! | `DialogOpened{id,..}`               | dialogs lane on, dialog idle      | dialog Open; `dialog_opened`             |
//! | `DialogOpened{id,..}`               | dialog open (same or other id)    | ignored (duplicate delivery)             |
//! | `DialogOpened{id,..}`               | dialogs lane off                  | ignored                                  |
//! | `DialogClosed{id}`                  | dialog open with this id          | dialog Idle; `dialog_closed`             |
//! | `DialogClosed{id}`                  | idle or another id                | ignored (stale)                          |
//! | `DownloadStarted{id,url}`           | downloads lane on, id not current | download Pending; `download_started`     |
//! | `DownloadStarted{id,url}`           | id is the current one             | ignored (duplicate delivery)             |
//! | `DownloadCompleted{id,path}`        | Pending with this id              | Completed (path may be None); fact       |
//! |                                     |                                   | `download_completed`                     |
//! | `DownloadCompleted{id,path}`        | any other state or id             | ignored (stale / duplicate)              |
//! | `DownloadFailed{id}`                | Pending with this id              | Failed; `download_failed`                |
//! | `DownloadFailed{id}`                | any other state or id             | ignored (stale / duplicate)              |
//! | `PopupRequested{shares_opener=true}`| any                               | `popup_blocked` (explicit decision, below)|
//! | `PopupRequested{..}`                | policy Block                      | `popup_blocked`                          |
//! | `PopupRequested{id,..}`             | policy Handle, popup idle         | popup Opened; `popup_handled`            |
//! | `PopupRequested{id,..}`             | policy Handle, popup Opened       | ignored (duplicate delivery)             |
//! | `Navigated`                         | any                               | dialog and popup Idle; finished          |
//! |                                     |                                   | downloads kept, Pending kept; no fact    |
//! | `EngineFault`                       | Active                            | phase Faulted, lanes Idle; `watchdog_fault` once |
//! | `Closed`                            | Active or Faulted                 | phase Closed (absorbing); no fact        |
//!
//! Decision: a popup that shares the opener's controller on macOS skips init scripts and the IPC
//! handler (wry), so it could not be observed or driven. With `shares_opener_controller = true`
//! the reducer always yields `popup_blocked`, whatever the policy. The default policy is `Block`.
//! The macOS download completion path may be empty; it is kept as `None`, never invented.
//! A new download id while another is Pending replaces it; the old id then counts as stale.
use super::engine::EngineCapabilities;
use super::observe::bound_string;
use serde::{Deserialize, Serialize};

/// Wire strings of `WatchdogFact`. Mirror of `BrowserWatchdogKind` in
/// `packages/protocol/src/BrowserDriverCodes.ts`: spell identically.
pub(crate) mod watchdog_kind {
    pub const DIALOG_OPENED: &str = "dialog_opened";
    pub const DIALOG_CLOSED: &str = "dialog_closed";
    pub const DOWNLOAD_STARTED: &str = "download_started";
    pub const DOWNLOAD_COMPLETED: &str = "download_completed";
    pub const DOWNLOAD_FAILED: &str = "download_failed";
    pub const POPUP_BLOCKED: &str = "popup_blocked";
    pub const POPUP_HANDLED: &str = "popup_handled";
    pub const WATCHDOG_FAULT: &str = "watchdog_fault";
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WatchdogFact {
    DialogOpened,
    DialogClosed,
    DownloadStarted,
    DownloadCompleted,
    DownloadFailed,
    PopupBlocked,
    PopupHandled,
    WatchdogFault,
}

impl WatchdogFact {
    pub(crate) fn kind(self) -> &'static str {
        match self {
            Self::DialogOpened => watchdog_kind::DIALOG_OPENED,
            Self::DialogClosed => watchdog_kind::DIALOG_CLOSED,
            Self::DownloadStarted => watchdog_kind::DOWNLOAD_STARTED,
            Self::DownloadCompleted => watchdog_kind::DOWNLOAD_COMPLETED,
            Self::DownloadFailed => watchdog_kind::DOWNLOAD_FAILED,
            Self::PopupBlocked => watchdog_kind::POPUP_BLOCKED,
            Self::PopupHandled => watchdog_kind::POPUP_HANDLED,
            Self::WatchdogFault => watchdog_kind::WATCHDOG_FAULT,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DialogKind {
    Alert,
    Confirm,
    Prompt,
    BeforeUnload,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum DialogLane {
    Idle,
    Open { id: String, kind: DialogKind, message: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum DownloadLane {
    Idle,
    Pending { id: String, url: String },
    Completed { id: String, path: Option<String> },
    Failed { id: String },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum PopupPolicy {
    #[default]
    Block,
    Handle,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PopupLane {
    Idle,
    Opened { id: String, opener_instance: String, url: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WatchdogPhase {
    Active,
    Faulted,
    Closed,
}

/// Which lanes the engine can feed, derived from its capabilities.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WatchdogLanes {
    pub dialogs: bool,
    pub downloads: bool,
}

pub(crate) fn lanes_for(caps: &EngineCapabilities) -> WatchdogLanes {
    WatchdogLanes { dialogs: caps.dialogs, downloads: caps.downloads }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum WatchdogEvent {
    DialogOpened { id: String, kind: DialogKind, message: String },
    DialogClosed { id: String },
    DownloadStarted { id: String, url: String },
    DownloadCompleted { id: String, path: Option<String> },
    DownloadFailed { id: String },
    PopupRequested { id: String, opener_instance: String, url: String, shares_opener_controller: bool },
    Navigated,
    EngineFault,
    Closed,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct WatchdogState {
    pub phase: WatchdogPhase,
    pub lanes: WatchdogLanes,
    pub policy: PopupPolicy,
    pub dialog: DialogLane,
    pub download: DownloadLane,
    pub popup: PopupLane,
}

impl WatchdogState {
    pub(crate) fn new(caps: &EngineCapabilities, policy: PopupPolicy) -> Self {
        Self {
            phase: WatchdogPhase::Active,
            lanes: lanes_for(caps),
            policy,
            dialog: DialogLane::Idle,
            download: DownloadLane::Idle,
            popup: PopupLane::Idle,
        }
    }

    /// Apply one event; the returned fact is what the surface should publish, if anything.
    pub(crate) fn apply(&mut self, event: WatchdogEvent) -> Option<WatchdogFact> {
        if self.phase == WatchdogPhase::Closed {
            return None;
        }
        if event == WatchdogEvent::Closed {
            self.phase = WatchdogPhase::Closed;
            return None;
        }
        if self.phase == WatchdogPhase::Faulted {
            return None;
        }
        match event {
            WatchdogEvent::DialogOpened { id, kind, message } => {
                if !self.lanes.dialogs || self.dialog != DialogLane::Idle {
                    return None;
                }
                self.dialog = DialogLane::Open { id, kind, message: bound_string(&message) };
                Some(WatchdogFact::DialogOpened)
            }
            WatchdogEvent::DialogClosed { id } => match &self.dialog {
                DialogLane::Open { id: open, .. } if *open == id => {
                    self.dialog = DialogLane::Idle;
                    Some(WatchdogFact::DialogClosed)
                }
                _ => None,
            },
            WatchdogEvent::DownloadStarted { id, url } => {
                if !self.lanes.downloads {
                    return None;
                }
                let current = match &self.download {
                    DownloadLane::Idle => None,
                    DownloadLane::Pending { id, .. }
                    | DownloadLane::Completed { id, .. }
                    | DownloadLane::Failed { id } => Some(id),
                };
                if current == Some(&id) {
                    return None;
                }
                self.download = DownloadLane::Pending { id, url: bound_string(&url) };
                Some(WatchdogFact::DownloadStarted)
            }
            WatchdogEvent::DownloadCompleted { id, path } => match &self.download {
                DownloadLane::Pending { id: pending, .. } if *pending == id => {
                    let path = path.filter(|p| !p.is_empty()).map(|p| bound_string(&p));
                    self.download = DownloadLane::Completed { id, path };
                    Some(WatchdogFact::DownloadCompleted)
                }
                _ => None,
            },
            WatchdogEvent::DownloadFailed { id } => match &self.download {
                DownloadLane::Pending { id: pending, .. } if *pending == id => {
                    self.download = DownloadLane::Failed { id };
                    Some(WatchdogFact::DownloadFailed)
                }
                _ => None,
            },
            WatchdogEvent::PopupRequested { id, opener_instance, url, shares_opener_controller } => {
                if shares_opener_controller || self.policy == PopupPolicy::Block {
                    return Some(WatchdogFact::PopupBlocked);
                }
                if self.popup != PopupLane::Idle {
                    return None;
                }
                self.popup = PopupLane::Opened { id, opener_instance, url: bound_string(&url) };
                Some(WatchdogFact::PopupHandled)
            }
            WatchdogEvent::Navigated => {
                self.dialog = DialogLane::Idle;
                self.popup = PopupLane::Idle;
                None
            }
            WatchdogEvent::EngineFault => {
                self.phase = WatchdogPhase::Faulted;
                self.dialog = DialogLane::Idle;
                self.download = DownloadLane::Idle;
                self.popup = PopupLane::Idle;
                Some(WatchdogFact::WatchdogFault)
            }
            WatchdogEvent::Closed => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use WatchdogEvent as E;
    use WatchdogFact as F;

    const ALL: EngineCapabilities = EngineCapabilities {
        trusted_input: false,
        ax_tree: false,
        cross_origin_frames: false,
        network_observe: false,
        dialogs: true,
        downloads: true,
        file_upload: false,
        screenshot: true,
    };

    fn s(v: &str) -> String {
        v.to_string()
    }
    fn dialog(id: &str) -> E {
        E::DialogOpened { id: s(id), kind: DialogKind::Confirm, message: s("sure?") }
    }
    fn dl_start(id: &str) -> E {
        E::DownloadStarted { id: s(id), url: s("https://x.test/f") }
    }
    fn dl_done(id: &str, path: Option<&str>) -> E {
        E::DownloadCompleted { id: s(id), path: path.map(s) }
    }
    fn popup(id: &str, shares: bool) -> E {
        E::PopupRequested { id: s(id), opener_instance: s("w1"), url: s("https://p.test"), shares_opener_controller: shares }
    }
    fn run(policy: PopupPolicy, events: Vec<E>) -> (WatchdogState, Vec<Option<F>>) {
        let mut st = WatchdogState::new(&ALL, policy);
        let facts = events.into_iter().map(|e| st.apply(e)).collect();
        (st, facts)
    }

    #[test]
    fn fact_wire_strings_match_the_kind_constants() {
        let all = [
            F::DialogOpened, F::DialogClosed, F::DownloadStarted, F::DownloadCompleted,
            F::DownloadFailed, F::PopupBlocked, F::PopupHandled, F::WatchdogFault,
        ];
        for fact in all {
            assert_eq!(serde_json::to_string(&fact).unwrap(), format!("\"{}\"", fact.kind()));
        }
    }

    #[test]
    fn fact_table() {
        // (name, policy, events, expected facts of the whole sequence)
        let cases: Vec<(&str, PopupPolicy, Vec<E>, Vec<Option<F>>)> = vec![
            ("dialog opens", PopupPolicy::Block, vec![dialog("d1")], vec![Some(F::DialogOpened)]),
            ("duplicate dialog open ignored", PopupPolicy::Block, vec![dialog("d1"), dialog("d1")], vec![Some(F::DialogOpened), None]),
            ("dialog close for unknown id is stale", PopupPolicy::Block, vec![dialog("d1"), E::DialogClosed { id: s("zz") }], vec![Some(F::DialogOpened), None]),
            ("dialog close without open is stale", PopupPolicy::Block, vec![E::DialogClosed { id: s("d1") }], vec![None]),
            ("dialog closes then reopens", PopupPolicy::Block, vec![dialog("d1"), E::DialogClosed { id: s("d1") }, dialog("d2")], vec![Some(F::DialogOpened), Some(F::DialogClosed), Some(F::DialogOpened)]),
            ("download completes", PopupPolicy::Block, vec![dl_start("a"), dl_done("a", Some("/tmp/f"))], vec![Some(F::DownloadStarted), Some(F::DownloadCompleted)]),
            ("duplicate download start ignored", PopupPolicy::Block, vec![dl_start("a"), dl_start("a")], vec![Some(F::DownloadStarted), None]),
            ("completion for unknown id is stale", PopupPolicy::Block, vec![dl_start("a"), dl_done("b", None)], vec![Some(F::DownloadStarted), None]),
            ("completion without start is stale", PopupPolicy::Block, vec![dl_done("a", None)], vec![None]),
            ("duplicate completion ignored", PopupPolicy::Block, vec![dl_start("a"), dl_done("a", None), dl_done("a", None)], vec![Some(F::DownloadStarted), Some(F::DownloadCompleted), None]),
            ("download fails", PopupPolicy::Block, vec![dl_start("a"), E::DownloadFailed { id: s("a") }], vec![Some(F::DownloadStarted), Some(F::DownloadFailed)]),
            ("failure after completion is stale", PopupPolicy::Block, vec![dl_start("a"), dl_done("a", None), E::DownloadFailed { id: s("a") }], vec![Some(F::DownloadStarted), Some(F::DownloadCompleted), None]),
            ("popup blocked by default policy", PopupPolicy::Block, vec![popup("p1", false)], vec![Some(F::PopupBlocked)]),
            ("popup handled under Handle", PopupPolicy::Handle, vec![popup("p1", false)], vec![Some(F::PopupHandled)]),
            ("duplicate handled popup ignored", PopupPolicy::Handle, vec![popup("p1", false), popup("p1", false)], vec![Some(F::PopupHandled), None]),
            ("popup sharing opener controller blocked under Handle", PopupPolicy::Handle, vec![popup("p1", true)], vec![Some(F::PopupBlocked)]),
            ("navigation yields no fact", PopupPolicy::Block, vec![dialog("d1"), E::Navigated], vec![Some(F::DialogOpened), None]),
            ("fault yields one fault fact and nothing after", PopupPolicy::Block, vec![E::EngineFault, E::EngineFault, dialog("d1")], vec![Some(F::WatchdogFault), None, None]),
            ("closed absorbs every event", PopupPolicy::Block, vec![E::Closed, dialog("d1"), dl_start("a"), popup("p", false), E::EngineFault], vec![None, None, None, None, None]),
            ("closed after fault stays silent", PopupPolicy::Block, vec![E::EngineFault, E::Closed, E::EngineFault], vec![Some(F::WatchdogFault), None, None]),
        ];
        for (name, policy, events, expected) in cases {
            let (_, facts) = run(policy, events);
            assert_eq!(facts, expected, "{name}");
        }
    }

    #[test]
    fn state_table() {
        let (st, _) = run(PopupPolicy::Block, vec![dialog("d1")]);
        assert_eq!(st.dialog, DialogLane::Open { id: s("d1"), kind: DialogKind::Confirm, message: s("sure?") });

        let (st, _) = run(PopupPolicy::Block, vec![dialog("d1"), E::DialogClosed { id: s("d1") }]);
        assert_eq!(st.dialog, DialogLane::Idle);

        let (st, _) = run(PopupPolicy::Block, vec![dl_start("a")]);
        assert_eq!(st.download, DownloadLane::Pending { id: s("a"), url: s("https://x.test/f") });

        let (st, _) = run(PopupPolicy::Block, vec![dl_start("a"), dl_start("b")]);
        assert_eq!(st.download, DownloadLane::Pending { id: s("b"), url: s("https://x.test/f") });

        let (st, _) = run(PopupPolicy::Handle, vec![popup("p1", false)]);
        assert_eq!(st.popup, PopupLane::Opened { id: s("p1"), opener_instance: s("w1"), url: s("https://p.test") });

        let (st, _) = run(PopupPolicy::Handle, vec![popup("p1", true)]);
        assert_eq!(st.popup, PopupLane::Idle);
    }

    #[test]
    fn macos_empty_download_path_stays_none() {
        for path in [None, Some("")] {
            let (st, _) = run(PopupPolicy::Block, vec![dl_start("a"), dl_done("a", path)]);
            assert_eq!(st.download, DownloadLane::Completed { id: s("a"), path: None });
        }
        let (st, _) = run(PopupPolicy::Block, vec![dl_start("a"), dl_done("a", Some("/d/f.txt"))]);
        assert_eq!(st.download, DownloadLane::Completed { id: s("a"), path: Some(s("/d/f.txt")) });
    }

    #[test]
    fn navigation_clears_dialog_and_popup_but_keeps_downloads() {
        let (st, _) = run(
            PopupPolicy::Handle,
            vec![dialog("d1"), popup("p1", false), dl_start("a"), dl_start("b"), dl_done("b", Some("/f")), E::Navigated],
        );
        assert_eq!(st.dialog, DialogLane::Idle);
        assert_eq!(st.popup, PopupLane::Idle);
        assert_eq!(st.download, DownloadLane::Completed { id: s("b"), path: Some(s("/f")) });
        let (st, facts) = run(PopupPolicy::Block, vec![dl_start("a"), E::Navigated, dl_done("a", Some("/f"))]);
        assert_eq!(facts[2], Some(F::DownloadCompleted));
        assert!(matches!(st.download, DownloadLane::Completed { .. }));
    }

    #[test]
    fn fault_resets_lanes_and_closed_is_absorbing() {
        let (st, _) = run(PopupPolicy::Handle, vec![dialog("d1"), dl_start("a"), popup("p1", false), E::EngineFault]);
        assert_eq!(st.phase, WatchdogPhase::Faulted);
        assert_eq!((st.dialog, st.download, st.popup), (DialogLane::Idle, DownloadLane::Idle, PopupLane::Idle));
        let (st, _) = run(PopupPolicy::Block, vec![E::EngineFault, E::Closed, E::EngineFault]);
        assert_eq!(st.phase, WatchdogPhase::Closed);
    }

    #[test]
    fn lanes_follow_capabilities() {
        let cases = [
            (true, true, Some(F::DialogOpened), Some(F::DownloadStarted)),
            (false, true, None, Some(F::DownloadStarted)),
            (true, false, Some(F::DialogOpened), None),
            (false, false, None, None),
        ];
        for (dialogs, downloads, want_dialog, want_download) in cases {
            let caps = EngineCapabilities { dialogs, downloads, ..ALL };
            assert_eq!(lanes_for(&caps), WatchdogLanes { dialogs, downloads });
            let mut st = WatchdogState::new(&caps, PopupPolicy::Block);
            assert_eq!(st.apply(dialog("d1")), want_dialog, "dialogs={dialogs}");
            assert_eq!(st.apply(dl_start("a")), want_download, "downloads={downloads}");
        }
    }

    #[test]
    fn dialog_message_is_bounded() {
        let long = "x".repeat(super::super::engine::MAX_OBSERVE_STRING_CHARS * 2);
        let (st, _) = run(PopupPolicy::Block, vec![E::DialogOpened { id: s("d"), kind: DialogKind::Alert, message: long }]);
        match st.dialog {
            DialogLane::Open { message, .. } => assert_eq!(message.chars().count(), super::super::engine::MAX_OBSERVE_STRING_CHARS),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn default_policy_is_block() {
        assert_eq!(PopupPolicy::default(), PopupPolicy::Block);
    }
}
