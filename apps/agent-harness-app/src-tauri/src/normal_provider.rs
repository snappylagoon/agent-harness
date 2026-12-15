//! Closed normal-provider custody. This role never reads environment values and shares no acceptance slot.
use super::reviewed_artifact::{PinnedArtifact,ReviewedArtifact};
use super::windows_owner::held_file_identity;
use std::{fs::File,io,path::{Path,PathBuf},time::Instant};

fn refused()->io::Error{io::Error::other("normal_provider_refused")}
fn hex(value:&str,size:usize)->bool{value.len()==size&&value.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))}
fn wipe(value:&mut[u8]){for byte in value{unsafe{std::ptr::write_volatile(byte,0)}}std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);}

/// A fixed compiled subset, never a secret name or environment map supplied by a caller.
#[derive(Clone,Copy,PartialEq,Eq)]
pub enum FixedReferences{None,Deepseek,Openrouter,Both}
impl FixedReferences{
    pub fn parse(value:&str)->io::Result<Self>{match value{"none"=>Ok(Self::None),"deepseek_env"=>Ok(Self::Deepseek),"openrouter_env"=>Ok(Self::Openrouter),"deepseek_env,openrouter_env"=>Ok(Self::Both),_=>Err(refused())}}
    pub fn wire(self)->&'static str{match self{Self::None=>"none",Self::Deepseek=>"deepseek_env",Self::Openrouter=>"openrouter_env",Self::Both=>"deepseek_env,openrouter_env"}}
    fn json(self)->&'static str{match self{Self::None=>"[]",Self::Deepseek=>"[\"deepseek_env\"]",Self::Openrouter=>"[\"openrouter_env\"]",Self::Both=>"[\"deepseek_env\",\"openrouter_env\"]"}}
    fn deepseek(self)->bool{matches!(self,Self::Deepseek|Self::Both)}
    fn openrouter(self)->bool{matches!(self,Self::Openrouter|Self::Both)}
}
struct Secret(Vec<u8>);
impl Drop for Secret{fn drop(&mut self){wipe(&mut self.0)}}
impl Secret{fn valid(&self)->bool{self.0.len()<=4096&&self.0.iter().all(|b|(33..=126).contains(b))}}
/// No Debug/Clone/Display. Only the exact engine environment builder receives these fixed fields.
pub struct NormalCredentials{deepseek:Option<Secret>,openrouter:Option<Secret>}
impl NormalCredentials{
    pub fn from_bytes(references:FixedReferences,deepseek:Vec<u8>,openrouter:Vec<u8>)->io::Result<Self>{
        let mut deepseek=Secret(deepseek);let mut openrouter=Secret(openrouter);
        if !deepseek.valid()||!openrouter.valid(){return Err(refused())}
        let value=Self{deepseek:if deepseek.0.is_empty(){None}else{Some(Secret(std::mem::take(&mut deepseek.0)))},openrouter:if openrouter.0.is_empty(){None}else{Some(Secret(std::mem::take(&mut openrouter.0)))}};
        if value.deepseek.is_some()&&!references.deepseek()||value.openrouter.is_some()&&!references.openrouter(){return Err(refused())}Ok(value)
    }
    pub(crate) fn deepseek_bytes(&self)->Option<&[u8]>{self.deepseek.as_ref().map(|value|value.0.as_slice())}
    pub(crate) fn openrouter_bytes(&self)->Option<&[u8]>{self.openrouter.as_ref().map(|value|value.0.as_slice())}
    pub fn available(&self)->bool{self.deepseek.is_some()||self.openrouter.is_some()}
    fn response(&self)->String{
        use std::fmt::Write;
        let mut result=String::with_capacity(16416);result.push_str("NORMAL_KEYS1");
        for value in [self.deepseek_bytes(),self.openrouter_bytes()]{result.push(' ');if let Some(value)=value{for byte in value{let _=write!(result,"{byte:02x}");}}else{result.push('-');}}
        result
    }
    fn from_response(references:FixedReferences,mut response:String)->io::Result<Self>{
        let result=(||{let parts:Vec<_>=response.split(' ').collect();if parts.len()!=3||parts[0]!="NORMAL_KEYS1"{return Err(refused())}
            let decode=|value:&str|->io::Result<Secret>{if value=="-"{return Ok(Secret(vec![]))}if value.is_empty()||value.len()>8192||value.len()%2!=0||!hex(value,value.len()){return Err(refused())}let mut secret=Secret(Vec::with_capacity(value.len()/2));for pair in value.as_bytes().chunks_exact(2){secret.0.push(u8::from_str_radix(std::str::from_utf8(pair).map_err(|_|refused())?,16).map_err(|_|refused())?);}Ok(secret)};
            let mut deepseek=decode(parts[1])?;let mut openrouter=decode(parts[2])?;
            Self::from_bytes(references,std::mem::take(&mut deepseek.0),std::mem::take(&mut openrouter.0))})();
        unsafe{wipe(response.as_bytes_mut())}result
    }
}

