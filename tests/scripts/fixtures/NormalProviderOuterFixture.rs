#![windows_subsystem="windows"]
//! Test-only native normal outer role. Synthetic constants only; not shipped by PrepareManagedDesktop.
#[path="../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]mod native;
use native::{reviewed_artifact::pin_path,windows_owner::{held_file_identity,private_owner_request,process_identity,self_identity,verify_restricted_root,DesktopClient,Descriptor,ProcessIdentity}};
use std::{ffi::c_void,fs::File,io::{self,BufRead,Read,Write},os::windows::{io::{AsRawHandle,FromRawHandle},process::CommandExt},path::PathBuf,process::{Child,Command,Stdio},time::{Duration,Instant}};
struct Owned(Child);impl Drop for Owned{fn drop(&mut self){let _=self.0.kill();let _=self.0.wait();}}
fn refused()->io::Error{io::Error::other("normal_test_outer_refused")}
fn pair()->io::Result<(File,File)>{#[link(name="kernel32")]unsafe extern "system"{fn CreatePipe(read:*mut *mut c_void,write:*mut *mut c_void,attributes:*const native::windows_owner::SecurityAttributes,size:u32)->i32;}let descriptor=Descriptor::new(false)?;let mut read=std::ptr::null_mut();let mut write=std::ptr::null_mut();if unsafe{CreatePipe(&mut read,&mut write,&descriptor.attributes(),4096)}==0{return Err(refused())}Ok(unsafe{(File::from_raw_handle(read),File::from_raw_handle(write))})}
fn line()->io::Result<String>{let mut line=String::new();io::stdin().lock().take(2049).read_line(&mut line)?;if line.len()>2048||!line.ends_with('\n'){return Err(refused())}Ok(line)}
fn main()->io::Result<()>{
    let args:Vec<_>=std::env::args().skip(1).collect();if args.len()!=4&&!(args.len()==5&&args[4]=="empty"){return Err(refused())}
    let helper=PathBuf::from(&args[0]);let root=PathBuf::from(&args[1]);verify_restricted_root(&root)?;let _pins=pin_path(&root)?;let own=self_identity()?;let endpoint=format!("normal-provider-{}",args[2]);
    let(read,mut input)=pair()?;
    let mut publisher=Owned(Command::new(&helper).args(["--normal-provider-publisher",&endpoint,&own.pid.to_string(),&own.created_at.to_string(),"25000"]).env_clear().current_dir(&root).creation_flags(0x08000000).stdin(Stdio::from(read)).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?);
    let identity=process_identity(publisher.0.id(),publisher.0.as_raw_handle())?;let publisher_client=DesktopClient::open(&identity)?;if !publisher_client.same_image_file(&File::open(&helper)?)?{return Err(refused())}
    let mut ready=String::new();io::BufReader::new(publisher.0.stdout.take().unwrap()).take(257).read_line(&mut ready)?;if ready!=format!("NORMAL_PUBLISHER {} {}\n",identity.pid,identity.created_at){return Err(refused())}
    if args.len()==5{writeln!(input,"NORMAL_PROVIDER1\t{}\t{}\tdeepseek_env,openrouter_env\t0\t0\n\n",args[2],args[3])?;}else{writeln!(input,"NORMAL_PROVIDER1\t{}\t{}\tdeepseek_env,openrouter_env\t19\t19\nNORMAL_DS_SYNTHETIC\nNORMAL_OR_SYNTHETIC",args[2],args[3])?;}input.flush()?;
    println!("PUBLISHER {endpoint} {} {} {} {}",identity.pid,identity.created_at,own.pid,own.created_at);io::stdout().flush()?;
    let arm=line()?;let p:Vec<_>=arm.trim_end_matches('\n').split(' ').collect();if p.len()!=10||p[0]!="ARM"{return Err(refused())}
    let owner=ProcessIdentity{pid:p[2].parse().map_err(|_|refused())?,created_at:p[3].parse().map_err(|_|refused())?};let owner_client=DesktopClient::open(&owner)?;if !owner_client.same_image(&publisher_client){return Err(refused())}
    let source=pin_path(&root.join("source"))?;let deployment=pin_path(&root.join("deployment"))?;let data=pin_path(&root.join("data"))?;
    let ids=[held_file_identity(&source[0])?.1,held_file_identity(&deployment[0])?.1,held_file_identity(&data[0])?.1];if ids.iter().map(String::as_str).ne(p[7..10].iter().copied()){return Err(refused())}
    if private_owner_request(p[1],&owner,&format!("OWNER1\t{}\t{}\t3000\tCURRENT",p[4],p[5]),Instant::now()+Duration::from_secs(3))?!=format!("LEASE {} {} {} {}",owner.pid,owner.created_at,p[4],p[5]){return Err(refused())}
    writeln!(input,"NORMAL_ARM1\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\nNORMAL_FINISH1",owner.pid,owner.created_at,p[7],p[8],p[9],p[4],p[5],p[6])?;drop(input);println!("ARMED");io::stdout().flush()?;
    if line()?.trim_end_matches('\n')!="FINISH"{return Err(refused())}drop(publisher);println!("CLOSED");Ok(())
}
