#![cfg_attr(windows, windows_subsystem = "windows")]
//! Task-only outer acceptance driver. Never a production installer or renderer command.
//! Synthetic mode reads no provider reference. The authorized-reference mode must only
//! be invoked after independent review of the complete matching native/app fixture.
#[path = "../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
#[cfg(windows)]
fn run() -> std::io::Result<()> {
    use native::{reviewed_artifact::{pin_path,random_reference,ReviewedArtifact},windows_owner::{held_file_identity,private_owner_request,self_identity,process_identity,verify_restricted_root,DesktopClient,Descriptor,ProcessIdentity}};
    use std::{ffi::c_void,fs::File,io::{self,BufRead,Read,Write},os::windows::{io::{AsRawHandle,FromRawHandle},process::CommandExt},path::{Path,PathBuf},process::{Child,Command,Stdio},sync::mpsc,time::{Duration,Instant}};
    fn refused()->io::Error{io::Error::other("acceptance_outer_refused")}
    fn opaque(value:&str,size:usize)->bool{value.len()==size&&value.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))}
    fn positive(value:&str)->io::Result<u64>{let number=value.parse::<u64>().map_err(|_|refused())?;if number==0||number.to_string()!=value{return Err(refused())}Ok(number)}
    struct Secret(Vec<u8>);impl Drop for Secret{fn drop(&mut self){for byte in &mut self.0{unsafe{std::ptr::write_volatile(byte,0)}}std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);}}
    struct Publisher(Child);impl Drop for Publisher{fn drop(&mut self){let _=self.0.kill();let _=self.0.wait();}}
    fn input_pair()->io::Result<(File,File)>{
        #[link(name="kernel32")]unsafe extern "system"{fn CreatePipe(read:*mut *mut c_void,write:*mut *mut c_void,attributes:*const native::windows_owner::SecurityAttributes,size:u32)->i32;}
        let descriptor=Descriptor::new(false)?;let mut read=std::ptr::null_mut();let mut write=std::ptr::null_mut();
        if unsafe{CreatePipe(&mut read,&mut write,&descriptor.attributes(),4096)}==0{return Err(refused())}Ok(unsafe{(File::from_raw_handle(read),File::from_raw_handle(write))})
    }
    let args:Vec<_>=std::env::args().skip(1).collect();
    // helper, helper digest, task root, engine manifest digest, config digest, task nonce, mode.
    if args.len()!=7||!opaque(&args[1],64)||!opaque(&args[3],64)||!opaque(&args[4],64)||!opaque(&args[5],64)||!matches!(args[6].as_str(),"synthetic"|"authorized_reference"){return Err(refused())}
    let deadline=Instant::now()+Duration::from_secs(30);
    let root=PathBuf::from(&args[2]);verify_restricted_root(&root)?;let root=root.canonicalize()?;
    let _root_pins=pin_path(&root)?;
    let helper=ReviewedArtifact{path:PathBuf::from(&args[0]),digest:args[1].clone()};let _helper_pin=helper.pin(deadline)?;
    let own=self_identity()?;
    let secret=Secret(if args[6]=="synthetic"{b"SYNTHETIC-only-Canary".to_vec()}else{
        // Exactly the existing authorized env reference, with no arbitrary lookup,
        // config-file secret, environment map or desktop inheritance fallback.
        let value=std::env::var("DEEPSEEK_API_KEY").map_err(|_|refused())?;
        // This driver is still single threaded. Remove only its own inherited entry;
        // the OS/runtime may retain prior memory until this process exits.
        unsafe{std::env::remove_var("DEEPSEEK_API_KEY")};value.into_bytes()
    });
    if secret.0.is_empty()||secret.0.len()>4096||!secret.0.iter().all(|byte|(33..=126).contains(byte)){return Err(refused())}
    let (read,mut input)=input_pair()?;let endpoint=format!("acceptance-key-{}",random_reference()?);
    let mut publisher=Publisher(Command::new(&helper.path).args(["--acceptance-publisher",&endpoint,&own.pid.to_string(),&own.created_at.to_string(),"30000"]).env_clear().current_dir(&root).creation_flags(0x08000000).stdin(Stdio::from(read)).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?);
    let birth=process_identity(publisher.0.id(),publisher.0.as_raw_handle())?;
    let actual=DesktopClient::open(&birth)?;
    let output=publisher.0.stdout.take().ok_or_else(refused)?;let(send,receive)=mpsc::sync_channel(1);
    std::thread::spawn(move||{let mut metadata=String::new();let result=io::BufReader::new(output).take(257).read_line(&mut metadata).map(|_|metadata);let _=send.send(result);});
    let metadata=receive.recv_timeout(Duration::from_secs(3)).map_err(|_|refused())??;
    if metadata.trim_end()!=format!("PUBLISHER {} {}",birth.pid,birth.created_at)||!actual.is_running(){return Err(refused())}
    write!(input,"DEEPSEEK1\t{}\t{}\t{}\t{}\n",args[5],args[3],args[4],secret.0.len())?;input.write_all(&secret.0)?;input.write_all(b"\n")?;input.flush()?;drop(secret);
    println!("PUBLISHER {endpoint} {} {}",birth.pid,birth.created_at);io::stdout().flush()?;
    // Public arm metadata only. The bounded reader never receives a credential.
    let(send,receive)=mpsc::sync_channel(1);
    std::thread::spawn(move||{
        let mut bytes=Vec::new();for byte in io::stdin().lock().bytes(){match byte{Ok(b'\n')=>{let frame=String::from_utf8(std::mem::take(&mut bytes)).map_err(|_|refused());if send.send(frame).is_err(){break}},Ok(byte)if bytes.len()<2048&&byte!=b'\r'&&(32..=126).contains(&byte)=>bytes.push(byte),_=>{let _=send.send(Err(refused()));break}}}
    });
    let frame=receive.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|_|refused())??;
    let p:Vec<_>=frame.split(' ').collect();
    if p.len()!=13||p[0]!="ARM1"||p[10]!=args[5]||p[11]!=args[3]||p[12]!=args[4]||!opaque(p[6],64)||!opaque(p[7],48)||!opaque(p[8],48)||!opaque(p[9],48){return Err(refused())}
    let owner=ProcessIdentity{pid:u32::try_from(positive(p[2])?).map_err(|_|refused())?,created_at:positive(p[3])?};
    let owner_client=DesktopClient::open(&owner)?;if !owner_client.same_image(&actual)||!owner_client.is_running(){return Err(refused())}
    let(sg,dg)=(positive(p[4])?,positive(p[5])?);if sg>9_007_199_254_740_991||dg>9_007_199_254_740_991{return Err(refused())}
    let source=root.join("source");let deployment=root.join("deployment");verify_restricted_root(&source)?;verify_restricted_root(&deployment)?;
    let _source_pins=pin_path(&source)?;let _deployment_pins=pin_path(&deployment)?;
    let data=root.join("data/engine");verify_restricted_root(&data)?;let _data_pins=pin_path(&data)?;
    let(data_path,data_id)=held_file_identity(_data_pins.first().ok_or_else(refused)?)?;
    let(source_path,source_id)=held_file_identity(_source_pins.first().ok_or_else(refused)?)?;let(deployment_path,deployment_id)=held_file_identity(_deployment_pins.first().ok_or_else(refused)?)?;
    if !source_path.starts_with(&root)||!deployment_path.starts_with(&root)||!data_path.starts_with(&root)||source_id!=p[7]||deployment_id!=p[8]||data_id!=p[9]||source_id==deployment_id||data_id==source_id||data_id==deployment_id{return Err(refused())}
    let query=|kind:&str|private_owner_request(p[1],&owner,&format!("OWNER1\t{sg}\t{dg}\t3000\t{kind}"),std::cmp::min(deadline,Instant::now()+Duration::from_secs(3)));
    if query("CURRENT")?!=format!("LEASE {} {} {sg} {dg}",owner.pid,owner.created_at){return Err(refused())}
    let directories=query("DIRECTORIES")?;let directories:Vec<_>=directories.split(' ').collect();
    if directories.len()!=6||directories[0]!="DIRECTORIES"||directories[3]!=source_id||directories[4]!=deployment_id||directories[5]!=format!("deployment:{deployment_id}"){return Err(refused())}
    writeln!(input,"ARM1\t{}\t{}\t{source_id}\t{deployment_id}\t{data_id}\t{sg}\t{dg}\t{}",owner.pid,owner.created_at,p[6])?;input.flush()?;drop(input);
    println!("ARMED");io::stdout().flush()?;
    // FINISH is sent only after the actual model child/SDK startup is observed. EOF,
    // malformed control, timeout or cancellation stops the exact publisher child.
    let finish=receive.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|_|refused())??;
    if finish!="FINISH"||!owner_client.is_running()||!Path::new(&args[0]).is_absolute(){return Err(refused())}
    drop(publisher);println!("OUTER_CLOSED");Ok(())
}
fn main(){
    #[cfg(windows)]if run().is_ok(){return}
    eprintln!("acceptance_outer_refused");std::process::exit(1);
}