#[derive(Clone,PartialEq,Eq)]
pub struct NormalScope{
    pub nonce:String,pub manifest_digest:String,pub source_directory_file_id:String,pub deployment_directory_file_id:String,pub data_directory_file_id:String,
    pub source_generation:u64,pub deployment_generation:u64,pub launch_key:String,pub references:FixedReferences,
}
impl NormalScope{
    pub fn validate(&self)->io::Result<()>{
        if ![&self.nonce,&self.manifest_digest,&self.launch_key].iter().all(|value|hex(value,64))||![&self.source_directory_file_id,&self.deployment_directory_file_id,&self.data_directory_file_id].iter().all(|value|hex(value,48))||self.source_directory_file_id==self.deployment_directory_file_id||self.source_directory_file_id==self.data_directory_file_id||self.deployment_directory_file_id==self.data_directory_file_id||self.source_generation==0||self.deployment_generation==0||self.source_generation>9007199254740991||self.deployment_generation>9007199254740991{return Err(refused())}Ok(())
    }
    pub fn fetch_frame(&self)->io::Result<String>{self.validate()?;Ok(format!("NORMAL_FETCH1\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",self.nonce,self.manifest_digest,self.source_directory_file_id,self.deployment_directory_file_id,self.data_directory_file_id,self.source_generation,self.deployment_generation,self.launch_key,self.references.wire()))}
}
pub struct NormalFile{pub path:String,pub digest:String,pub bytes:u64}
impl NormalFile{
    fn validate(&self)->io::Result<()>{if self.path.is_empty()||self.path.len()>1024||self.path.contains(['\\',':','\0'])||self.path.split('/').any(|p|p.is_empty()||p=="."||p=="..")||!hex(&self.digest,64)||self.bytes==0||self.bytes>128*1024*1024{return Err(refused())}Ok(())}
    fn json(&self)->io::Result<String>{self.validate()?;if !self.path.bytes().all(|b|b.is_ascii_alphanumeric()||b"/._-".contains(&b)){return Err(refused())}Ok(format!("{{\"path\":\"{}\",\"digest\":\"{}\",\"bytes\":{}}}",self.path,self.digest,self.bytes))}
    fn pin(&self,root:&Path,deadline:Instant)->io::Result<PinnedArtifact>{self.validate()?;let path=root.join(&self.path);let pin=ReviewedArtifact{path:path.clone(),digest:self.digest.clone()}.pin(deadline)?;if std::fs::metadata(path)?.len()!=self.bytes{return Err(refused())}Ok(pin)}
}
pub struct NormalClosure{pub manifest:ReviewedArtifact,pub build_id:String,pub outer:NormalFile,pub runtime:NormalFile,pub entry:NormalFile,pub assets:Vec<NormalFile>,pub references:FixedReferences,pub data_directory:PathBuf}
pub struct PinnedNormalClosure{
    pub(crate) program:PathBuf,pub(crate) script:PathBuf,pub(crate) outer_program:PathBuf,pub(crate) manifest_digest:String,pub(crate) data_directory:PathBuf,pub(crate) data_directory_file_id:String,pub(crate) references:FixedReferences,
    _data_pins:Vec<File>,_pins:Vec<PinnedArtifact>,
}
impl NormalClosure{
    pub fn canonical_manifest(&self)->io::Result<String>{
        if !hex(self.build_id.strip_suffix("-dirty").unwrap_or(&self.build_id),40)||self.outer.path!="normal-outer.exe"||self.runtime.path!="runtime/bun.exe"||self.entry.path!="engine/engine.js"||self.assets.len()>32{return Err(refused())}
        let mut names=std::collections::HashSet::new();let mut assets=vec![];
        for value in &self.assets{if !value.path.starts_with("engine/")||value.path==self.entry.path||!names.insert(value.path.to_ascii_lowercase())||value.bytes>64*1024*1024{return Err(refused())}assets.push(value.json()?);}
        Ok(format!("{{\"version\":1,\"kind\":\"normal_desktop_engine\",\"buildId\":\"{}\",\"outer\":{},\"runtime\":{},\"entry\":{},\"assets\":[{}],\"references\":{}}}",self.build_id,self.outer.json()?,self.runtime.json()?,self.entry.json()?,assets.join(","),self.references.json()))
    }
    pub fn pin_resources(&self,deadline:Instant)->io::Result<Vec<PinnedArtifact>>{
        let expected=self.canonical_manifest()?;
        if self.manifest.path.file_name()!=Some(std::ffi::OsStr::new("normal-engine.json")){return Err(refused())}
        let root=self.manifest.path.parent().ok_or_else(refused)?;
        let mut manifest=self.manifest.pin(deadline)?;
        if manifest.verified_bytes(65536)?!=expected.as_bytes(){return Err(refused())}
        let mut pins=vec![manifest,self.outer.pin(root,deadline)?,self.runtime.pin(root,deadline)?,self.entry.pin(root,deadline)?];
        for file in &self.assets{pins.push(file.pin(root,deadline)?);}
        Ok(pins)
    }
    pub fn pin(&self,deadline:Instant)->io::Result<PinnedNormalClosure>{
        let pins=self.pin_resources(deadline)?;let root=self.manifest.path.parent().ok_or_else(refused)?;
        let data=super::reviewed_artifact::pin_path(&self.data_directory)?;
        let handle=data.first().ok_or_else(refused)?;if !handle.metadata()?.is_dir(){return Err(refused())}
        let (data_directory,data_directory_file_id)=held_file_identity(handle)?;
        Ok(PinnedNormalClosure{program:root.join(&self.runtime.path),script:root.join(&self.entry.path),outer_program:root.join(&self.outer.path),manifest_digest:self.manifest.digest.clone(),data_directory,data_directory_file_id,references:self.references,_data_pins:data,_pins:pins})
    }
}

