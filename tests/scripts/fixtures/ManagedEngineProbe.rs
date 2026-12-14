#[allow(dead_code)]
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use native::{
        managed_engine::{observe_recorded_job, JobObservation, ManagedEngine, ManagedLaunch},
        windows_owner::{create_restricted_root, self_identity},
    };
    use std::{
        fs::OpenOptions,
        io::{self, BufRead, Write},
        path::PathBuf,
        time::{Duration, Instant},
    };
    let args: Vec<String> = std::env::args().collect();
    if args[1] == "--create-root" {
        return create_restricted_root(&PathBuf::from(&args[2]));
    }
    if args[1] == "--observe-job" {
        println!(
            "{}",
            match observe_recorded_job(&args[2]) {
                JobObservation::Stopped => "STOPPED".into(),
                JobObservation::Running(count) => format!("RUNNING {count}"),
                JobObservation::Unknown => "UNKNOWN".into(),
            }
        );
        return Ok(());
    }
    let root = PathBuf::from(&args[1]);
    let program = PathBuf::from(&args[2]);
    let script = &args[3];
    std::fs::write(
        root.join(".env"),
        "SELF_EDIT_DOTENV_CANARY=synthetic-dotenv-canary\n",
    )?;
    let owner = self_identity()?;
    let job_name = format!(
        "Local\\self-edit-engine-{}-{}-1",
        owner.pid, owner.created_at
    );
    let argv = vec![script.clone(), root.to_string_lossy().into_owned()];
    let mut engine = ManagedEngine::launch(
        ManagedLaunch {
            program: &program,
            args: &argv,
            working_directory: &root,
            job_name: &job_name,
            launch_token: "synthetic-managed-private-canary",
            receipt_id: "fixture-connection-1",
            endpoint_generation: 1,
            previous_worker: None,
            bootstrap: false,
            owner_ref: None,
            browser_bootstrap: None,
        },
        Instant::now() + Duration::from_secs(8),
        |born| {
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(root.join("born.json"))?;
            write!(
                file,
                "{{\"pid\":{},\"createdAt\":\"{}\",\"jobName\":\"{}\"}}",
                born.pid,
                born.created_at,
                job_name.replace('\\', "\\\\")
            )?;
            file.sync_all()
        },
    )?;
    println!(
        "{}",
        engine.read_metadata(Instant::now() + Duration::from_secs(8))?
    );
    io::stdout().flush()?;
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line == "STOP" {
            let identity = engine.identity();
            engine.stop(&identity, Instant::now() + Duration::from_secs(3))?;
            println!("STOPPED {}", engine.active_processes()?);
            io::stdout().flush()?;
            return Ok(());
        }
        if line == "COUNT" {
            println!("ACTIVE {}", engine.active_processes()?);
            io::stdout().flush()?;
            continue;
        }
        if line == "WRONG_BIRTH" {
            let mut identity = engine.identity();
            identity.created_at += 1;
            println!(
                "{}",
                if engine
                    .stop(&identity, Instant::now() + Duration::from_secs(1))
                    .is_err()
                {
                    "REFUSED"
                } else {
                    "UNEXPECTED"
                }
            );
            io::stdout().flush()?;
            continue;
        }
        engine.write_control(&line, Instant::now() + Duration::from_secs(2))?;
        println!(
            "{}",
            engine.read_metadata(Instant::now() + Duration::from_secs(2))?
        );
        io::stdout().flush()?;
    }
    let identity = engine.identity();
    engine.stop(&identity, Instant::now() + Duration::from_secs(3))?;
    Ok(())
}
#[cfg(not(windows))]
fn main() {
    panic!("Windows fixture only");
}
