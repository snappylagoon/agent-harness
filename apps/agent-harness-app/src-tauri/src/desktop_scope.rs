//! Fresh custody scope under an already retained owner/root identity.
use crate::supervisor::windows_owner::{private_owner_request, ProcessIdentity};
use std::{io, time::Instant};
pub(crate) struct RetainedScope<'a> {
    pub pipe_name: &'a str,
    pub owner: ProcessIdentity,
    pub source_file_id: &'a str,
    pub deployment_file_id: &'a str,
    pub source_generation: u64,
    pub generation: u64,
}
pub(crate) struct EngineBinding<'a> {
    pub connection_ref: &'a str,
    pub generation: u64,
    pub process: ProcessIdentity,
}
fn failure() -> io::Error {
    io::Error::other("managed_desktop_scope_unconfirmed")
}
fn hex(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
#[allow(dead_code)]
pub(crate) fn browser_custody(
    scope: &RetainedScope<'_>,
    binding: &EngineBinding<'_>,
    deadline: Instant,
) -> io::Result<String> {
    browser_custody_for(scope, binding, deadline, false)
}
pub(crate) fn browser_custody_for(
    scope: &RetainedScope<'_>,
    binding: &EngineBinding<'_>,
    deadline: Instant,
    cleanup: bool,
) -> io::Result<String> {
    let request = |sg: u64, dg: u64, fields: &str| -> io::Result<String> {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(failure)?
            .as_millis()
            .min(30000);
        if remaining == 0 {
            return Err(failure());
        }
        private_owner_request(
            scope.pipe_name,
            &scope.owner,
            &format!("OWNER1\t{sg}\t{dg}\t{remaining}\t{fields}"),
            deadline,
        )
    };
    let roots = request(scope.source_generation, scope.generation, "ROOTS")?;
    let roots: Vec<_> = roots.split(' ').collect();
    if roots.len() != 5
        || roots[0] != "ROOTS"
        || roots[3] != scope.source_file_id
        || roots[4] != scope.deployment_file_id
    {
        return Err(failure());
    }
    let current = request(scope.source_generation, scope.generation, "CURRENT")?;
    let current: Vec<_> = current.split(' ').collect();
    if current.len() != 5
        || current[0] != "LEASE"
        || current[1].parse::<u32>().ok() != Some(scope.owner.pid)
        || current[2].parse::<u64>().ok() != Some(scope.owner.created_at)
    {
        return Err(failure());
    }
    let sg = current[3].parse::<u64>().map_err(|_| failure())?;
    let dg = current[4].parse::<u64>().map_err(|_| failure())?;
    if sg < scope.source_generation || dg < scope.generation {
        return Err(failure());
    }
    // Both resource generations and the exact engine binding are checked atomically
    // by the retained owner. Concurrent BEGIN/launch refuses this request.
    request(
        sg,
        dg,
        &format!(
            "{}\t{}\t{}\t{}\t{}",
            if cleanup {
                "BROWSER_PRIVATE_CLEANUP"
            } else {
                "BROWSER_PRIVATE"
            },
            hex(binding.connection_ref),
            binding.generation,
            binding.process.pid,
            binding.process.created_at
        ),
    )
}
