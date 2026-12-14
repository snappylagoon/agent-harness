//! Debug-only observation of native facts, never a cleanup acknowledgement port.
use crate::supervisor::windows_owner::ProcessIdentity;
use std::{path::PathBuf, sync::{Arc, OnceLock}};

pub(crate) enum AutomationEvidence {
    ProfileVerified {
        instance_id: String,
        user_data_folder: PathBuf,
        process: ProcessIdentity,
    },
    CleanupFinished {
        instance_id: String,
        process: ProcessIdentity,
        native_closed: bool,
        parent_acknowledged: bool,
    },
}
type Observer = Arc<dyn Fn(AutomationEvidence) + Send + Sync>;
static OBSERVER: OnceLock<Observer> = OnceLock::new();

/// Only the trusted, validated native fixture installs its task-owned sink.
/// No observer is installed by the ordinary application or by page IPC.
pub(crate) fn install_automation_observer(observer: Observer) -> Result<(), &'static str> {
    OBSERVER.set(observer).map_err(|_| "Automation observer already installed")
}

pub(super) fn observe(event: AutomationEvidence) {
    if let Some(observer) = OBSERVER.get() {
        // Diagnostic sink failure cannot substitute for or prevent native proof.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| observer(event)));
    }
}
