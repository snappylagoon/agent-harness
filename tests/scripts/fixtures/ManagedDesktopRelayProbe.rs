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
use std::{fs::File,ffi::c_void,os::windows::{io::FromRawHandle,process::CommandExt}};
struct CanaryPublisher{child:std::process::Child,input:Option<File>}
impl Drop for CanaryPublisher{fn drop(&mut self){let _=self.child.kill();let _=self.child.wait();}}
fn canary_input()->io::Result<(File,File)>{
    #[link(name="kernel32")]unsafe extern "system"{fn CreatePipe(read:*mut *mut c_void,write:*mut *mut c_void,attributes:*const supervisor::windows_owner::SecurityAttributes,size:u32)->i32;}
    let descriptor=supervisor::windows_owner::Descriptor::new(false)?;let mut read=std::ptr::null_mut();let mut write=std::ptr::null_mut();
    if unsafe{CreatePipe(&mut read,&mut write,&descriptor.attributes(),4096)}==0{return Err(io::Error::last_os_error())}Ok(unsafe{(File::from_raw_handle(read),File::from_raw_handle(write))})
}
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
    let mut publisher:Option<CanaryPublisher>=None;
    let mut key_wait:Option<std::sync::mpsc::Receiver<String>>=None;
    let result = (|| -> io::Result<()> {
        for line in io::stdin().lock().lines() {
            let line = line?;
            let p: Vec<_> = line.split(' ').collect();
            if p[0] == "QUIT" {
                break;
            }
            let reply = match p[0] {
                "CANARY_DATA_ID" if p.len()==1=>{
                    let path=std::path::Path::new(&args[2]).parent().ok_or_else(||io::Error::other("canary_task_root_absent"))?.join("data/engine");let pins=supervisor::reviewed_artifact::pin_path(&path)?;format!("DATA {}",supervisor::windows_owner::held_file_identity(pins.first().ok_or_else(||io::Error::other("canary_data_identity_absent"))?)?.1)
                },
                "CANARY_PUBLISHER" if p.len()==5&&publisher.is_none()=>{
                    let(read,mut write)=canary_input()?;let endpoint=format!("canary-publisher-{}-{}",owner.pid,owner.created_at);
                    let mut process=Command::new(&args[0]).args(["--acceptance-publisher",&endpoint,&client.pid.to_string(),&client.created_at.to_string(),"25000"]).creation_flags(0x08000000).env_clear().stdin(Stdio::from(read)).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
                    let mut metadata=String::new();io::BufReader::new(process.stdout.take().unwrap()).read_line(&mut metadata)?;
                    let fields:Vec<_>=metadata.split_whitespace().collect();if fields.len()!=3||fields[0]!="PUBLISHER"{return Err(io::Error::other("canary_publisher_refused"))}
                    let current=request(sg,dg,"CURRENT")?;let current:Vec<_>=current.split(' ').collect();
                    let directories=request(sg,dg,"DIRECTORIES")?;let directories:Vec<_>=directories.split(' ').collect();
                    let data=std::path::Path::new(&args[2]).parent().ok_or_else(||io::Error::other("canary_task_root_absent"))?.join("data/engine");
                    let data_pins=supervisor::reviewed_artifact::pin_path(&data)?;let data_id=supervisor::windows_owner::held_file_identity(data_pins.first().ok_or_else(||io::Error::other("canary_data_identity_absent"))?)?.1;
                    let canary="SYNTHETIC-only-Canary";
                    write.write_all(format!("DEEPSEEK1\t{}\t{}\t{}\t{}\n{}\n",p[1],p[2],p[3],canary.len(),canary).as_bytes())?;
                    // The actual owner begins fetching before ARM_CANARY closes this native input.
                    write.write_all(format!("ARM1\t{}\t{}\t{}\t{}\t{data_id}\t{}\t{}\t{}\n",owner.pid,owner.created_at,directories[3],directories[4],current[3],current[4],p[4]).as_bytes())?;
                    publisher=Some(CanaryPublisher{child:process,input:Some(write)});
                    format!("PUBLISHER {endpoint} {} {}",fields[1],fields[2])
                },
                "ARM_CANARY" if p.len()==1=>{drop(publisher.as_mut().ok_or_else(||io::Error::other("canary_publisher_absent"))?.input.take());"ARMED".into()},
                "KEY_WAIT_START" if p.len()==5&&key_wait.is_none()=>{
                    let endpoint=format!("{pipe}-acceptance-key");let owner=owner.clone();let frame=format!("KEY_WAIT {} {} {} {}",p[1],p[2],p[3],p[4]);
                    let(send,receive)=std::sync::mpsc::sync_channel(1);std::thread::spawn(move||{let result=private_owner_request(&endpoint,&owner,&frame,Instant::now()+Duration::from_secs(10)).unwrap_or_else(|_|"KEY_REFUSED".into());let _=send.send(result);});key_wait=Some(receive);"WAITING".into()
                },
                "NORMAL_WAIT_START" if p.len()==5&&key_wait.is_none()=>{
                    let endpoint=format!("{pipe}-normal-key");let owner=owner.clone();let frame=format!("NORMAL_KEY_WAIT {} {} {} {}",p[1],p[2],p[3],p[4]);
                    let(send,receive)=std::sync::mpsc::sync_channel(1);std::thread::spawn(move||{let result=private_owner_request(&endpoint,&owner,&frame,Instant::now()+Duration::from_secs(10)).unwrap_or_else(|_|"NORMAL_KEY_REFUSED".into());let _=send.send(result);});key_wait=Some(receive);"WAITING".into()
                },
                "KEY_WAIT_RESULT" if p.len()==1=>key_wait.take().ok_or_else(||io::Error::other("canary_wait_absent"))?.recv_timeout(Duration::from_secs(11)).map_err(|_|io::Error::other("canary_wait_deadline"))?,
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
                // A newly copied measured runtime can still be attaching during the short legacy probe wait.
                // Match the existing controller's bounded 25-second wait; no owner deadline or authority changes.
                "NORMAL_CONTROLLER_WAIT" if p.len()==3=>private_owner_request(
                    &format!("{pipe}-controller"),&owner,&format!("WAIT {} {}",p[1],p[2]),Instant::now()+Duration::from_secs(25)
                ).unwrap_or_else(|_|"REFUSED".into()),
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