use super::windows_owner::{DesktopClient,ProcessIdentity};
use std::{sync::{Arc,Condvar,Mutex},time::Duration};
struct BoundNormal{scope:NormalScope,closure:PinnedNormalClosure,desktop:DesktopClient,outer:DesktopClient,deadline:Instant}
enum NormalState{Empty,Fetching(Arc<BoundNormal>),Ready{binding:Arc<BoundNormal>,credentials:NormalCredentials},Consumed(Arc<BoundNormal>),Revoked}
#[derive(Clone)]pub struct NormalGate(Arc<(Mutex<NormalState>,Condvar)>);
impl Default for NormalGate{fn default()->Self{Self(Arc::new((Mutex::new(NormalState::Empty),Condvar::new())))}}
pub struct ConsumedNormalGrant{_binding:Arc<BoundNormal>}
impl NormalGate{
    pub fn bind(&self,scope:NormalScope,closure:PinnedNormalClosure,publisher_name:String,publisher:ProcessIdentity,outer:ProcessIdentity,desktop:DesktopClient,deadline:Instant)->io::Result<()>{
        scope.validate()?;
        let current_identity=super::windows_owner::self_identity()?;
        if publisher_name!=format!("normal-provider-{}",scope.nonce)||publisher.pid==current_identity.pid||outer.pid==current_identity.pid||publisher.pid==outer.pid||desktop.identity().pid==publisher.pid||desktop.identity().pid==outer.pid||desktop.identity().pid==current_identity.pid||scope.manifest_digest!=closure.manifest_digest||scope.data_directory_file_id!=closure.data_directory_file_id||scope.references!=closure.references||deadline<=Instant::now()||deadline.saturating_duration_since(Instant::now())>Duration::from_secs(30){return Err(refused())}
        let publisher_client=DesktopClient::open(&publisher)?;let current=DesktopClient::open(&current_identity)?;
        let outer_client=DesktopClient::open(&outer)?;let outer_image=File::open(&closure.outer_program)?;
        if !publisher_client.same_image(&current)||!desktop.is_running()||!outer_client.is_running()||!outer_client.same_image_file(&outer_image)?{return Err(refused())}
        let binding=Arc::new(BoundNormal{scope,closure,desktop,outer:outer_client,deadline});
        {let mut state=self.0.0.lock().map_err(|_|refused())?;if !matches!(*state,NormalState::Empty){return Err(refused())}*state=NormalState::Fetching(binding.clone());}
        let exit_gate=self.clone();let exit_binding=binding.clone();std::thread::spawn(move||{
            let _=exit_binding.desktop.wait_either_exited(&exit_binding.outer,exit_binding.deadline);
            if let Ok(mut state)=exit_gate.0.0.lock(){if matches!(&*state,NormalState::Fetching(active)|NormalState::Ready{binding:active,..}if Arc::ptr_eq(active,&exit_binding)){*state=NormalState::Revoked;exit_gate.0.1.notify_all();}}
        });
        let gate=self.clone();std::thread::spawn(move||{
            let result=(||{if !publisher_client.is_running(){return Err(refused())}NormalCredentials::from_response(binding.scope.references,super::windows_owner::private_owner_request(&publisher_name,&publisher,&binding.scope.fetch_frame()?,binding.deadline)?)})();
            if let Ok(mut state)=gate.0.0.lock(){
                if matches!(&*state,NormalState::Fetching(active)if Arc::ptr_eq(active,&binding)){
                    *state=match result{Ok(credentials)if Instant::now()<binding.deadline&&binding.desktop.is_running()&&binding.outer.is_running()=>NormalState::Ready{binding:binding.clone(),credentials},_=>NormalState::Revoked};gate.0.1.notify_all();
                }
                while matches!(&*state,NormalState::Ready{binding:active,..}if Arc::ptr_eq(active,&binding)){
                    let remaining=binding.deadline.saturating_duration_since(Instant::now());if remaining.is_zero(){*state=NormalState::Revoked;gate.0.1.notify_all();break}
                    let Ok((next,_))=gate.0.1.wait_timeout(state,remaining)else{return};state=next;
                }
            }
        });Ok(())
    }
    fn binding(state:&NormalState)->Option<&Arc<BoundNormal>>{match state{NormalState::Fetching(binding)|NormalState::Ready{binding,..}|NormalState::Consumed(binding)=>Some(binding),_=>None}}
    fn matches(binding:&BoundNormal,sg:u64,dg:u64,launch:&str)->bool{binding.outer.is_running()&&binding.scope.source_generation==sg&&binding.scope.deployment_generation==dg&&binding.scope.launch_key==launch}
    pub fn wait(&self,sg:u64,dg:u64,launch:&str,caller:&ProcessIdentity,deadline:Instant)->io::Result<bool>{
        let mut state=self.0.0.lock().map_err(|_|refused())?;loop{
            let binding=Self::binding(&state).ok_or_else(refused)?;
            if !binding.desktop.accepts(caller){return Err(refused())}
            if !Self::matches(binding,sg,dg,launch){*state=NormalState::Revoked;self.0.1.notify_all();return Err(refused())}
            if Instant::now()>=deadline||Instant::now()>=binding.deadline{*state=NormalState::Revoked;self.0.1.notify_all();return Err(refused())}
            match &*state{NormalState::Ready{credentials,..}=>return Ok(credentials.available()),NormalState::Fetching(_)=>{let remaining=std::cmp::min(deadline,binding.deadline).saturating_duration_since(Instant::now());state=self.0.1.wait_timeout(state,remaining).map_err(|_|refused())?.0;},_=>return Err(refused())}
        }
    }
    pub fn revoke(&self){if let Ok(mut state)=self.0.0.lock(){*state=NormalState::Revoked;self.0.1.notify_all();}}
    pub fn consume(&self,sg:u64,dg:u64,launch:&str,caller:&ProcessIdentity,program:&Path,argv:&[String])->io::Result<(NormalCredentials,ConsumedNormalGrant)>{
        let mut state=self.0.0.lock().map_err(|_|refused())?;
        let binding=Self::binding(&state).ok_or_else(refused)?;
        if !binding.desktop.accepts(caller){return Err(refused())}
        if !Self::matches(binding,sg,dg,launch){*state=NormalState::Revoked;self.0.1.notify_all();return Err(refused())}
        let valid=(||->io::Result<()>{
            if !matches!(*state,NormalState::Ready{..})||Instant::now()>=binding.deadline||argv.len()!=5||argv[0]!="--no-install"||argv[1]!="--no-env-file"||argv[3]!="--data"||program.canonicalize()?!=binding.closure.program.canonicalize()?||Path::new(&argv[2]).canonicalize()?!=binding.closure.script.canonicalize()?{return Err(refused())}
            let ordinary=|path:&Path|path.to_str().map(|value|value.strip_prefix("\\\\?\\").unwrap_or(value).to_owned());
            if ordinary(Path::new(&argv[4]))!=ordinary(&binding.closure.data_directory){return Err(refused())}
            let data=super::reviewed_artifact::pin_path(Path::new(&argv[4]))?;let (path,id)=held_file_identity(data.first().ok_or_else(refused)?)?;
            if path!=binding.closure.data_directory||id!=binding.closure.data_directory_file_id{return Err(refused())}Ok(())
        })();
        if valid.is_err(){*state=NormalState::Revoked;self.0.1.notify_all();return Err(refused())}
        let prior=std::mem::replace(&mut*state,NormalState::Revoked);let NormalState::Ready{binding,credentials}=prior else{return Err(refused())};
        *state=NormalState::Consumed(binding.clone());self.0.1.notify_all();Ok((credentials,ConsumedNormalGrant{_binding:binding}))
    }
}

