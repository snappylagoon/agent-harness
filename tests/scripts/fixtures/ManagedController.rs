//! Disposable custody fixture, not the reviewed lifecycle driver or canonical source harness.
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
fn main() -> std::io::Result<()> {
    use native::windows_owner::{private_owner_request, self_identity, ProcessIdentity};
    use std::{
        io::{self, BufRead, Write},
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let args: Vec<_> = std::env::args()
        .skip(1)
        .filter(|v| v != "--no-env-file")
        .collect();
    if args[0] == "descendant" {
        std::fs::write(
            PathBuf::from(&args[1]).join("controller-descendant.ready"),
            "ready",
        )?;
        println!("DESCENDANT_READY");
        io::stdout().flush()?;
        loop {
            std::thread::park_timeout(Duration::from_secs(60));
        }
    }
    let owner = ProcessIdentity {
        pid: args[1].parse().unwrap(),
        created_at: args[2].parse().unwrap(),
    };
    let sg = &args[3];
    let dg = &args[4];
    let identity = self_identity()?;
    let mut lines = io::stdin().lock().lines();
    if lines.next().transpose()?.as_deref() != Some("fixture-prepared") {
        return Err(io::Error::other("fixture_registration_refused"));
    }
    let roots = format!("OWNER1\t{sg}\t{dg}\t3000\tROOTS");
    if !private_owner_request(
        &args[0],
        &owner,
        &roots,
        Instant::now() + Duration::from_secs(3),
    )?
    .starts_with("ROOTS ")
    {
        return Err(io::Error::other("fixture_prepared_roots_refused"));
    }
    let image = std::env::current_exe()?
        .to_string_lossy()
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    if private_owner_request(
        &args[0],
        &owner,
        &format!("OWNER1\t{sg}\t{dg}\t3000\tPIN\t{image}"),
        Instant::now() + Duration::from_secs(3),
    )? != "PINNED"
    {
        return Err(io::Error::other("fixture_prepared_pin_refused"));
    }
    println!("READY {} {} {sg} {dg}", identity.pid, identity.created_at);
    io::stdout().flush()?;
    if lines.next().transpose()?.as_deref() != Some("fixture-bootstrapped") {
        return Err(io::Error::other("fixture_registration_refused"));
    }
    if !private_owner_request(
        &args[0],
        &owner,
        &roots,
        Instant::now() + Duration::from_secs(3),
    )?
    .starts_with("ROOTS ")
    {
        return Err(io::Error::other("fixture_bootstrapped_roots_refused"));
    }
    println!(
        "BOOTSTRAPPED {} {} {sg} {dg}",
        identity.pid, identity.created_at
    );
    io::stdout().flush()?;
    let frame = format!(
        "OWNER1\t{sg}\t{dg}\t3000\tBEGIN\t{}\t1\t{}",
        args[5], args[6]
    );
    let reply = private_owner_request(
        &args[0],
        &owner,
        &frame,
        Instant::now() + Duration::from_secs(3),
    )?;
    if !reply.starts_with("LEASE ") {
        return Err(io::Error::other("fixture_controller_scope_refused"));
    }
    if private_owner_request(
        &args[0],
        &owner,
        &frame,
        Instant::now() + Duration::from_secs(3),
    )? != reply
    {
        return Err(io::Error::other(
            "fixture_duplicate_begin_changed_generation",
        ));
    }
    let mut child = Command::new(std::env::current_exe()?)
        .args(["descendant", &args[7]])
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x08000000)
        .spawn()?;
    let output = child.stdout.take().unwrap();
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut line = String::new();
        let result = std::io::BufReader::new(output)
            .read_line(&mut line)
            .map(|_| line);
        let _ = send.send(result);
    });
    if receive
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| io::Error::other("fixture_descendant_ready_deadline"))??
        .trim()
        != "DESCENDANT_READY"
    {
        return Err(io::Error::other("fixture_descendant_ready_refused"));
    }
    std::thread::sleep(Duration::from_millis(300));
    // Main exits without stopping its descendant; the independently retained owner's monitor must stop it.
    Ok(())
}
