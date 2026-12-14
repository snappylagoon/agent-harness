//! Narrow stdio bridge over the existing protected Windows kernel lease and process-birth owner.
#[path = "../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use native::windows_owner::{create_restricted_root, DeploymentLease, self_identity};
    use std::{fs::OpenOptions, io::{self, BufRead, Read, Seek, SeekFrom, Write}, os::windows::fs::{MetadataExt, OpenOptionsExt}, path::Path};
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 2 || args[0] == args[1] { return Err(io::Error::other("invalid_lease_roots")); }
    fn root(path: &Path) -> io::Result<DeploymentLease> {
        if !path.exists() { create_restricted_root(path)?; }
        DeploymentLease::acquire(path)
    }
    fn generation(path: &Path) -> io::Result<(std::fs::File, u64)> {
        let fresh = !path.exists();
        let mut options = OpenOptions::new();
        options.read(true).write(true).share_mode(0).custom_flags(0x00200000);
        if fresh { options.create_new(true); }
        let mut file = options.open(path)?;
        if file.metadata()?.file_attributes() & 0x400 != 0 { return Err(io::Error::other("reparse_generation")); }
        let mut text = String::new(); file.read_to_string(&mut text)?;
        let previous = if fresh { 0 } else { text.trim().parse::<u64>().map_err(|_| io::Error::other("corrupt_generation"))? };
        let next = previous.checked_add(1).filter(|n| *n <= 9_007_199_254_740_991).ok_or_else(|| io::Error::other("generation_exhausted"))?;
        file.seek(SeekFrom::Start(0))?; file.set_len(0)?; writeln!(file, "{next}")?; file.sync_all()?;
        Ok((file, next))
    }
    // Fixed source -> deployment ordering; never steal or unlink another owner's handle.
    let _source = root(Path::new(&args[0]))?;
    let _deployment = root(Path::new(&args[1]))?;
    let (_source_generation, sg) = generation(&Path::new(&args[0]).join("generation"))?;
    let (_deployment_generation, dg) = generation(&Path::new(&args[1]).join("generation"))?;
    let identity = self_identity()?;
    let receipt = format!("LEASE {} {} {} {}", identity.pid, identity.created_at, sg, dg);
    println!("{receipt}"); io::stdout().flush()?;
    let mut pins: Vec<std::fs::File> = Vec::new();
    for line in io::stdin().lock().lines() {
        let line = line?;
        match line.as_str() {
            "ASSERT" => { println!("{receipt}"); io::stdout().flush()?; }
            "RELEASE" => break,
            value if value.starts_with("PIN ") => {
                let file = OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(&value[4..])?;
                if !file.metadata()?.is_file() || file.metadata()?.file_attributes() & 0x400 != 0 { return Err(io::Error::other("invalid_pin")); }
                pins.push(file); println!("PINNED"); io::stdout().flush()?;
            }
            _ => return Err(io::Error::other("invalid_lease_command")),
        }
    }
    Ok(())
}
#[cfg(not(windows))]
fn main() { eprintln!("native Windows promotion fence required"); std::process::exit(1); }