enum PublisherState{Armed(NormalCredentials),Consumed,Revoked}
pub struct NormalPublisher{owner:DesktopClient,outer:DesktopClient,scope:NormalScope,state:Arc<Mutex<PublisherState>>,deadline:Instant}
impl NormalPublisher{
    fn new(owner:DesktopClient,outer:DesktopClient,scope:NormalScope,credentials:NormalCredentials,deadline:Instant)->io::Result<Self>{
        scope.validate()?;let current=DesktopClient::open(&super::windows_owner::self_identity()?)?;
        if owner.identity().pid==current.identity().pid||outer.identity().pid==current.identity().pid||outer.identity().pid==owner.identity().pid||!owner.same_image(&current)||!owner.is_running()||!outer.is_running()||Instant::now()>=deadline{return Err(refused())}
        let state=Arc::new(Mutex::new(PublisherState::Armed(credentials)));
        let exit_state=state.clone();let exit_owner=DesktopClient::open(&owner.identity())?;let exit_outer=DesktopClient::open(&outer.identity())?;
        std::thread::spawn(move||{let _=exit_owner.wait_either_exited(&exit_outer,deadline);if let Ok(mut state)=exit_state.lock(){if matches!(*state,PublisherState::Armed(_)){*state=PublisherState::Revoked;}}});
        Ok(Self{owner,outer,scope,state,deadline})
    }
    fn revoke(&mut self){if let Ok(mut state)=self.state.lock(){*state=PublisherState::Revoked;}}
    fn request(&mut self,frame:&str,caller:&ProcessIdentity)->String{
        if Instant::now()>=self.deadline||!self.owner.is_running()||!self.outer.is_running(){self.revoke();return "REFUSED".into()}
        if !self.owner.accepts(caller){return "REFUSED".into()}
        if self.scope.fetch_frame().ok().as_deref()!=Some(frame){self.revoke();return "REFUSED".into()}
        let Ok(mut state)=self.state.lock()else{return "REFUSED".into()};
        match std::mem::replace(&mut*state,PublisherState::Consumed){PublisherState::Armed(credentials)=>credentials.response(),prior=>{*state=prior;"REFUSED".into()}}
    }
    pub fn serve(&mut self,pipe:&mut super::windows_owner::RestrictedPipe)->io::Result<()>{
        while Instant::now()<self.deadline&&self.owner.is_running()&&self.outer.is_running(){
            // A client that rejects our identity closes without a frame: the read times out, the instance is
            // disconnected, and the slot keeps serving the rightful owner. Other failures end the publisher.
            match pipe.exchange_from(self.deadline,|frame,caller|self.request(frame,&caller)){Err(error) if error.kind()==io::ErrorKind::TimedOut&&error.to_string()=="STALE: pipe_read"=>continue,other=>other?}
        }
        self.revoke();Ok(())
    }
}
fn input_line(input:&mut File,maximum:usize,deadline:Instant)->io::Result<String>{
    let mut bytes=Vec::new();loop{let byte=super::windows_owner::acceptance_read_byte(input,deadline)?;if byte==b'\n'{break}if bytes.len()>=maximum||byte==b'\r'||byte!=b'\t'&&!(32..=126).contains(&byte){return Err(refused())}bytes.push(byte)}String::from_utf8(bytes).map_err(|_|refused())
}
fn number(value:&str,zero:bool)->io::Result<u64>{let number=value.parse::<u64>().map_err(|_|refused())?;if number.to_string()!=value||!zero&&number==0{return Err(refused())}Ok(number)}
pub fn publisher_from_stdin(outer:&DesktopClient,deadline:Instant)->io::Result<NormalPublisher>{
    let mut input=super::windows_owner::acceptance_stdin(outer)?;
    let header=input_line(&mut input,512,deadline)?;let parts:Vec<_>=header.split('\t').collect();
    if parts.len()!=6||parts[0]!="NORMAL_PROVIDER1"||!hex(parts[1],64)||!hex(parts[2],64){return Err(refused())}
    let references=FixedReferences::parse(parts[3])?;
    let mut read_secret=|count:&str|->io::Result<Secret>{let count=number(count,true)?;if count>4096{return Err(refused())}let mut secret=Secret(Vec::with_capacity(count as usize));for _ in 0..count{secret.0.push(super::windows_owner::acceptance_read_byte(&mut input,deadline)?);}if super::windows_owner::acceptance_read_byte(&mut input,deadline)?!=b'\n'||!secret.valid(){return Err(refused())}Ok(secret)};
    let mut deepseek=read_secret(parts[4])?;let mut openrouter=read_secret(parts[5])?;
    let credentials=NormalCredentials::from_bytes(references,std::mem::take(&mut deepseek.0),std::mem::take(&mut openrouter.0))?;
    let arm=input_line(&mut input,640,deadline)?;let fields:Vec<_>=arm.split('\t').collect();
    if fields.len()!=9||fields[0]!="NORMAL_ARM1"{return Err(refused())}
    let owner=DesktopClient::open(&ProcessIdentity{pid:u32::try_from(number(fields[1],false)?).map_err(|_|refused())?,created_at:number(fields[2],false)?})?;
    let scope=NormalScope{nonce:parts[1].into(),manifest_digest:parts[2].into(),source_directory_file_id:fields[3].into(),deployment_directory_file_id:fields[4].into(),data_directory_file_id:fields[5].into(),source_generation:number(fields[6],false)?,deployment_generation:number(fields[7],false)?,launch_key:fields[8].into(),references};
    if input_line(&mut input,32,deadline)?!="NORMAL_FINISH1"{return Err(refused())}
    super::windows_owner::acceptance_input_finished(&input,deadline)?;
    NormalPublisher::new(owner,DesktopClient::open(&outer.identity())?,scope,credentials,deadline)
}
pub fn run_publisher(arguments:&[String])->io::Result<()>{
    use std::io::Write;
    if arguments.len()!=5||arguments[0]!="--normal-provider-publisher"||!arguments[1].strip_prefix("normal-provider-").is_some_and(|nonce|hex(nonce,64)){return Err(refused())}
    let milliseconds=number(&arguments[4],false)?;if milliseconds>30000{return Err(refused())}
    let outer=DesktopClient::open(&ProcessIdentity{pid:u32::try_from(number(&arguments[2],false)?).map_err(|_|refused())?,created_at:number(&arguments[3],false)?})?;
    let deadline=Instant::now()+Duration::from_millis(milliseconds);
    let mut pipe=super::windows_owner::RestrictedPipe::create(&arguments[1])?;
    let own=super::windows_owner::self_identity()?;println!("NORMAL_PUBLISHER {} {}",own.pid,own.created_at);io::stdout().flush()?;
    publisher_from_stdin(&outer,deadline)?.serve(&mut pipe)
}
#[derive(Clone)]
pub(crate) struct NormalParent{pub outer:ProcessIdentity,pub publisher_name:String,pub publisher:ProcessIdentity,pub nonce:String,pub manifest_digest:String}
pub(crate) fn read_normal_parent(expected_outer:&Path,expected_manifest:&str)->io::Result<Option<NormalParent>>{
    let Some(outer)=super::windows_owner::bootstrap_stdin_peer()?else{return Ok(None)};
    let _pins=super::reviewed_artifact::pin_path(expected_outer)?;
    if !outer.same_image_file(&File::open(expected_outer)?)?{return Err(refused())}
    let deadline=Instant::now()+Duration::from_secs(3);let mut input=super::windows_owner::acceptance_stdin(&outer)?;
    let frame=input_line(&mut input,512,deadline)?;let fields:Vec<_>=frame.split('\t').collect();
    if fields.len()!=8||fields[0]!="NORMAL_PARENT1"||number(fields[1],false)?!=u64::from(outer.identity().pid)||number(fields[2],false)?!=outer.identity().created_at||!hex(fields[6],64)||fields[7]!=expected_manifest||fields[3]!=format!("normal-provider-{}",fields[6]){return Err(refused())}
    let publisher=ProcessIdentity{pid:u32::try_from(number(fields[4],false)?).map_err(|_|refused())?,created_at:number(fields[5],false)?};
    if publisher.pid==outer.identity().pid{return Err(refused())}
    super::windows_owner::acceptance_input_finished(&input,deadline)?;
    Ok(Some(NormalParent{outer:outer.identity(),publisher_name:fields[3].into(),publisher,nonce:fields[6].into(),manifest_digest:fields[7].into()}))
}
pub(crate) fn reject_inherited_provider_environment()->io::Result<()>{
    #[link(name="kernel32")]unsafe extern "system"{fn GetEnvironmentVariableW(name:*const u16,buffer:*mut u16,size:u32)->u32;}
    for name in ["DEEPSEEK_API_KEY","OPENROUTER_API_KEY"]{let name:Vec<u16>=name.encode_utf16().chain(Some(0)).collect();if unsafe{GetEnvironmentVariableW(name.as_ptr(),std::ptr::null_mut(),0)}>0{return Err(refused())}}
    Ok(())
}

