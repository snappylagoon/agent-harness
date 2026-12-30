#![cfg_attr(windows, windows_subsystem = "windows")]

#[path = "../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
#[path = "IsolatedLaunch.rs"]
mod isolated_launch;
#[cfg(windows)]
#[path = "DesktopDataDirectory.rs"]
mod desktop_data_directory;
#[allow(dead_code)]
#[path = "../../apps/agent-harness-app/src-tauri/src/desktop_startup_diagnostics.rs"]
mod startup_diagnostics;
mod installation { include!(env!("NORMAL_PROVIDER_BUILD_SOURCE")); }
#[repr(u8)]enum StartupStage{Installation,Data,Publisher,Desktop,Arm,Consume,ConsumeFrame,ConsumeImage,ConsumeObserve,Observed}
static STAGE:std::sync::atomic::AtomicU8=std::sync::atomic::AtomicU8::new(0);
fn stage(value:StartupStage){STAGE.store(value as u8,std::sync::atomic::Ordering::Relaxed);}
fn stage_name()->&'static str{match STAGE.load(std::sync::atomic::Ordering::Relaxed){0=>"installation",1=>"data",2=>"publisher",3=>"desktop",4=>"arm",5=>"consume",6=>"consume_frame",7=>"consume_image",8=>"consume_observe",9=>"observed",_=>"unknown"}}
#[cfg(windows)]
fn run()->std::io::Result<()> {
    use native::{normal_provider::{FixedReferences,NormalClosure,NormalFile},reviewed_artifact::{digest,pin_path,random_reference,ReviewedArtifact},windows_owner::{create_restricted_root,held_file_identity,private_owner_request,process_identity,self_identity,verify_restricted_root,DesktopClient,Descriptor,ProcessIdentity}};
    use std::{ffi::c_void,fs::{File,OpenOptions},io::{self,BufRead,Read,Write},os::windows::{fs::{MetadataExt,OpenOptionsExt},io::{AsRawHandle,FromRawHandle},process::CommandExt},path::{Path,PathBuf},process::{Child,Command,Stdio},sync::mpsc,time::{Duration,Instant}};
    fn refused()->io::Error{io::Error::other("normal_desktop_outer_refused")}
    fn positive(value:&str)->io::Result<u64>{let number=value.parse::<u64>().map_err(|_|refused())?;if number==0||number.to_string()!=value{return Err(refused())}Ok(number)}
    struct Secret(Vec<u8>);impl Drop for Secret{fn drop(&mut self){for byte in &mut self.0{unsafe{std::ptr::write_volatile(byte,0)}}std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);}}
    // A rebuild starts under the scrubbed desktop. Consult only the two manifest-approved
    // user variables here, after resource verification, never from the build or renderer.
    fn provider_key(name: &str) -> io::Result<Secret> {
        match std::env::var(name) {
            Ok(value) => return Ok(Secret(value.into_bytes())),
            Err(std::env::VarError::NotPresent) => {}
            Err(_) => return Err(refused()),
        }
        if !isolated_launch::registry_fallback_allowed(std::env::var_os("AGENT_HARNESS_ISOLATED_DESKTOP").as_deref()) {
            return Ok(Secret(Vec::new()));
        }
        #[link(name = "advapi32")]
        unsafe extern "system" {
            fn RegGetValueW(key: isize, subkey: *const u16, name: *const u16, flags: u32,
                kind: *mut u32, data: *mut c_void, size: *mut u32) -> i32;
        }
        const CURRENT_USER: isize = 0x80000001u32 as i32 as isize;
        const REG_SZ_ONLY: u32 = 2;
        let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
        let mut buffer = [0u16; 4097];
        let mut size = std::mem::size_of_val(&buffer) as u32;
        let status = unsafe {
            RegGetValueW(CURRENT_USER, wide("Environment").as_ptr(), wide(name).as_ptr(),
                REG_SZ_ONLY, std::ptr::null_mut(), buffer.as_mut_ptr().cast(), &mut size)
        };
        let result = match status {
            2 => Ok(Secret(Vec::new())), // ERROR_FILE_NOT_FOUND
            0 if size >= 2 && size % 2 == 0 => {
                let text = &buffer[..size as usize / 2 - 1];
                if text.iter().all(|c| (33..=126).contains(c)) {
                    Ok(Secret(text.iter().map(|c| *c as u8).collect()))
                } else { Err(refused()) }
            }
            _ => Err(refused()),
        };
        for unit in &mut buffer { unsafe { std::ptr::write_volatile(unit, 0) } }
        result
    }
    struct Publisher(Child);impl Drop for Publisher{fn drop(&mut self){let _=self.0.kill();let _=self.0.wait();}}
    struct PendingApp(Option<Child>);impl Drop for PendingApp{fn drop(&mut self){if let Some(child)=&mut self.0{let _=child.kill();let _=child.wait();}}}
    fn input_pair()->io::Result<(File,File)>{
        #[link(name="kernel32")]unsafe extern "system"{fn CreatePipe(read:*mut *mut c_void,write:*mut *mut c_void,attributes:*const native::windows_owner::SecurityAttributes,size:u32)->i32;}
        let descriptor=Descriptor::new(false)?;let mut read=std::ptr::null_mut();let mut write=std::ptr::null_mut();
        if unsafe{CreatePipe(&mut read,&mut write,&descriptor.attributes(),4096)}==0{return Err(refused())}Ok(unsafe{(File::from_raw_handle(read),File::from_raw_handle(write))})
    }
    fn fixed_file(value:(&str,&str,u64))->NormalFile{NormalFile{path:value.0.into(),digest:value.1.into(),bytes:value.2}}
    fn app_command(path:&Path,data:&Path,system:&std::ffi::OsStr)->Command{
        let mut command=Command::new(path);command.env_clear().env("SystemRoot",system).env("AGENT_HARNESS_DATA_DIR",data).creation_flags(0x08000000).current_dir(path.parent().unwrap());
        if std::env::var_os(startup_diagnostics::ENABLE_ENV).as_deref()==Some(std::ffi::OsStr::new("1")){command.env(startup_diagnostics::ENABLE_ENV,"1");}
        for name in ["APPDATA","LOCALAPPDATA","TEMP","TMP"]{if let Some(value)=std::env::var_os(name){command.env(name,value);}}command
    }
    startup_diagnostics::record(startup_diagnostics::Stage::OuterLaunch);
    if std::env::args_os().count()!=1{return Err(refused())}
    stage(StartupStage::Installation);
    let deadline=Instant::now()+Duration::from_secs(30);
    startup_diagnostics::record(startup_diagnostics::Stage::OuterDeadlineStarted);
    let own=self_identity()?;
    let executable=std::env::current_exe()?.canonicalize()?;let root=executable.parent().ok_or_else(refused)?;
    if executable.file_name()!=Some(std::ffi::OsStr::new("normal-outer.exe"))||root.parent().and_then(Path::file_name)!=Some(std::ffi::OsStr::new("managed")){return Err(refused())}
    let _root_pins=pin_path(root)?;
    let outer_digest=digest(&mut File::open(&executable)?,deadline)?;
    let references=FixedReferences::parse(installation::REFERENCES)?;
    let mut closure=NormalClosure{manifest:ReviewedArtifact{path:root.join("normal-engine.json"),digest:String::new()},build_id:installation::BUILD_ID.into(),outer:NormalFile{path:"normal-outer.exe".into(),digest:outer_digest,bytes:std::fs::metadata(&executable)?.len()},runtime:fixed_file(installation::RUNTIME),entry:fixed_file(installation::ENTRY),assets:installation::ASSETS.iter().copied().map(fixed_file).collect(),references,data_directory:PathBuf::new()};
    closure.manifest.digest=digest(&mut File::open(&closure.manifest.path)?,deadline)?;
    let _closure_pins=closure.pin_resources(deadline)?;
    let helper=ReviewedArtifact{path:root.join("owner.exe"),digest:installation::HELPER_DIGEST.into()};let _helper_pin=helper.pin(deadline)?;
    let app_path=root.parent().and_then(Path::parent).ok_or_else(refused)?.join("agent-harness-app.exe");
    let app=ReviewedArtifact{path:app_path.clone(),digest:digest(&mut File::open(&app_path)?,deadline)?};let _app_pin=app.pin(deadline)?;
    let system=native::windows_owner::trusted_system_root()?;
    stage(StartupStage::Data);
    let data=match std::env::var_os("AGENT_HARNESS_DATA_DIR"){Some(value)if !value.is_empty()=>PathBuf::from(value),_=>{
        #[repr(C)]struct Guid(u32,u16,u16,[u8;8]);
        #[link(name="shell32")]unsafe extern "system"{fn SHGetKnownFolderPath(id:*const Guid,flags:u32,token:*mut c_void,path:*mut *mut u16)->i32;}
        #[link(name="ole32")]unsafe extern "system"{fn CoTaskMemFree(value:*mut c_void);}
        let id=Guid(0x3eb685db,0x65f9,0x4cf6,[0xa0,0x3a,0xe3,0xef,0x65,0x72,0x9f,0x3d]);let mut pointer=std::ptr::null_mut();if unsafe{SHGetKnownFolderPath(&id,0,std::ptr::null_mut(),&mut pointer)}<0||pointer.is_null(){return Err(refused())}let mut length=0;while length<32768&&unsafe{*pointer.add(length)}!=0{length+=1}let value=if length<32768{String::from_utf16(unsafe{std::slice::from_raw_parts(pointer,length)}).map_err(|_|refused())}else{Err(refused())};unsafe{CoTaskMemFree(pointer.cast())};PathBuf::from(value?).join(installation::APP_IDENTIFIER)
    }};
    let _data_pins=desktop_data_directory::create_data(&data)?;
    let data=data.canonicalize()?;let data_pins=pin_path(&data)?;let data_id=held_file_identity(data_pins.first().ok_or_else(refused)?)?.1;
    let custody=data.join("managed-desktop");if !custody.exists(){create_restricted_root(&custody)?}verify_restricted_root(&custody)?;let _custody=pin_path(&custody)?;
    let _intent=OpenOptions::new().read(true).write(true).create(true).truncate(false).share_mode(0).custom_flags(0x00200000).open(custody.join("normal-startup.lock"))?;
    native::windows_owner::verify_private_file(&_intent)?;
    if !_intent.metadata()?.is_file()||_intent.metadata()?.file_attributes()&0x400!=0||held_file_identity(&_intent)?.0!=custody.join("normal-startup.lock").canonicalize()?{return Err(refused())}
    if custody.join("deployment/native-desktop-registration.json").exists(){
        let child=app_command(&app_path,&data,&system).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::inherit()).spawn()?;
        let identity=process_identity(child.id(),child.as_raw_handle())?;println!("NORMAL_DESKTOP_RECONNECTED {} {}",identity.pid,identity.created_at);return Ok(())
    }
    let nonce=random_reference()?;let publisher_name=format!("normal-provider-{nonce}");
    stage(StartupStage::Publisher);
    let deepseek=if matches!(references,FixedReferences::Deepseek|FixedReferences::Both){provider_key("DEEPSEEK_API_KEY")?}else{Secret(Vec::new())};
    let openrouter=if matches!(references,FixedReferences::Openrouter|FixedReferences::Both){provider_key("OPENROUTER_API_KEY")?}else{Secret(Vec::new())};
    unsafe{std::env::remove_var("DEEPSEEK_API_KEY");std::env::remove_var("OPENROUTER_API_KEY");}
    if [&deepseek.0,&openrouter.0].iter().any(|value|value.len()>4096||!value.iter().all(|byte|(33..=126).contains(byte))){return Err(refused())}
    let (read,mut input)=input_pair()?;
    let mut publisher=Publisher(Command::new(&helper.path).args(["--normal-provider-publisher",&publisher_name,&own.pid.to_string(),&own.created_at.to_string(),"30000"]).env_clear().env("SystemRoot",&system).current_dir(&custody).creation_flags(0x08000000).stdin(Stdio::from(read)).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?);
    let publisher_identity=process_identity(publisher.0.id(),publisher.0.as_raw_handle())?;let publisher_client=DesktopClient::open(&publisher_identity)?;
    if !publisher_client.same_image_file(&File::open(&helper.path)?)?{return Err(refused())}
    let output=publisher.0.stdout.take().ok_or_else(refused)?;let(send,receive)=mpsc::sync_channel(1);
    std::thread::spawn(move||{let mut line=String::new();let result=io::BufReader::new(output).take(257).read_line(&mut line).map(|_|line);let _=send.send(result);});
    if receive.recv_timeout(Duration::from_secs(3)).map_err(|_|refused())??!=format!("NORMAL_PUBLISHER {} {}\n",publisher_identity.pid,publisher_identity.created_at){return Err(refused())}
    writeln!(input,"NORMAL_PROVIDER1\t{nonce}\t{}\t{}\t{}\t{}",closure.manifest.digest,references.wire(),deepseek.0.len(),openrouter.0.len())?;input.write_all(&deepseek.0)?;input.write_all(b"\n")?;input.write_all(&openrouter.0)?;input.write_all(b"\n")?;input.flush()?;
    drop(deepseek);drop(openrouter);
    let (read,mut parent_input)=input_pair()?;
    stage(StartupStage::Desktop);
    let mut desktop=PendingApp(Some(app_command(&app_path,&data,&system).stdin(Stdio::from(read)).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn()?));
    startup_diagnostics::record(startup_diagnostics::Stage::OuterDesktopSpawned);
    let desktop_identity=process_identity(desktop.0.as_ref().unwrap().id(),desktop.0.as_ref().unwrap().as_raw_handle())?;let desktop_client=DesktopClient::open(&desktop_identity)?;
    if !desktop_client.same_image_file(&File::open(&app_path)?)?{return Err(refused())}
    writeln!(parent_input,"NORMAL_PARENT1\t{}\t{}\t{publisher_name}\t{}\t{}\t{nonce}\t{}",own.pid,own.created_at,publisher_identity.pid,publisher_identity.created_at,closure.manifest.digest)?;drop(parent_input);
    startup_diagnostics::record(startup_diagnostics::Stage::OuterParentSent);
    let output=desktop.0.as_mut().unwrap().stdout.take().ok_or_else(refused)?;let(send,receive)=mpsc::sync_channel(1);
    std::thread::spawn(move||{let mut input=io::BufReader::new(output);loop{let mut bytes=Vec::new();let result=(&mut input).take(2049).read_until(b'\n',&mut bytes);if !matches!(&result,Ok(1..=2048))||bytes.last()!=Some(&b'\n'){startup_diagnostics::record(if result.is_err(){startup_diagnostics::Stage::DesktopStreamIo}else if bytes.is_empty(){startup_diagnostics::Stage::DesktopStreamEof}else{startup_diagnostics::Stage::DesktopStreamBounds});let _=send.send(Err(refused()));break}let result=String::from_utf8(bytes).map_err(|_|{startup_diagnostics::record(startup_diagnostics::Stage::DesktopStreamUtf8);refused()});if send.send(result).is_err(){break}}});
    startup_diagnostics::record(startup_diagnostics::Stage::OuterWaitArm);
    let frame=match receive.recv_timeout(deadline.saturating_duration_since(Instant::now())){
        Ok(result)=>result?,
        Err(mpsc::RecvTimeoutError::Timeout)=>{startup_diagnostics::record(startup_diagnostics::Stage::OuterArmTimeout);return Err(refused())},
        Err(mpsc::RecvTimeoutError::Disconnected)=>{startup_diagnostics::record(startup_diagnostics::Stage::OuterArmChannelClosed);return Err(refused())},
    };
    let p:Vec<_>=frame.trim_end_matches('\n').split(' ').collect();
    startup_diagnostics::record(startup_diagnostics::Stage::OuterFirstFrame);
    stage(StartupStage::Arm);
    if p.len()!=12||p[0]!="NORMAL_ARM1"{startup_diagnostics::record(startup_diagnostics::Stage::OuterArmMalformed);return Err(refused())}
    if p[10]!=nonce||p[11]!=closure.manifest.digest||p[9]!=data_id||!desktop_client.is_running(){startup_diagnostics::record(startup_diagnostics::Stage::OuterArmBindingRefused);return Err(refused())}
    let owner=ProcessIdentity{pid:u32::try_from(positive(p[2])?).map_err(|_|refused())?,created_at:positive(p[3])?};let owner_client=DesktopClient::open(&owner)?;
    if !owner_client.same_image(&publisher_client)||!owner_client.is_running(){return Err(refused())}
    let(sg,dg)=(positive(p[4])?,positive(p[5])?);if sg>9007199254740991||dg>9007199254740991{return Err(refused())}
    let source=custody.join("source");let deployment=custody.join("deployment");let source_pins=pin_path(&source)?;let deployment_pins=pin_path(&deployment)?;
    let source_id=held_file_identity(source_pins.first().ok_or_else(refused)?)?.1;let deployment_id=held_file_identity(deployment_pins.first().ok_or_else(refused)?)?.1;
    if p[7]!=source_id||p[8]!=deployment_id{return Err(refused())}
    let query=|fields:&[&str]|private_owner_request(p[1],&owner,&format!("OWNER1\t{sg}\t{dg}\t3000\t{}",fields.join("\t")),std::cmp::min(deadline,Instant::now()+Duration::from_secs(3)));
    if query(&["CURRENT"])?!=format!("LEASE {} {} {sg} {dg}",owner.pid,owner.created_at){return Err(refused())}
    let directories=query(&["DIRECTORIES"])?;let dirs:Vec<_>=directories.split(' ').collect();if dirs.len()!=6||dirs[0]!="DIRECTORIES"||dirs[3]!=source_id||dirs[4]!=deployment_id||dirs[5]!=format!("deployment:{deployment_id}"){return Err(refused())}
    writeln!(input,"NORMAL_ARM1\t{}\t{}\t{source_id}\t{deployment_id}\t{data_id}\t{sg}\t{dg}\t{}\nNORMAL_FINISH1",owner.pid,owner.created_at,p[6])?;input.flush()?;drop(input);
    stage(StartupStage::Consume);
    let consumed=receive.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|_|refused())??;let c:Vec<_>=consumed.trim_end_matches('\n').split(' ').collect();
    stage(StartupStage::ConsumeFrame);
    if c.len()!=7||c[0]!="NORMAL_CONSUMED"||c[1]!=nonce||c[2]!=closure.manifest.digest||c[6]!=p[6]||!desktop_client.is_running(){return Err(refused())}
    let endpoint_generation=positive(c[5])?;if endpoint_generation>9007199254740991{return Err(refused())}
    let engine=ProcessIdentity{pid:u32::try_from(positive(c[3])?).map_err(|_|refused())?,created_at:positive(c[4])?};let engine_client=DesktopClient::open(&engine)?;
    stage(StartupStage::ConsumeImage);
    if !engine_client.same_image_file(&File::open(root.join("runtime/bun.exe"))?)?{return Err(refused())}
    stage(StartupStage::ConsumeObserve);
    if !query(&["OBSERVE",p[6]])?.starts_with(&format!("RUNNING {endpoint_generation} {} {} ",engine.pid,engine.created_at)){return Err(refused())}
    stage(StartupStage::Observed);
    drop(publisher);
    desktop.0.take();println!("NORMAL_DESKTOP_STARTED {} {}",desktop_identity.pid,desktop_identity.created_at);Ok(())
}
fn main(){#[cfg(windows)]if run().is_ok(){return}eprintln!("normal_desktop_outer_refused:{}",stage_name());std::process::exit(1);}
