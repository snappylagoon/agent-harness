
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



pub(crate) fn install_automation_observer(observer: Observer) -> Result<(), &'static str> {
    OBSERVER.set(observer).map_err(|_| "Automation observer already installed")
}

pub(super) fn observe(event: AutomationEvidence) {
    if let Some(observer) = OBSERVER.get() {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| observer(event)));
    }
}