#[cfg(test)]mod tests{
    use super::*;
    fn scope()->NormalScope{NormalScope{nonce:"1".repeat(64),manifest_digest:"2".repeat(64),source_directory_file_id:"3".repeat(48),deployment_directory_file_id:"4".repeat(48),data_directory_file_id:"5".repeat(48),source_generation:1,deployment_generation:2,launch_key:"6".repeat(64),references:FixedReferences::Both}}
    // State-only unit fixture with real retained handles; distinct process-role/pipe proof is separate.
    fn publisher_state_fixture(credentials:NormalCredentials)->NormalPublisher{let identity=super::super::windows_owner::self_identity().unwrap();NormalPublisher{owner:DesktopClient::open(&identity).unwrap(),outer:DesktopClient::open(&identity).unwrap(),scope:scope(),state:Arc::new(Mutex::new(PublisherState::Armed(credentials))),deadline:Instant::now()+Duration::from_secs(1)}}
    struct IntentFixture{root:PathBuf,data:PathBuf,runtime:PathBuf,script:PathBuf}
    impl IntentFixture{
        fn new()->Self{let root=std::env::temp_dir().join(format!("normal-intent-{}",super::super::reviewed_artifact::random_reference().unwrap()));super::super::windows_owner::create_restricted_root(&root).unwrap();let data=root.join("data");super::super::windows_owner::create_restricted_root(&data).unwrap();let runtime=root.join("bun.exe");let script=root.join("engine.js");std::fs::write(&runtime,b"fixture").unwrap();std::fs::write(&script,b"fixture").unwrap();Self{root,data,runtime,script}}
        // Unit injection of already-proved closure metadata. This is not a publisher/process/manifest proof.
        fn ready(&self)->(NormalGate,NormalScope,ProcessIdentity){
            let identity=super::super::windows_owner::self_identity().unwrap();let pins=super::super::reviewed_artifact::pin_path(&self.data).unwrap();let (data,id)=held_file_identity(pins.first().unwrap()).unwrap();let mut scope=scope();scope.data_directory_file_id=id;
            let binding=Arc::new(BoundNormal{scope:scope.clone(),closure:PinnedNormalClosure{program:self.runtime.clone(),script:self.script.clone(),outer_program:std::env::current_exe().unwrap(),manifest_digest:scope.manifest_digest.clone(),data_directory:data,data_directory_file_id:scope.data_directory_file_id.clone(),references:scope.references,_data_pins:pins,_pins:vec![]},desktop:DesktopClient::open(&identity).unwrap(),outer:DesktopClient::open(&identity).unwrap(),deadline:Instant::now()+Duration::from_secs(5)});
            let credentials=NormalCredentials::from_bytes(FixedReferences::Both,b"NORMAL_DEEPSEEK_CANARY".to_vec(),b"NORMAL_OPENROUTER_CANARY".to_vec()).unwrap();
            (NormalGate(Arc::new((Mutex::new(NormalState::Ready{binding,credentials}),Condvar::new()))),scope,identity)
        }
        fn args(&self,data:&Path)->Vec<String>{vec!["--no-install".into(),"--no-env-file".into(),self.script.to_string_lossy().into(),"--data".into(),data.to_string_lossy().into()]}
    }
    impl Drop for IntentFixture{fn drop(&mut self){assert!(self.root.is_absolute()&&self.root.parent()==Some(std::env::temp_dir().as_path()));std::fs::remove_dir_all(&self.root).unwrap();}}
    #[test]fn normal_intent_wrong_data_or_mode_revokes_without_a_correct_retry(){
        let fixture=IntentFixture::new();let sibling=fixture.root.join("sibling");super::super::windows_owner::create_restricted_root(&sibling).unwrap();
        let mut cases=vec![fixture.args(&fixture.root),fixture.args(&sibling),fixture.args(&fixture.data)];cases[2].extend(["--browser-acceptance-mode".into(),"model".into()]);
        for args in cases{let(gate,scope,identity)=fixture.ready();assert!(gate.consume(scope.source_generation,scope.deployment_generation,&scope.launch_key,&identity,&fixture.runtime,&args).is_err());assert!(gate.consume(scope.source_generation,scope.deployment_generation,&scope.launch_key,&identity,&fixture.runtime,&fixture.args(&fixture.data)).is_err());}
    }
    #[test]fn normal_intent_is_exact_once_and_foreign_birth_cannot_consume_or_cancel_it(){
        let fixture=IntentFixture::new();let(gate,scope,identity)=fixture.ready();let foreign=ProcessIdentity{pid:identity.pid,created_at:identity.created_at+1};let args=fixture.args(&fixture.data);
        assert!(gate.consume(scope.source_generation,scope.deployment_generation,&scope.launch_key,&foreign,&fixture.runtime,&args).is_err());
        let(credentials,grant)=gate.consume(scope.source_generation,scope.deployment_generation,&scope.launch_key,&identity,&fixture.runtime,&args).unwrap();assert!(credentials.available());
        assert!(gate.consume(scope.source_generation,scope.deployment_generation,&scope.launch_key,&identity,&fixture.runtime,&args).is_err());drop(credentials);drop(grant);drop(gate);
    }
    #[test]fn normal_intent_cancel_or_stale_generation_cannot_restore_ready_values(){
        let fixture=IntentFixture::new();for cancel in [false,true]{let(gate,scope,identity)=fixture.ready();if cancel{gate.revoke()}else{assert!(gate.wait(scope.source_generation+1,scope.deployment_generation,&scope.launch_key,&identity,Instant::now()+Duration::from_secs(1)).is_err())}assert!(gate.consume(scope.source_generation,scope.deployment_generation,&scope.launch_key,&identity,&fixture.runtime,&fixture.args(&fixture.data)).is_err());}
    }
    #[test]fn normal_manifest_pins_the_actual_outer_runtime_engine_assets_and_data(){
        use super::super::{reviewed_artifact::{digest,random_reference},windows_owner::create_restricted_root};
        let temporary=std::env::temp_dir();let root=temporary.join(format!("normal-closure-{}",random_reference().unwrap()));assert_eq!(root.parent(),Some(temporary.as_path()));create_restricted_root(&root).unwrap();
        for path in [root.join("runtime"),root.join("engine"),root.join("data")]{create_restricted_root(&path).unwrap();}
        let file=|path:&str|{std::fs::write(root.join(path),b"fixture").unwrap();NormalFile{path:path.into(),digest:digest(&mut File::open(root.join(path)).unwrap(),Instant::now()+Duration::from_secs(3)).unwrap(),bytes:7}};
        let mut closure=NormalClosure{manifest:ReviewedArtifact{path:root.join("normal-engine.json"),digest:String::new()},build_id:"0".repeat(40),outer:file("normal-outer.exe"),runtime:file("runtime/bun.exe"),entry:file("engine/engine.js"),assets:vec![file("engine/model_providers.yaml")],references:FixedReferences::Both,data_directory:root.join("data")};
        let write_manifest=|closure:&mut NormalClosure,text:&str|{std::fs::write(&closure.manifest.path,text).unwrap();closure.manifest.digest=digest(&mut File::open(&closure.manifest.path).unwrap(),Instant::now()+Duration::from_secs(3)).unwrap();};
        let canonical=closure.canonical_manifest().unwrap();write_manifest(&mut closure,&canonical);
        let pinned=closure.pin(Instant::now()+Duration::from_secs(5)).unwrap();assert_eq!(pinned.data_directory,closure.data_directory.canonicalize().unwrap());
        for path in ["normal-outer.exe","runtime/bun.exe","engine/engine.js","engine/model_providers.yaml","normal-engine.json"]{assert!(std::fs::write(root.join(path),b"changed").is_err(),"{path}");}
        assert!(std::fs::rename(root.join("data"),root.join("other-data")).is_err());drop(pinned);
        write_manifest(&mut closure,&canonical.replace("\"references\":", "\"unknown\":true,\"references\":"));assert!(closure.pin(Instant::now()+Duration::from_secs(3)).is_err());
        assert!(root.is_absolute()&&root.parent()==Some(temporary.as_path()));std::fs::remove_dir_all(&root).unwrap();
    }
    #[test]fn normal_publisher_checks_actual_retained_client_before_single_consumption(){
        let identity=super::super::windows_owner::self_identity().unwrap();
        let credentials=NormalCredentials::from_bytes(FixedReferences::Both,b"NORMAL_DEEPSEEK_CANARY".to_vec(),b"NORMAL_OPENROUTER_CANARY".to_vec()).unwrap();
        let mut publisher=publisher_state_fixture(credentials);
        let foreign=ProcessIdentity{pid:identity.pid,created_at:identity.created_at+1};let frame=scope().fetch_frame().unwrap();
        assert_eq!(publisher.request(&frame,&foreign),"REFUSED");
        let result=NormalCredentials::from_response(FixedReferences::Both,publisher.request(&frame,&identity)).unwrap();assert!(result.available());
        assert_eq!(publisher.request(&frame,&identity),"REFUSED");publisher.revoke();assert_eq!(publisher.request(&frame,&identity),"REFUSED");
    }
    #[test]fn normal_publisher_stale_scope_revokes_and_never_restores_the_slot(){
        let identity=super::super::windows_owner::self_identity().unwrap();
        let credentials=NormalCredentials::from_bytes(FixedReferences::Deepseek,b"NORMAL_DEEPSEEK_CANARY".to_vec(),vec![]).unwrap();
        let mut publisher=publisher_state_fixture(credentials);
        let mut stale=scope();stale.source_generation+=1;assert_eq!(publisher.request(&stale.fetch_frame().unwrap(),&identity),"REFUSED");
        assert_eq!(publisher.request(&scope().fetch_frame().unwrap(),&identity),"REFUSED");
    }
    #[test]fn only_the_fixed_compiled_reference_vocabulary_is_accepted(){
        for text in ["none","deepseek_env","openrouter_env","deepseek_env,openrouter_env"]{assert_eq!(FixedReferences::parse(text).unwrap().wire(),text)}
        for text in ["DEEPSEEK_API_KEY","secret:env:OTHER","openrouter_env,deepseek_env","deepseek_env,deepseek_env","deepseek_env,other",""]{assert!(FixedReferences::parse(text).is_err())}
    }
    #[test]fn normal_secret_bundle_is_bounded_reference_scoped_and_has_explicit_empty_semantics(){
        let empty=NormalCredentials::from_bytes(FixedReferences::Both,vec![],vec![]).unwrap();assert!(!empty.available());assert_eq!(empty.response(),"NORMAL_KEYS1 - -");
        let value=NormalCredentials::from_bytes(FixedReferences::Both,b"NORMAL_DEEPSEEK_CANARY".to_vec(),b"NORMAL_OPENROUTER_CANARY".to_vec()).unwrap();
        let roundtrip=NormalCredentials::from_response(FixedReferences::Both,value.response()).unwrap();assert!(roundtrip.available());assert_eq!(roundtrip.deepseek_bytes(),value.deepseek_bytes());assert_eq!(roundtrip.openrouter_bytes(),value.openrouter_bytes());
        assert!(NormalCredentials::from_response(FixedReferences::None,value.response()).is_err());
        for bytes in [vec![b'a';4097],b"bad\nvalue".to_vec(),b"bad value".to_vec()]{assert!(NormalCredentials::from_bytes(FixedReferences::Deepseek,bytes,vec![]).is_err())}
        for value in ["NORMAL_KEYS1 - - extra","SECRET1 6162","NORMAL_KEYS1 aa -","NORMAL_KEYS1 0g -"]{assert!(NormalCredentials::from_response(FixedReferences::Both,value.into()).is_err())}
    }
    #[test]fn normal_scope_has_separate_fetch_kind_and_exact_generations_and_directories(){
        let mut scope=scope();
        assert!(scope.fetch_frame().unwrap().starts_with("NORMAL_FETCH1\t"));scope.data_directory_file_id=scope.deployment_directory_file_id.clone();assert!(scope.validate().is_err());
        scope.data_directory_file_id="5".repeat(48);scope.source_generation=0;assert!(scope.validate().is_err());
    }
}
