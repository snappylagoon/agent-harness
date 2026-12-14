//! Disposable native desktop custody client; stdout never publishes browser credentials.
#[path = "../../../apps/agent-harness-app/src-tauri/src/desktop_scope.rs"]
mod desktop_scope;
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod supervisor;
use std::{
    io::{self, BufRead, Write},
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use supervisor::windows_owner::{private_owner_request, self_identity, ProcessIdentity};
fn hex_decode(value: &str) -> io::Result<String> {
    String::from_utf8(
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|p| u8::from_str_radix(std::str::from_utf8(p).unwrap_or(""), 16).unwrap_or(0))
            .collect(),
    )
    .map_err(io::Error::other)
}
fn main() -> io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let client = self_identity()?;
    let mut child = Command::new(&args[0])
        .args([
            "--desktop-client",
            &client.pid.to_string(),
            &client.created_at.to_string(),
            &args[1],
            &args[2],
        ])
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut output = io::BufReader::new(child.stdout.take().unwrap());
    let mut lease = String::new();
    output.read_line(&mut lease)?;
    let parts: Vec<_> = lease.split_whitespace().collect();
    if parts.len() != 5 || parts[0] != "LEASE" {
        return Err(io::Error::other("fixture_owner_unavailable"));
    }
    let owner = ProcessIdentity {
        pid: parts[1].parse().unwrap(),
        created_at: parts[2].parse().unwrap(),
    };
    let sg = parts[3].parse::<u64>().unwrap();
    let dg = parts[4].parse::<u64>().unwrap();
    let pipe = format!("desktop-relay-{}-{}", owner.pid, owner.created_at);
    let mut input = child.stdin.take().unwrap();
    writeln!(input, "MANAGED {pipe}")?;
    input.flush()?;
    let mut managed = String::new();
    output.read_line(&mut managed)?;
    if managed.trim() != "MANAGED" {
        return Err(io::Error::other("fixture_owner_unavailable"));
    }
    drop(input);
    let request = |sg: u64, dg: u64, fields: &str| {
        private_owner_request(
            &pipe,
            &owner,
            &format!("OWNER1\t{sg}\t{dg}\t15000\t{fields}"),
            Instant::now() + Duration::from_secs(15),
        )
    };
    let roots = request(sg, dg, "ROOTS")?;
    let roots: Vec<_> = roots.split(' ').collect();
    let source_id = roots[3];
    let deployment_id = roots[4];
    // This fixture never creates a WebView, page or UDF. Its native owned set is empty.
    let close_empty = |closed: bool| -> io::Result<String> {
        let current = request(sg, dg, "CURRENT")?;
        let p: Vec<_> = current.split(' ').collect();
        let response = request(
            p[3].parse().unwrap(),
            p[4].parse().unwrap(),
            "BROWSER_DRAIN",
        )?;
        if response == "CLEAN" {
            return Ok("CLEAN".into());
        }
        let id = response
            .strip_prefix("DRAIN ")
            .ok_or_else(|| io::Error::other("fixture_drain_refused"))?;
        let event = private_owner_request(
            &format!("{pipe}-browser-events"),
            &owner,
            "WATCH 0",
            Instant::now() + Duration::from_secs(5),
        )?;
        let fields: Vec<_> = event.split(' ').collect();
        if fields.len() != 8 || fields[0] != "DRAIN" || fields[2] != id {
            return Err(io::Error::other("fixture_drain_unconfirmed"));
        }
        let confirm = format!(
            "CONFIRM {} {} {} {} {} {} {}",
            fields[2],
            fields[3],
            fields[4],
            fields[5],
            fields[6],
            fields[7],
            if closed { "closed" } else { "unknown" }
        );
        if private_owner_request(
            &format!("{pipe}-browser-confirm"),
            &owner,
            &confirm,
            Instant::now() + Duration::from_secs(5),
        )? != "CONFIRMED"
        {
            return Err(io::Error::other("fixture_drain_unconfirmed"));
        }
        Ok(if closed {
            "CLEAN".into()
        } else {
            "UNKNOWN".into()
        })
    };
    println!("{} {pipe}", lease.trim());
    io::stdout().flush()?;
    let result = (|| -> io::Result<()> {
        for line in io::stdin().lock().lines() {
            let line = line?;
            let p: Vec<_> = line.split(' ').collect();
            if p[0] == "QUIT" {
                break;
            }
            let reply = match p[0] {
                "CLOSE_EMPTY" => close_empty(true)?,
                "CLOSE_UNKNOWN" => close_empty(false)?,
                "CLEANUP_CHANNEL" if p.len()==2=>{
                    let endpoint=format!("{pipe}-browser-cleanup");
                    let scope=private_owner_request(&endpoint,&owner,"OBSERVE",Instant::now()+Duration::from_secs(5))?;
                    if let Some(scope)=scope.strip_prefix("SCOPE "){
                        let mut parts:Vec<String>=scope.split(' ').map(str::to_string).collect();
                        match p[1]{"stale_resource"=>parts[1]="0".into(),"stale_endpoint"=>parts[3]="0".into(),"stale_engine"=>parts[5]="0".into(),"stale_controller"=>parts[7]="0".into(),"valid"=>{},_=>return Err(io::Error::other("fixture_mode_invalid"))}
                        private_owner_request(&endpoint,&owner,&format!("PRIVATE {}",parts.join(" ")),Instant::now()+Duration::from_secs(5))?
                    }else{"REFUSED".into()}
                },
                "MAIN" if p.len() == 4 => request(
                    p[1].parse().unwrap(),
                    p[2].parse().unwrap(),
                    &hex_decode(p[3])?,
                )
                .unwrap_or_else(|_| "REFUSED".into()),
                "WAIT" if p.len() == 3 => private_owner_request(
                    &format!("{pipe}-controller"),
                    &owner,
                    &format!("WAIT {} {}", p[1], p[2]),
                    Instant::now() + Duration::from_secs(5),
                )
                .unwrap_or_else(|_| "REFUSED".into()),
                "CUSTODY" | "CLEANUP_CUSTODY" if p.len() == 6 => {
                    let mut measured = owner.clone();
                    if p[5] == "wrong_owner" {
                        measured.created_at += 1;
                    }
                    let scope = desktop_scope::RetainedScope {
                        pipe_name: &pipe,
                        owner: measured,
                        source_file_id: if p[5] == "wrong_root" {
                            "wrong"
                        } else {
                            source_id
                        },
                        deployment_file_id: deployment_id,
                        source_generation: sg,
                        generation: dg,
                    };
                    let binding = desktop_scope::EngineBinding {
                        connection_ref: p[1],
                        generation: p[2].parse().unwrap(),
                        process: ProcessIdentity {
                            pid: p[3].parse().unwrap(),
                            created_at: p[4].parse().unwrap(),
                        },
                    };
                    desktop_scope::browser_custody_for(
                        &scope,
                        &binding,
                        Instant::now() + Duration::from_secs(5),
                        p[0] == "CLEANUP_CUSTODY",
                    )
                    .unwrap_or_else(|_| "REFUSED".into())
                }
                _ => "REFUSED".into(),
            };
            println!(
                "{}",
                if reply.starts_with("BROWSER ") {
                    "PRIVATE"
                } else {
                    &reply
                }
            );
            io::stdout().flush()?;
        }
        Ok(())
    })();
    close_empty(true)?;
    let current = request(sg, dg, "CURRENT")?;
    let current: Vec<_> = current.split(' ').collect();
    if request(
        current[3].parse().unwrap(),
        current[4].parse().unwrap(),
        "SHUTDOWN",
    )? != "CLOSED"
    {
        return Err(io::Error::other("fixture_shutdown_unconfirmed"));
    }
    child.wait()?;
    result
}
