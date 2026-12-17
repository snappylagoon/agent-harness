//! Disposable Windows owner for S6; imports reviewed kernel handle primitives without production registration.
#[allow(dead_code)]
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod supervisor;
#[cfg(windows)]
use supervisor::windows_owner::{create_restricted_root, self_identity, DeploymentLease, OwnedEngine, ProcessIdentity, RestrictedPipe};
#[cfg(windows)]
use std::{fs::OpenOptions, io::{self, Write}, path::PathBuf, time::{Duration, Instant}};

#[cfg(windows)]
enum Slot { Absent, Pending, Running { engine: OwnedEngine, launch_id: String, admitted: bool }, Stopped { identity: ProcessIdentity, launch_id: String, admitted: bool } }
#[cfg(windows)]
fn status(slot: &Slot) -> String {
    match slot {
        Slot::Absent => "ABSENT\n".into(), Slot::Pending => "UNKNOWN\n".into(),
        Slot::Running { engine, launch_id, admitted } => format!("RUNNING\t{}\t{}\t{launch_id}\t{}\n", engine.identity.pid, engine.identity.created_at, *admitted as u8),
        Slot::Stopped { identity, launch_id, admitted } => format!("STOPPED\t{}\t{}\t{launch_id}\t{}\n", identity.pid, identity.created_at, *admitted as u8),
    }
}
#[cfg(windows)]
fn main() -> io::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let root = PathBuf::from(&args[2]);
    if args[1] == "--create-root" { return create_restricted_root(&root); }
    let lease = DeploymentLease::acquire(&root)?;
    let fence_root = root.join("data-fence");
    if !fence_root.exists() { create_restricted_root(&fence_root)?; }
    let data_lease = DeploymentLease::acquire(&fence_root)?;
    let mut pipe = RestrictedPipe::create(&args[3])?;
    let identity = self_identity()?;
    println!("READY {} {}", identity.pid, identity.created_at); io::stdout().flush()?;
    let mut previous = if root.join("launch.previous.intent").exists() { Slot::Pending } else { Slot::Absent };
    let mut candidate = if root.join("launch.candidate.intent").exists() { Slot::Pending } else { Slot::Absent };
    let mut shutdown = false;
    let end = Instant::now() + Duration::from_secs(60);
    while !shutdown && Instant::now() < end {
        pipe.exchange(Instant::now() + Duration::from_secs(8), |command| {
            let parts: Vec<&str> = command.split('\t').collect();
            if parts[0] == "PING" { return format!("OWNED\t{}\t{}\n", identity.pid, identity.created_at); }
            if parts[0] == "SHUTDOWN" {
                for slot in [&mut previous, &mut candidate] {
                    if let Slot::Running { engine, .. } = slot { let expected = engine.identity.clone(); if engine.stop(&expected, Instant::now() + Duration::from_secs(1)).is_err() { return "UNKNOWN\n".into(); } }
                }
                shutdown = true; return "STOPPED\n".into();
            }
            if parts.len() < 2 { return "REFUSED\n".into(); }
            let role = parts[1];
            if parts[0] == "FROZEN" && parts.len() == 3 {
                return match std::fs::read_to_string(root.join("freeze.nativeproof")) {
                    Ok(value) if value.split('\t').next() == Some(parts[2]) => format!("FROZEN\t{value}\n"), _ => "UNKNOWN\n".into(),
                };
            }
            if parts[0] == "FREEZE" && parts.len() == 6 {
                if !parts[2..].iter().all(|part| part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')) { return "REFUSED\n".into(); }
                let result = (|| -> io::Result<()> { let mut file = OpenOptions::new().create(true).truncate(true).write(true).open(root.join("freeze.nativeproof"))?; file.write_all(parts[2..].join("\t").as_bytes())?; file.sync_all() })();
                return if result.is_ok() { "FROZEN\n" } else { "UNKNOWN\n" }.into();
            }
            let sibling_busy = if role == "previous" { matches!(candidate, Slot::Running { .. } | Slot::Pending) } else { matches!(previous, Slot::Running { .. } | Slot::Pending) };
            let slot = if role == "previous" { &mut previous } else if role == "candidate" { &mut candidate } else { return "REFUSED\n".into(); };
            if parts[0] == "STATUS" { return status(slot); }
            if parts[0] == "ADMITTED" {
                if let Slot::Running { admitted, .. } = slot { *admitted = true; return status(slot); }
                return "UNKNOWN\n".into();
            }
            if parts[0] == "STOP" && parts.len() == 4 {
                if let Slot::Running { engine, launch_id, admitted } = slot {
                    let expected = ProcessIdentity { pid: parts[2].parse().unwrap_or(0), created_at: parts[3].parse().unwrap_or(0) };
                    if engine.stop(&expected, Instant::now() + Duration::from_secs(1)).is_err() { return "UNKNOWN\n".into(); }
                    let id = engine.identity.clone(); let launch = launch_id.clone(); let had_writes = *admitted;
                    *slot = Slot::Stopped { identity: id, launch_id: launch, admitted: had_writes };
                }
                return status(slot);
            }
            if parts[0] == "LAUNCH" && parts.len() >= 4 {
                let launch_id = parts[2];
                if !launch_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b':' || b == b'-') { return "REFUSED\n".into(); }
                if matches!(slot, Slot::Running { .. } | Slot::Pending) { return status(slot); }
                if let Slot::Stopped { launch_id: previous_id, .. } = slot { if previous_id == launch_id { return status(slot); } }
                if sibling_busy { return "UNKNOWN\n".into(); }
                let program = PathBuf::from(parts[3]);
                if !program.starts_with(&root) { return "REFUSED\n".into(); }
                let marker = root.join(format!("launch.{role}.intent"));
                let _ = std::fs::write(root.join("launch.argv"), parts[3..].join("\n"));
                let result = (|| -> io::Result<OwnedEngine> {
                    let mut intent = OpenOptions::new().create(true).truncate(true).write(true).open(marker)?;
                    intent.write_all(launch_id.as_bytes())?; intent.sync_all()?;
                    OwnedEngine::spawn(&program, &parts[4..], None)
                })();
                match result { Ok(engine) => { *slot = Slot::Running { engine, launch_id: launch_id.into(), admitted: false }; status(slot) }, Err(_) => { *slot = Slot::Pending; "UNKNOWN\n".into() } }
            } else { "REFUSED\n".into() }
        })?;
    }
    drop(data_lease); drop(lease);
    Ok(())
}
#[cfg(not(windows))]
fn main() { panic!("Windows fixture only"); }
