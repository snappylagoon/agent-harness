#![windows_subsystem = "windows"]
//! Actual private anonymous input + OS-birth named-pipe transport. Synthetic bytes only.
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
use native::{
    acceptance_credential::{AcceptanceScope, EngineCredential},
    windows_owner::{private_owner_request, self_identity, Descriptor, ProcessIdentity},
};
use std::{
    ffi::c_void,
    fs::File,
    io::{self, BufRead, Write},
    os::windows::{io::FromRawHandle, process::CommandExt},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};
#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreatePipe(
        read: *mut *mut c_void,
        write: *mut *mut c_void,
        attributes: *const native::windows_owner::SecurityAttributes,
        size: u32,
    ) -> i32;
}
fn scope() -> AcceptanceScope {
    AcceptanceScope {
        task_id: "1".repeat(64),
        engine_manifest_digest: "2".repeat(64),
        configuration_digest: "3".repeat(64),
        source_directory_file_id: "4".repeat(48),
        deployment_directory_file_id: "5".repeat(48),
        data_directory_file_id:"7".repeat(48),
        source_generation: 1,
        deployment_generation: 2,
        launch_key: "6".repeat(64),
    }
}
struct OwnedChild(Child);
impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn pair() -> io::Result<(File, File)> {
    let descriptor = Descriptor::new(false)?;
    let mut read = std::ptr::null_mut();
    let mut write = std::ptr::null_mut();
    if unsafe { CreatePipe(&mut read, &mut write, &descriptor.attributes(), 4096) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { (File::from_raw_handle(read), File::from_raw_handle(write)) })
}
fn main() -> io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--idle-owner") {
        use std::io::Read;
        let own = self_identity()?;
        println!("OWNER {} {}", own.pid, own.created_at);
        io::stdout().flush()?;
        let mut byte = [0u8; 1];
        let _ = io::stdin().read(&mut byte);
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("--acceptance-publisher") {
        if let Err(error) = native::acceptance_credential::run_publisher(&args) {
            let code = match error.to_string().as_str() {
                "unprotected_dacl" => "input_acl_unprotected",
                "unrestricted_dacl" => "input_acl_unrestricted",
                "unexpected_dacl" => "input_acl_unexpected",
                "acceptance_input_refused" => "input_identity",
                "acceptance_input_closed" => "input_closed",
                "acceptance_input_deadline" => "input_deadline",
                _ => "closed_refusal",
            };
            eprintln!(
                "acceptance_publisher_refused:{code}:os={}",
                error.raw_os_error().unwrap_or(0)
            );
            std::process::exit(1)
        }
        return Ok(());
    }
    if args.first().map(String::as_str) == Some("--wrong-role") {
        let owner = ProcessIdentity {
            pid: args[2].parse().unwrap(),
            created_at: args[3].parse().unwrap(),
        };
        let response = private_owner_request(
            &args[1],
            &owner,
            &scope().fetch_frame()?,
            Instant::now() + Duration::from_secs(2),
        )?;
        if response != "REFUSED" {
            return Err(io::Error::other("wrong_role_was_accepted"));
        }
        println!("WRONG_ROLE_REFUSED");
        return Ok(());
    }
    let scenario = args.first().map(String::as_str).unwrap_or("transfer");
    if !matches!(
        scenario,
        "transfer" | "cancel" | "timeout" | "trailing" | "owner_exit" | "wrong_image"
    ) {
        return Err(io::Error::other("invalid_probe_case"));
    }
    let own = self_identity()?;
    let executable = std::env::current_exe()?;
    let (read, mut input) = pair()?;
    let pipe = format!("acceptance-canary-{}-{}", own.pid, own.created_at);
    let timeout = if matches!(scenario, "timeout" | "owner_exit") {
        "500"
    } else {
        "5000"
    };
    let child = Command::new(&executable)
        .args([
            "--acceptance-publisher",
            &pipe,
            &own.pid.to_string(),
            &own.created_at.to_string(),
            timeout,
        ])
        .creation_flags(0x08000000)
        .env_clear()
        .stdin(Stdio::from(read))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut child = OwnedChild(child);
    let mut line = String::new();
    std::io::BufReader::new(child.0.stdout.take().unwrap()).read_line(&mut line)?;
    let fields: Vec<_> = line.split_whitespace().collect();
    if fields.len() != 3 || fields[0] != "PUBLISHER" {
        return Err(io::Error::other("publisher_not_ready"));
    }
    let publisher = ProcessIdentity {
        pid: fields[1].parse().unwrap(),
        created_at: fields[2].parse().unwrap(),
    };
    if matches!(scenario, "cancel" | "timeout") {
        input.write_all(b"DEEPSEEK1\t")?;
        if scenario == "cancel" {
            drop(input)
        } else {
            std::thread::sleep(Duration::from_millis(650));
            drop(input)
        }
        assert!(!child.0.wait()?.success());
        println!("CANCEL_TIMEOUT_REFUSED");
        return Ok(());
    }
    let mut retained_owner = None;
    let bound_owner = if matches!(scenario, "owner_exit" | "wrong_image") {
        let image = if scenario == "wrong_image" {
            let other = executable.with_file_name("other-image.exe");
            std::fs::copy(&executable, &other)?;
            other
        } else {
            executable.clone()
        };
        let mut idle = OwnedChild(
            Command::new(image)
                .arg("--idle-owner")
                .creation_flags(0x08000000)
                .env_clear()
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()?,
        );
        let mut line = String::new();
        std::io::BufReader::new(idle.0.stdout.take().unwrap()).read_line(&mut line)?;
        let fields: Vec<_> = line.split_whitespace().collect();
        if fields.len() != 3 || fields[0] != "OWNER" {
            return Err(io::Error::other("owner_probe_not_ready"));
        }
        let identity = ProcessIdentity {
            pid: fields[1].parse().unwrap(),
            created_at: fields[2].parse().unwrap(),
        };
        retained_owner = Some(idle);
        identity
    } else {
        own.clone()
    };
    let canary = "SYNTHETIC-only-Canary";
    input.write_all(
        format!(
            "DEEPSEEK1\t{}\t{}\t{}\t{}\n{}\nARM1\t{}\t{}\t{}\t{}\t{}\t1\t2\t{}\n",
            scope().task_id,
            scope().engine_manifest_digest,
            scope().configuration_digest,
            canary.len(),
            canary,
            bound_owner.pid,
            bound_owner.created_at,
            scope().source_directory_file_id,
            scope().deployment_directory_file_id,
            scope().data_directory_file_id,
            scope().launch_key
        )
        .as_bytes(),
    )?;
    if scenario == "trailing" {
        input.write_all(b"EXTRA\n")?
    }
    drop(input);
    if scenario == "owner_exit" {
        drop(retained_owner.take());
        assert!(!child.0.wait()?.success());
        println!("OWNER_EXIT_REFUSED");
        return Ok(());
    }
    if matches!(scenario, "trailing" | "wrong_image") {
        assert!(!child.0.wait()?.success());
        println!("TRAILING_WRONG_IMAGE_REFUSED");
        return Ok(());
    }
    let wrong = Command::new(&executable)
        .args([
            "--wrong-role",
            &pipe,
            &publisher.pid.to_string(),
            &publisher.created_at.to_string(),
        ])
        .creation_flags(0x08000000)
        .env_clear()
        .stdin(Stdio::null())
        .output()?;
    if !wrong.status.success()
        || wrong.stdout != b"WRONG_ROLE_REFUSED\n" && wrong.stdout != b"WRONG_ROLE_REFUSED\r\n"
    {
        use std::io::Read;
        let mut diagnostic = String::new();
        if child.0.try_wait()?.is_some() {
            child
                .0
                .stderr
                .take()
                .unwrap()
                .take(256)
                .read_to_string(&mut diagnostic)?;
            eprint!("{diagnostic}");
        }
        return Err(io::Error::other("wrong_role_probe_failed"));
    }
    let request = |frame: &str| {
        private_owner_request(
            &pipe,
            &publisher,
            frame,
            Instant::now() + Duration::from_secs(2),
        )
    };
    assert_eq!(request("FETCH1\tstale")?, "REFUSED");
    let mut wrong_birth = publisher.clone();
    wrong_birth.created_at += 1;
    assert!(private_owner_request(
        &pipe,
        &wrong_birth,
        &scope().fetch_frame()?,
        Instant::now() + Duration::from_millis(500)
    )
    .is_err());
    let credential = EngineCredential::from_response(request(&scope().fetch_frame()?)?)?;
    // The test compares actual received bytes in process; never emits the canary or its digest.
    assert_eq!(credential.engine_bytes(), canary.as_bytes());
    drop(credential);
    assert_eq!(request(&scope().fetch_frame()?)?, "REFUSED");
    println!("CANARY_TRANSFERRED_ONCE WRONG_ROLE_STALE_BIRTH_SCOPE_REPLAY_REFUSED");
    Ok(())
}
