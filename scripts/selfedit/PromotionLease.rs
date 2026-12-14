#![cfg_attr(windows, windows_subsystem = "windows")]
//! Narrow stdio bridge over the existing protected Windows kernel lease and process-birth owner.
#[cfg(windows)]
#[path = "ManagedBrowser.rs"]
mod managed_browser;
#[cfg(windows)]
#[path = "ManagedOwner.rs"]
mod managed_owner;
#[path = "../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use native::windows_owner::{create_restricted_root, self_identity, DeploymentLease};
    use std::{
        fs::OpenOptions,
        io::{self, BufRead, Read, Write},
        os::windows::fs::{MetadataExt, OpenOptionsExt},
        path::Path,
    };
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str)==Some("--normal-provider-publisher"){
        if native::normal_provider::run_publisher(&args).is_err(){eprintln!("normal_provider_publisher_refused");std::process::exit(1)}return Ok(());
    }
    if args.first().map(String::as_str)==Some("--acceptance-publisher"){
        // The task publisher has a closed anonymous-input/private-output ABI. Refusals
        // never include parser input, OS error text or credential bytes on stderr.
        if native::acceptance_credential::run_publisher(&args).is_err(){
            eprintln!("acceptance_publisher_refused");std::process::exit(1);
        }
        return Ok(());
    }
    let desktop_client = if args.first().map(String::as_str) == Some("--desktop-client") {
        if args.len() != 5 {
            return Err(io::Error::other("invalid_desktop_client"));
        }
        let client = native::windows_owner::ProcessIdentity {
            pid: args[1]
                .parse()
                .map_err(|_| io::Error::other("invalid_desktop_client"))?,
            created_at: args[2]
                .parse()
                .map_err(|_| io::Error::other("invalid_desktop_client"))?,
        };
        args.drain(..3);
        Some(native::windows_owner::DesktopClient::open(&client)?)
    } else {
        None
    };
    if args.first().map(String::as_str) == Some("--owner-request") {
        use native::windows_owner::{private_owner_request, ProcessIdentity};
        use std::time::{Duration, Instant};
        if args.len() != 5 {
            return Err(io::Error::other("invalid_private_request"));
        }
        let owner = ProcessIdentity {
            pid: args[2]
                .parse()
                .map_err(|_| io::Error::other("invalid_owner"))?,
            created_at: args[3]
                .parse()
                .map_err(|_| io::Error::other("invalid_owner"))?,
        };
        let timeout = args[4]
            .parse::<u64>()
            .ok()
            .filter(|n| *n > 0 && *n <= 30000)
            .ok_or_else(|| io::Error::other("invalid_timeout"))?;
        let deadline = Instant::now() + Duration::from_millis(timeout);
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut frame = String::new();
            let result = io::stdin()
                .take(30001)
                .read_to_string(&mut frame)
                .map(|_| frame);
            let _ = send.send(result);
        });
        let frame = receive
            .recv_timeout(Duration::from_millis(timeout))
            .map_err(|_| io::Error::other("private_input_deadline"))??;
        let reply = private_owner_request(&args[1], &owner, &frame, deadline)?;
        println!("{reply}");
        return Ok(());
    }
    if args.len() != 2 || args[0] == args[1] {
        return Err(io::Error::other("invalid_lease_roots"));
    }
    fn root(path: &Path) -> io::Result<DeploymentLease> {
        if !path.exists() {
            create_restricted_root(path)?;
        }
        DeploymentLease::acquire(path)
    }
    fn generation(path: &Path) -> io::Result<(std::fs::File, u64)> {
        let fresh = !path.exists();
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .share_mode(0)
            .custom_flags(0x00200000);
        if fresh {
            options.create_new(true);
        }
        let mut file = options.open(path)?;
        if file.metadata()?.file_attributes() & 0x400 != 0 {
            return Err(io::Error::other("reparse_generation"));
        }
        if fresh {
            managed_owner::initialize_counter(&mut file)?;
        }
        let next = managed_owner::advance_counter(&mut file)
            .map_err(|_| io::Error::other("unsupported_or_torn_counter"))?;
        Ok((file, next))
    }
    // Fixed source -> deployment ordering; never steal or unlink another owner's handle.
    let _source = root(Path::new(&args[0]))?;
    let _deployment = root(Path::new(&args[1]))?;
    let (mut source_generation, sg) = generation(&Path::new(&args[0]).join("generation"))?;
    let (mut deployment_generation, dg) = generation(&Path::new(&args[1]).join("generation"))?;
    let identity = self_identity()?;
    let receipt = format!(
        "LEASE {} {} {} {}",
        identity.pid, identity.created_at, sg, dg
    );
    println!("{receipt}");
    io::stdout().flush()?;
    let mut pins: Vec<std::fs::File> = Vec::new();
    for line in io::stdin().lock().lines() {
        let line = line?;
        match line.as_str() {
            "ASSERT" => {
                println!("{receipt}");
                io::stdout().flush()?;
            }
            "RELEASE" => break,
            value if value.starts_with("MANAGED ") => {
                return managed_owner::serve(
                    &value[8..],
                    Path::new(&args[1]),
                    identity.clone(),
                    &mut source_generation,
                    &mut deployment_generation,
                    sg,
                    dg,
                    desktop_client,
                );
            }
            value if value.starts_with("PIN ") => {
                let file = OpenOptions::new()
                    .read(true)
                    .share_mode(1)
                    .custom_flags(0x00200000)
                    .open(&value[4..])?;
                if !file.metadata()?.is_file() || file.metadata()?.file_attributes() & 0x400 != 0 {
                    return Err(io::Error::other("invalid_pin"));
                }
                pins.push(file);
                println!("PINNED");
                io::stdout().flush()?;
            }
            _ => return Err(io::Error::other("invalid_lease_command")),
        }
    }
    Ok(())
}
#[cfg(not(windows))]
fn main() {
    eprintln!("native Windows promotion fence required");
    std::process::exit(1);
}
