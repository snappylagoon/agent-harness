use std::{ffi::OsStr, io::Write, sync::{atomic::{AtomicU64, Ordering}, OnceLock}, time::Instant};

pub const ENABLE_ENV: &str = "AGENT_HARNESS_STARTUP_DIAGNOSTICS";
#[derive(Clone, Copy)]
#[repr(u8)]
pub enum Stage {
    ProfilePending, PageStarted, PageFinished, AttestationRequested, ProfileVerified, ProfileRefused,
    ProfileWait, ProfileWaitTimeout, BootstrapRequested, BootstrapStarted, BootstrapRefused,
    OwnerSpawned, OwnerReady, ControllerReady, ArmSent,
    OuterDesktopSpawned, OuterParentSent, OuterWaitArm, OuterArmTimeout, OuterArmChannelClosed,
    DesktopStreamEof, DesktopStreamIo, DesktopStreamBounds, DesktopStreamUtf8,
    ConnectRequested, ConnectTrustRefused, RegistrationRequested, ConnectRegistrationRefused,
    OwnerLease, ControllerStart, NormalKeyPending, OuterFirstFrame,
    AttestationWindowUnavailable, AttestationOriginRefused, AttestationEnvironmentRefused, AttestationViewRefused, AttestationDispatchRefused,
    OuterLaunch, OuterDeadlineStarted, OuterArmMalformed, OuterArmBindingRefused,
}
impl Stage {
    fn code(self) -> &'static str {
        match self {
            Self::ProfilePending => "profile_pending", Self::PageStarted => "page_started", Self::PageFinished => "page_finished",
            Self::AttestationRequested => "attestation_requested", Self::ProfileVerified => "profile_verified", Self::ProfileRefused => "profile_refused",
            Self::ProfileWait => "profile_wait", Self::ProfileWaitTimeout => "profile_wait_timeout",
            Self::BootstrapRequested => "bootstrap_requested", Self::BootstrapStarted => "bootstrap_started", Self::BootstrapRefused => "bootstrap_refused",
            Self::OwnerSpawned => "owner_spawned", Self::OwnerReady => "owner_ready", Self::ControllerReady => "controller_ready", Self::ArmSent => "arm_sent",
            Self::OuterDesktopSpawned => "outer_desktop_spawned", Self::OuterParentSent => "outer_parent_sent", Self::OuterWaitArm => "outer_wait_arm",
            Self::OuterArmTimeout => "outer_arm_timeout", Self::OuterArmChannelClosed => "outer_arm_channel_closed",
            Self::DesktopStreamEof => "desktop_stream_eof", Self::DesktopStreamIo => "desktop_stream_io",
            Self::DesktopStreamBounds => "desktop_stream_bounds", Self::DesktopStreamUtf8 => "desktop_stream_utf8",
            Self::ConnectRequested => "connect_requested", Self::ConnectTrustRefused => "connect_trust_refused",
            Self::RegistrationRequested => "registration_requested", Self::ConnectRegistrationRefused => "connect_registration_refused",
            Self::OwnerLease => "owner_lease", Self::ControllerStart => "controller_start",
            Self::NormalKeyPending => "normal_key_pending", Self::OuterFirstFrame => "outer_first_frame",
            Self::AttestationWindowUnavailable => "attestation_window_unavailable", Self::AttestationOriginRefused => "attestation_origin_refused",
            Self::AttestationEnvironmentRefused => "attestation_environment_refused", Self::AttestationViewRefused => "attestation_view_refused",
            Self::AttestationDispatchRefused => "attestation_dispatch_refused",
            Self::OuterLaunch => "outer_launch", Self::OuterDeadlineStarted => "outer_deadline_started",
            Self::OuterArmMalformed => "outer_arm_malformed", Self::OuterArmBindingRefused => "outer_arm_binding_refused",
        }
    }
}
fn claim(seen: &AtomicU64, stage: Stage) -> bool {
    let bit = 1u64 << stage as u8;
    seen.fetch_or(bit, Ordering::Relaxed) & bit == 0
}
pub fn record(stage: Stage) {
    if std::env::var_os(ENABLE_ENV).as_deref() != Some(OsStr::new("1")) { return; }
    static SEEN: AtomicU64 = AtomicU64::new(0);
    static START: OnceLock<Instant> = OnceLock::new();
    if claim(&SEEN, stage) {
        // Static labels only: never frame contents, origins, paths, nonces, identities or credentials.
        let _ = writeln!(std::io::stderr(), "NATIVE_DESKTOP_STARTUP {} elapsed_ms={}", stage.code(), START.get_or_init(Instant::now).elapsed().as_millis());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn concurrent_retries_claim_a_stage_once_per_process() {
        let seen = std::sync::Arc::new(AtomicU64::new(0));
        let workers: Vec<_> = (0..16).map(|_| { let seen = seen.clone(); std::thread::spawn(move || claim(&seen, Stage::BootstrapRequested)) }).collect();
        assert_eq!(workers.into_iter().map(|worker| worker.join().unwrap() as usize).sum::<usize>(), 1);
        assert!(claim(&seen, Stage::ProfileVerified));
        assert!(!claim(&seen, Stage::ProfileVerified));
        for stage in [Stage::ConnectRequested, Stage::NormalKeyPending, Stage::OuterFirstFrame, Stage::AttestationDispatchRefused, Stage::OuterLaunch, Stage::OuterArmMalformed, Stage::OuterArmBindingRefused] {
            assert!(claim(&seen, stage));
            assert!(!claim(&seen, stage));
        }
    }
}
