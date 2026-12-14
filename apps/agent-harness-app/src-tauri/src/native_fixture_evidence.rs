//! Bounded diagnostic facts from an actual native owner. This is absent in release builds.
use crate::{browser::{AutomationEvidence,install_automation_observer},supervisor::windows_owner::{self_identity,verify_private_file,verify_restricted_root}};
use std::{fs::OpenOptions,io::{self,Write},os::windows::fs::OpenOptionsExt,path::Path,sync::{Arc,atomic::{AtomicBool,AtomicUsize,Ordering},mpsc::{sync_channel,SyncSender}}};
pub(super) struct Sink{send:SyncSender<AutomationEvidence>,cancelled:Arc<AtomicBool>,count:AtomicUsize}
impl Drop for Sink{fn drop(&mut self){self.cancelled.store(true,Ordering::SeqCst);}}
fn failure()->io::Error{io::Error::other("fixture_automation_evidence_unconfirmed")}
fn packet(root:&Path,event:AutomationEvidence)->io::Result<Vec<u8>>{
 let (instance,process,value)=match event{
  AutomationEvidence::ProfileVerified{instance_id,user_data_folder,process}=>{
   // The native helper already attested this path. Never follow or open a returned profile.
   if !user_data_folder.is_absolute()||!user_data_folder.starts_with(root)||user_data_folder==root||user_data_folder.as_os_str().len()>32768||user_data_folder.components().any(|part|matches!(part,std::path::Component::ParentDir|std::path::Component::CurDir)){return Err(failure())}
   (instance_id,process,serde_json::json!({"kind":"profile_verified","userDataFolder":user_data_folder}))
  },
  AutomationEvidence::CleanupFinished{instance_id,process,native_closed,parent_acknowledged}=>(instance_id,process,serde_json::json!({"kind":"cleanup_finished","nativeClosed":native_closed,"parentAcknowledged":parent_acknowledged})),
 };
 if instance.is_empty()||instance.len()>128||!instance.bytes().all(|b|b.is_ascii_alphanumeric()||b"_.:-".contains(&b))||process.pid==0||process.created_at==0{return Err(failure())}
 let mut value=value;value["version"]=1.into();value["instanceId"]=instance.into();value["process"]=serde_json::json!({"pid":process.pid,"createdAt":process.created_at.to_string()});
 let bytes=serde_json::to_vec(&value).map_err(|_|failure())?;if bytes.len()>65536{return Err(failure())}Ok(bytes)
}
impl Sink{
 pub(super) fn install(root:&Path)->io::Result<Arc<Self>>{
  crate::reviewed_artifact::safe_absolute(root)?;verify_restricted_root(root)?;
  let pins=crate::reviewed_artifact::pin_path(root)?;
  let root=root.canonicalize()?;let app=self_identity()?;let(send,receive)=sync_channel(32);let cancelled=Arc::new(AtomicBool::new(false));
  let sink=Arc::new(Self{send,cancelled:cancelled.clone(),count:AtomicUsize::new(0)});let weak=Arc::downgrade(&sink);
  install_automation_observer(Arc::new(move|event|{if let Some(sink)=weak.upgrade(){if !sink.cancelled.load(Ordering::SeqCst)&&sink.count.fetch_add(1,Ordering::SeqCst)<64{let _=sink.send.try_send(event);}}})).map_err(|_|failure())?;
  std::thread::Builder::new().name("fixture-automation-evidence".into()).spawn(move||{
   let _pins=pins;
   for (index,event) in receive.iter().take(64).enumerate(){if cancelled.load(Ordering::SeqCst){break;}
    let Ok(bytes)=packet(&root,event)else{continue};
    let path=root.join(format!("automation-evidence-{}-{}-{}.json",app.pid,app.created_at,index+1));
    let Ok(mut file)=OpenOptions::new().write(true).create_new(true).share_mode(1).custom_flags(0x00200000).open(path)else{continue};
    if verify_private_file(&file).is_ok(){let _=file.write_all(&bytes).and_then(|_|file.sync_all());}
   }
  })?;Ok(sink)
 }
}
#[cfg(test)]mod tests{
 use super::*;use crate::supervisor::windows_owner::ProcessIdentity;
 #[test]fn diagnostic_profile_paths_cannot_escape_and_cleanup_facts_stay_independent(){
  let root=Path::new("C:/task");
  for(path,accepted)in[("C:/task/data/fresh",true),("C:/other/profile",false),("C:/task/../outside",false),("C:/task",false)]{
   assert_eq!(packet(root,AutomationEvidence::ProfileVerified{instance_id:"owned-instance".into(),user_data_folder:path.into(),process:ProcessIdentity{pid:1,created_at:u64::MAX}}).is_ok(),accepted);
  }
  let value:serde_json::Value=serde_json::from_slice(&packet(root,AutomationEvidence::CleanupFinished{instance_id:"owned-instance".into(),process:ProcessIdentity{pid:1,created_at:u64::MAX},native_closed:true,parent_acknowledged:false}).unwrap()).unwrap();
  assert_eq!(value["process"]["createdAt"],u64::MAX.to_string());assert_eq!(value["nativeClosed"],true);assert_eq!(value["parentAcknowledged"],false);
 }
}
