#![windows_subsystem = "windows"]
//! Three actual retained roles and protected pipes. Synthetic constants never leave private response memory.
#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]mod native;
use native::{normal_provider::{FixedReferences,NormalScope},windows_owner::{private_owner_request,self_identity,process_identity,Descriptor,ProcessIdentity}};
use std::{ffi::c_void,fs::File,io::{self,BufRead,Read,Write},os::windows::{io::{AsRawHandle,FromRawHandle},process::CommandExt},process::{Child,Command,Stdio},time::{Duration,Instant}};
fn scope()->NormalScope{NormalScope{nonce:"1".repeat(64),manifest_digest:"2".repeat(64),source_directory_file_id:"3".repeat(48),deployment_directory_file_id:"4".repeat(48),data_directory_file_id:"5".repeat(48),source_generation:1,deployment_generation:2,launch_key:"6".repeat(64),references:FixedReferences::Both}}
struct Owned(Child);impl Drop for Owned{fn drop(&mut self){let _=self.0.kill();let _=self.0.wait();}}
fn pair()->io::Result<(File,File)>{#[link(name="kernel32")]unsafe extern "system"{fn CreatePipe(read:*mut *mut c_void,write:*mut *mut c_void,attributes:*const native::windows_owner::SecurityAttributes,size:u32)->i32;}let descriptor=Descriptor::new(false)?;let mut read=std::ptr::null_mut();let mut write=std::ptr::null_mut();if unsafe{CreatePipe(&mut read,&mut write,&descriptor.attributes(),4096)}==0{return Err(io::Error::last_os_error())}Ok(unsafe{(File::from_raw_handle(read),File::from_raw_handle(write))})}
fn line(child:&mut Child)->io::Result<String>{let mut line=String::new();io::BufReader::new(child.stdout.take().unwrap()).take(257).read_line(&mut line)?;Ok(line)}
fn hex(bytes:&[u8])->String{bytes.iter().map(|b|format!("{b:02x}")).collect()}
fn clean()->io::Result<()>{for key in ["DEEPSEEK_API_KEY","OPENROUTER_API_KEY"]{if std::env::var_os(key).is_some(){return Err(io::Error::other("child_environment_not_scrubbed"))}}Ok(())}
fn main()->io::Result<()>{
    let args:Vec<_>=std::env::args().skip(1).collect();let role=args.first().map(String::as_str).unwrap_or("transfer");
    if role=="--normal-provider-publisher"{clean()?;if native::normal_provider::run_publisher(&args).is_err(){std::process::exit(1)}return Ok(())}
    if role=="--owner"{
        clean()?;let own=self_identity()?;println!("OWNER {} {}",own.pid,own.created_at);io::stdout().flush()?;
        let mut input=String::new();io::stdin().lock().take(512).read_line(&mut input)?;let p:Vec<_>=input.split_whitespace().collect();if p.len()!=4{return Err(io::Error::other("owner_input_refused"))}
        let publisher=ProcessIdentity{pid:p[1].parse().unwrap(),created_at:p[2].parse().unwrap()};let request=|frame:&str|private_owner_request(p[0],&publisher,frame,Instant::now()+Duration::from_secs(2));
        if p[3]=="stale"{let mut stale=scope();stale.deployment_generation+=1;assert_eq!(request(&stale.fetch_frame()?)?,"REFUSED");assert_eq!(request(&scope().fetch_frame()?)?,"REFUSED");return Ok(())}
        let mut wrong_birth=publisher.clone();wrong_birth.created_at+=1;assert!(private_owner_request(p[0],&wrong_birth,&scope().fetch_frame()?,Instant::now()+Duration::from_millis(300)).is_err());
        let mut response=request(&scope().fetch_frame()?)?;
        assert_eq!(response,format!("NORMAL_KEYS1 {} {}",hex(b"NORMAL_DS_SYNTHETIC"),hex(b"NORMAL_OR_SYNTHETIC")));
        unsafe{for byte in response.as_bytes_mut(){std::ptr::write_volatile(byte,0)}}
        assert_eq!(request(&scope().fetch_frame()?)?,"REFUSED");return Ok(())
    }
    let scenario=role;if !matches!(scenario,"transfer"|"stale"|"cancel"|"timeout"|"trailing"|"unknown_ref"|"oversize"|"owner_exit"){return Err(io::Error::other("case_refused"))}
    let own=self_identity()?;let executable=std::env::current_exe()?;
    let mut owner=Owned(Command::new(&executable).arg("--owner").env_clear().creation_flags(0x08000000).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?);
    let ready=line(&mut owner.0)?;let p:Vec<_>=ready.split_whitespace().collect();assert_eq!(p[0],"OWNER");let bound=ProcessIdentity{pid:p[1].parse().unwrap(),created_at:p[2].parse().unwrap()};
    let name=format!("normal-provider-{}",scope().nonce);let(read,mut input)=pair()?;
    let mut publisher=Owned(Command::new(&executable).args(["--normal-provider-publisher",&name,&own.pid.to_string(),&own.created_at.to_string(),if scenario=="timeout"{"600"}else{"6000"}]).env_clear().creation_flags(0x08000000).stdin(Stdio::from(read)).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?);
    let identity=process_identity(publisher.0.id(),publisher.0.as_raw_handle())?;assert_eq!(line(&mut publisher.0)?,format!("NORMAL_PUBLISHER {} {}\n",identity.pid,identity.created_at));
    if matches!(scenario,"cancel"|"timeout"){
        input.write_all(b"NORMAL_PROVIDER1\t")?;if scenario=="timeout"{std::thread::sleep(Duration::from_millis(750));}drop(input);assert!(!publisher.0.wait()?.success());println!("INPUT_CANCEL_TIMEOUT_REFUSED");return Ok(())
    }
    let reference=if scenario=="unknown_ref"{"other_env"}else{scope().references.wire()};
    writeln!(input,"NORMAL_PROVIDER1\t{}\t{}\t{reference}\t{}\t{}",scope().nonce,scope().manifest_digest,if scenario=="oversize"{4097}else{19},19)?;
    // Both constants are 19 bytes; counts and bytes travel only on the protected anonymous input.
    input.write_all(b"NORMAL_DS_SYNTHETIC\nNORMAL_OR_SYNTHETIC\n")?;
    writeln!(input,"NORMAL_ARM1\t{}\t{}\t{}\t{}\t{}\t1\t2\t{}\nNORMAL_FINISH1",bound.pid,bound.created_at,scope().source_directory_file_id,scope().deployment_directory_file_id,scope().data_directory_file_id,scope().launch_key)?;
    if scenario=="trailing"{input.write_all(b"EXTRA\n")?}drop(input);
    if matches!(scenario,"trailing"|"unknown_ref"|"oversize"){assert!(!publisher.0.wait()?.success());println!("STRICT_FRAME_REFUSED");return Ok(())}
    if scenario=="owner_exit"{drop(owner);std::thread::sleep(Duration::from_millis(100));let result=private_owner_request(&name,&identity,&scope().fetch_frame()?,Instant::now()+Duration::from_millis(500));assert!(result.is_err()||result.is_ok_and(|value|value=="REFUSED"));println!("OWNER_EXIT_REFUSED");return Ok(())}
    // The outer itself is the wrong fetch role. Refusal must not consume the rightful native owner slot.
    assert_eq!(private_owner_request(&name,&identity,&scope().fetch_frame()?,Instant::now()+Duration::from_secs(2))?,"REFUSED");
    writeln!(owner.0.stdin.as_mut().unwrap(),"{name} {} {} {scenario}",identity.pid,identity.created_at)?;owner.0.stdin.take();
    // stdout was taken for its readiness line. The final owner assertion is its actual exit code.
    assert!(owner.0.wait()?.success());let mut errors=String::new();owner.0.stderr.take().unwrap().take(1024).read_to_string(&mut errors)?;assert!(errors.is_empty());
    println!("NORMAL_PRIVATE_CUSTODY_CONFIRMED");Ok(())
}
