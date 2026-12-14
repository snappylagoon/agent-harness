//! Explicit debug-only, private disposable provisioning. Never an installed/renderer activation path.
use crate::managed_desktop::NativeDesktopState;
use std::{
    io,
    path::{Path, PathBuf},
};
const FLAG: &str = "--managed-desktop-fixture";
#[cfg(all(windows,debug_assertions))]
#[path="native_fixture_evidence.rs"]mod evidence;
#[cfg(all(test,windows,debug_assertions))]
#[path="../../../../tests/scripts/fixtures/WindowsReparse.rs"]mod fixture_reparse;
fn scoped_path(root: &Path, path: &Path) -> bool {
    path.is_absolute()
        && path.starts_with(root)
        && path != root
        && !path.components().any(|part| matches!(part, std::path::Component::ParentDir | std::path::Component::CurDir))
}
fn failure() -> io::Error {
    io::Error::other("managed_desktop_fixture_unavailable")
}
fn requested(args: &[std::ffi::OsString], debug: bool) -> io::Result<Option<PathBuf>> {
    if !args.iter().any(|arg| arg == FLAG) {
        return Ok(None);
    }
    if !debug || args.len() != 2 || args[0] != FLAG {
        return Err(failure());
    }
    let path = PathBuf::from(&args[1]);
    if !path.is_absolute() {
        return Err(failure());
    }
    Ok(Some(path))
}
pub(crate) struct Selection {
    pub state: NativeDesktopState,
    pub window: Option<FixtureWindow>,
}
#[derive(Clone)]
pub(crate) struct FixtureWindow {pub data_directory:PathBuf,pub debug_port:Option<u16>,root:PathBuf,proof:std::sync::Arc<std::sync::Mutex<MainProof>>,#[cfg(all(windows,debug_assertions))]_evidence:Option<std::sync::Arc<evidence::Sink>>,#[cfg(all(windows,debug_assertions))]chat:Option<(PathBuf,String,FixtureMode)>}
#[cfg(all(windows,debug_assertions))]
#[derive(Clone,Copy)]enum FixtureMode{CleanupProbe,Model}
enum MainProof{Pending,#[cfg(windows)]Verified(crate::browser::BrowserViewAttestation),Refused(#[cfg(windows)]Option<crate::browser::BrowserViewAttestation>)}
fn fixture_window(profile:PathBuf,debug_port:Option<u16>,global_override:bool,root:PathBuf)->io::Result<FixtureWindow>{
    if global_override||debug_port.is_some_and(|port|port<1024){return Err(failure())}Ok(FixtureWindow{data_directory:profile,debug_port,root,proof:std::sync::Arc::new(std::sync::Mutex::new(MainProof::Pending)),#[cfg(all(windows,debug_assertions))]_evidence:None,#[cfg(all(windows,debug_assertions))]chat:None})
}
impl FixtureWindow{
    #[cfg(all(windows,debug_assertions))]
    pub(crate) fn has_chat(&self)->bool{self.chat.is_some()}
    #[cfg(all(windows,debug_assertions))]
    pub(crate) fn select_chat(&self,window:&tauri::WebviewWindow,artifact_digest:&str)->io::Result<()>{
        use std::{fs::OpenOptions,io::Read,os::windows::fs::{OpenOptionsExt,MetadataExt}};
        let Some((directory,expected,mode))=&self.chat else{return Err(failure())};
        if expected!=artifact_digest||window.label()!="main"||!matches!(window.url().map_err(|_|failure())?.origin().ascii_serialization().as_str(),"http://tauri.localhost"|"tauri://localhost")||!matches!(*self.proof.lock().map_err(|_|failure())?,MainProof::Verified(_)){return Err(failure())}
        let path=directory.join("ready.json");crate::reviewed_artifact::safe_absolute(&path)?;
        let _pins=crate::reviewed_artifact::pin_path(&path)?;
        let mut file=OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(path)?;
        crate::supervisor::windows_owner::verify_private_file(&file)?;
        if file.metadata()?.file_attributes()&0x400!=0||file.metadata()?.len()>16384{return Err(failure())}
        let mut bytes=Vec::new();file.by_ref().take(16385).read_to_end(&mut bytes)?;
        window.eval(&fixture_chat_script_for(&bytes,*mode)?).map_err(|_|failure())
    }
    #[cfg(windows)]
    fn refuse(root:&Path,reason:&str){
        use std::{fs::OpenOptions,io::Write,os::windows::fs::OpenOptionsExt};
        if let Ok(mut file)=OpenOptions::new().write(true).create_new(true).share_mode(1).custom_flags(0x00200000).open(root.join("main-profile.refused")){
            let code=match reason{"fixture_main_origin_refused"=>"main_origin_refused","Automation runtime profile mismatch"=>"main_profile_mismatch","Automation profile identity unavailable"=>"main_profile_identity_unavailable","Automation profile attestation unavailable"=>"main_profile_attestation_unavailable",value if value.starts_with("Automation WebView loader")=>"main_loader_override_refused",value if value.starts_with("Browser process")=>"main_browser_identity_unconfirmed",_=>"main_proof_unconfirmed"};
            if crate::supervisor::windows_owner::verify_private_file(&file).is_ok(){let _=file.write_all(code.as_bytes());let _=file.sync_all();}
        }
    }
    #[cfg(windows)]
    pub(crate) fn attest(&self,view:&tauri::Webview,origin:String){
        use std::{fs::OpenOptions,io::Write,os::windows::fs::OpenOptionsExt};
        let expected=self.data_directory.clone();let root=self.root.clone();let retained=self.proof.clone();
        let window_handle=match view.window().hwnd(){Ok(value)=>value.0 as usize,Err(_)=>{Self::refuse(&root,"fixture_main_window_unavailable");return;}};
        let result=view.with_webview(move|platform|{
            let result=(||->Result<(),String>{
                if !matches!(origin.as_str(),"http://tauri.localhost"|"tauri://localhost"){return Err("fixture_main_origin_refused".into())}
                crate::browser::preflight_browser_environment()?;
                let proof=crate::browser::attest_browser_view(&platform.environment(),&platform.controller(),&expected)?;
                let app=crate::supervisor::windows_owner::self_identity().map_err(|_|"fixture_main_identity_unavailable")?;
                let mut slot=retained.lock().map_err(|_|"fixture_main_proof_unavailable")?;
                if let MainProof::Verified(prior)=&*slot{
                    return if prior.process==proof.process&&prior.user_data_folder==proof.user_data_folder{Ok(())}else{Err("fixture_main_process_changed".into())}
                }
                if matches!(*slot,MainProof::Refused(..)){return Err("fixture_main_proof_refused".into())}
                let bytes=serde_json::to_vec(&serde_json::json!({"version":1,"kind":"main_profile_verified","origin":origin,"windowHandle":window_handle.to_string(),"app":{"pid":app.pid,"createdAt":app.created_at.to_string()},"browser":{"pid":proof.process.pid,"createdAt":proof.process.created_at.to_string()},"userDataFolder":proof.user_data_folder})).map_err(|_|"fixture_main_proof_unavailable")?;
                if bytes.len()>65536{return Err("fixture_main_proof_oversize".into())}
                let path=root.join(format!("main-profile-{}-{}.json",app.pid,app.created_at));
                let mut file=OpenOptions::new().write(true).create_new(true).share_mode(1).custom_flags(0x00200000).open(path).map_err(|_|"fixture_main_proof_unavailable")?;
                crate::supervisor::windows_owner::verify_private_file(&file).map_err(|_|"fixture_main_proof_unavailable")?;
                file.write_all(&bytes).and_then(|_|file.sync_all()).map_err(|_|"fixture_main_proof_unavailable")?;
                *slot=MainProof::Verified(proof);Ok(())
            })();
            if let Err(error)=result{if let Ok(mut slot)=retained.lock(){let previous=std::mem::replace(&mut*slot,MainProof::Pending);*slot=match previous{MainProof::Verified(proof)=>MainProof::Refused(Some(proof)),MainProof::Refused(prior)=>MainProof::Refused(prior),MainProof::Pending=>MainProof::Refused(None)};}Self::refuse(&root,&error);}
        });
        if result.is_err(){Self::refuse(&self.root,"callback_unconfirmed");}
    }
}
#[cfg(all(windows,debug_assertions))]
fn fixture_chat_script(bytes:&[u8])->io::Result<String>{
    fixture_chat_script_for(bytes,FixtureMode::CleanupProbe)
}
#[cfg(all(windows,debug_assertions))]
fn fixture_chat_script_for(bytes:&[u8],mode:FixtureMode)->io::Result<String>{
    #[derive(serde::Deserialize)]#[serde(deny_unknown_fields)]struct Ready{session_id:String,mode:String,model:serde_json::Value,state:String,tools:Vec<String>}
    let ready:Ready=serde_json::from_slice(bytes).map_err(|_|failure())?;
    let uuid=|text:&str|text.len()==36&&text.bytes().enumerate().all(|(index,byte)|if matches!(index,8|13|18|23){byte==b'-'}else{byte.is_ascii_digit()||(b'a'..=b'f').contains(&byte)});
    let mode_matches=match mode{FixtureMode::CleanupProbe=>ready.mode=="cleanup_probe"&&ready.model.is_null(),FixtureMode::Model=>ready.mode=="model"&&ready.model.as_str()==Some("deepseek:deepseek-flash")};
    if !mode_matches||ready.state!="select_this_chat_then_create_start_once"||!uuid(&ready.session_id)||ready.tools.len()>16||ready.tools.iter().any(|tool|tool.len()>128){return Err(failure())}
    // Same internal route as the app's sessionPath helper; the shared golden
    // fixture is checked on both sides of this Rust/TypeScript boundary.
    let path=format!("/chats/sessions/{}",ready.session_id);
    Ok(format!("window.location.hash={};",serde_json::to_string(&path).map_err(|_|failure())?))
}
pub(crate) fn select() -> io::Result<Selection> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let Some(path) = requested(&args, cfg!(debug_assertions))? else {
        return Ok(Selection {
            state: NativeDesktopState::default(),
            window: None,
        });
    };
    #[cfg(all(windows, debug_assertions))]
    {
        let(state,window)=load(&path)?;
        return Ok(Selection {state,window:Some(window)});
    }
    #[cfg(not(all(windows, debug_assertions)))]
    {
        let _ = path;
        Err(failure())
    }
}
#[cfg(all(windows, debug_assertions))]
mod record {
    use super::*;
    use serde::Deserialize;
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    pub struct Artifact {
        pub program: PathBuf,
        pub digest: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Script {
        pub program: PathBuf,
        pub program_digest: String,
        pub script: PathBuf,
        pub script_digest: String,
        pub assets: Vec<crate::desktop_bootstrap::ScriptAsset>,
    }
    #[derive(Deserialize)]
    #[serde(tag="kind",deny_unknown_fields)]
    pub enum Acceptance {
        #[serde(rename="cleanup_probe")] CleanupProbe{directory:PathBuf},
        #[serde(rename="model")] Model{directory:PathBuf,configuration:Reference,manifest:Reference,publisher:Publisher},
    }
    #[derive(Deserialize)]#[serde(deny_unknown_fields)]pub struct Reference{pub path:PathBuf,pub digest:String}
    #[derive(Deserialize)]#[serde(rename_all="camelCase",deny_unknown_fields)]pub struct Publisher{pub pipe_name:String,pub process:crate::managed_desktop::Process,pub task_id:String}
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    pub struct Install {
        pub version: u32,
        pub root: PathBuf,
        pub source_root: PathBuf,
        pub profile_root: PathBuf,
        pub helper: Artifact,
        pub driver: Script,
        pub engine: Script,
        pub build_id: String,
        #[serde(default)]
        pub acceptance: Option<Acceptance>,
        #[serde(default)]
        pub debug_port:Option<u16>,
    }
    impl Script {
        pub fn installation(self) -> crate::desktop_bootstrap::ScriptInstall {
            crate::desktop_bootstrap::ScriptInstall {
                runtime: crate::reviewed_artifact::ReviewedArtifact {
                    path: self.program,
                    digest: self.program_digest,
                },
                script: crate::reviewed_artifact::ReviewedArtifact {
                    path: self.script,
                    digest: self.script_digest,
                },
                assets: self.assets,
            }
        }
    }
}
#[cfg(all(windows, debug_assertions))]
fn script_directory(path:&Path)->io::Result<String>{
    let value=path.to_str().ok_or_else(failure)?;
    let normalized=value.strip_prefix("\\\\?\\").unwrap_or(value);
    let script=PathBuf::from(normalized);
    crate::reviewed_artifact::safe_absolute(&script)?;
    if script.canonicalize()?!=path.canonicalize()?{return Err(failure())}
    Ok(normalized.into())
}
#[cfg(all(windows, debug_assertions))]
fn private_child(raw_root:&Path,root:&Path,path:&Path)->io::Result<PathBuf>{
    use crate::{reviewed_artifact::safe_absolute,supervisor::windows_owner::{create_restricted_root,verify_restricted_root}};
    if !scoped_path(raw_root,path){return Err(failure())}
    let parent=path.parent().ok_or_else(failure)?;safe_absolute(parent)?;
    if !parent.canonicalize()?.starts_with(root){return Err(failure())}
    if !path.exists(){create_restricted_root(path)?;}
    safe_absolute(path)?;let result=path.canonicalize()?;
    if !result.starts_with(root)||result==root{return Err(failure())}
    verify_restricted_root(&result)?;Ok(result)
}
#[cfg(all(windows, debug_assertions))]
fn load(path: &Path) -> io::Result<(NativeDesktopState,FixtureWindow)> {
    use crate::{
        reviewed_artifact::{safe_absolute, ReviewedArtifact},
        supervisor::windows_owner::{
            verify_private_file, verify_restricted_root,
        },
    };
    use std::{fs::OpenOptions, io::Read, os::windows::fs::OpenOptionsExt};
    safe_absolute(path)?;
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(1)
        .custom_flags(0x00200000)
        .open(path)?;
    verify_private_file(&file)?;
    if file.metadata()?.len() > 64 * 1024 {
        return Err(failure());
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let record: record::Install = serde_json::from_slice(&bytes).map_err(|_| failure())?;
    let overridden=std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_some()||std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_some();
    if overridden{return Err(failure())}
    crate::browser::preflight_browser_environment().map_err(|_|failure())?;
    if record.version != 1 || record.build_id.is_empty() || record.build_id.len() > 128 {
        return Err(failure());
    }
    safe_absolute(&record.root)?;
    verify_restricted_root(&record.root)?;
    let root = record.root.canonicalize()?;
    if path.parent().ok_or_else(failure)?.canonicalize()? != root {
        return Err(failure());
    }
    let scoped = |path: &Path| private_child(&record.root,&root,path);
    let source = scoped(&record.source_root)?;
    let profile = scoped(&record.profile_root)?;
    let data = scoped(&record.root.join("data"))?;
    let deployment = scoped(&record.root.join("deployment"))?;
    let working = scoped(&record.root.join("deployment/work"))?;
    for (name, expected) in [("AGENT_HARNESS_DATA_DIR", &data)] {
        let supplied = std::env::var_os(name).ok_or_else(failure)?;
        if PathBuf::from(supplied).canonicalize()? != *expected {
            return Err(failure());
        }
    }
    let engine_data = scoped(&record.root.join("data/engine"))?;
    let mut engine_args=vec!["--data".into(),script_directory(&engine_data)?,"--host".into(),"127.0.0.1".into(),"--port".into(),"0".into(),"--cors-origin".into(),"http://tauri.localhost".into()];
    for (flag,name) in [("--workspaces","workspaces"),("--projects","projects"),("--commands","commands"),("--prompts","prompts")] {
        let directory=scoped(&record.root.join("data/engine").join(name))?;
        engine_args.extend([flag.into(),script_directory(&directory)?]);
    }
    let mut chat=None;
    let mut acceptance=None;
    if let Some(selected)=record.acceptance{
        let(directory,mode,model)=match selected{
            record::Acceptance::CleanupProbe{directory}=>(directory,FixtureMode::CleanupProbe,None),
            record::Acceptance::Model{directory,configuration,manifest,publisher}=>{
                if publisher.pipe_name.is_empty()||publisher.pipe_name.len()>80||!publisher.pipe_name.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-')||publisher.task_id.len()!=64||!publisher.task_id.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))||publisher.process.pid==0||publisher.process.created_at.parse::<u64>().ok().filter(|n|*n>0).is_none()||!scoped_path(&record.root,&manifest.path)||!scoped_path(&directory,&configuration.path)||configuration.path.file_name()!=Some(std::ffi::OsStr::new("configuration.json")){return Err(failure())}
                // A model fixture is a fresh, intentional one-shot launch. Reopening
                // an older task record cannot re-arm or implicitly fetch another key.
                if deployment.join("native-desktop-registration.json").exists()||directory.join("credential.arm.json").exists(){return Err(failure())}
                let model=crate::desktop_bootstrap::ModelAcceptanceInstall{directory:directory.clone(),data_directory:engine_data.clone(),configuration:ReviewedArtifact{path:configuration.path,digest:configuration.digest},manifest:ReviewedArtifact{path:manifest.path,digest:manifest.digest},publisher_name:publisher.pipe_name,publisher:crate::supervisor::windows_owner::ProcessIdentity{pid:publisher.process.pid,created_at:publisher.process.created_at.parse().map_err(|_|failure())?},task_id:publisher.task_id};
                (directory,FixtureMode::Model,Some(model))
            },
        };
        if !scoped_path(&record.root.join("data/engine"),&directory){return Err(failure())}
        let directory=scoped(&directory)?;
        if !directory.starts_with(&engine_data)||directory==engine_data{return Err(failure())}
        // The fixed acceptance entry derives its embedded origin and private child
        // roots internally. Keep their native scoped creation/verification above.
        engine_args=vec!["--data".into(),script_directory(&engine_data)?];
        engine_args.extend(["--browser-acceptance-mode".into(),match mode{FixtureMode::CleanupProbe=>"cleanup_probe",FixtureMode::Model=>"model"}.into(),"--browser-acceptance-dir".into(),script_directory(&directory)?]);
        if let Some(mut model)=model{
            model.directory=directory.clone();
            safe_absolute(&model.configuration.path)?;
            if model.configuration.path.parent().ok_or_else(failure)?.canonicalize()?!=directory||!model.manifest.path.canonicalize()?.starts_with(&root){return Err(failure())}
            engine_args.extend(["--browser-acceptance-config".into(),script_directory(&model.configuration.path)?]);
            acceptance=Some(model);
        }
        chat=Some((directory,record.engine.script_digest.clone(),mode));
    }
    let mut window=fixture_window(PathBuf::from(script_directory(&profile)?),record.debug_port,overridden,root.clone())?;
    let state=NativeDesktopState::reviewed(crate::desktop_bootstrap::DesktopInstall {
        helper: ReviewedArtifact {
            path: record.helper.program,
            digest: record.helper.digest,
        },
        driver: Some(record.driver.installation()),
        engine: record.engine.installation(),
        source_root: source,
        deployment_root: deployment,
        working_directory: working,
        engine_args,
        build_id: record.build_id,
        acceptance,
    })?;
    window._evidence=Some(evidence::Sink::install(&root)?);
    window.chat=chat;
    Ok((state,window))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(all(windows,debug_assertions))]
    #[test]
    fn fixed_chat_setup_has_one_canonical_route_and_refuses_code_or_mode_expansion(){
        let golden:serde_json::Value=serde_json::from_str(include_str!("../../../../tests/scripts/fixtures/FixtureChatRoute.json")).unwrap();
        let ready=serde_json::json!({"session_id":golden["sessionId"],"mode":"cleanup_probe","model":null,"state":"select_this_chat_then_create_start_once","tools":[]});
        assert_eq!(fixture_chat_script(&serde_json::to_vec(&ready).unwrap()).unwrap(),format!("window.location.hash={};",serde_json::to_string(&golden["path"]).unwrap()));
        for(field,value)in[("session_id",serde_json::json!("../outside?script=forged")),("mode",serde_json::json!("model")),("model",serde_json::json!("deepseek")),("state",serde_json::json!("unknown")),("fixture_url",serde_json::json!("https://foreign.invalid/fixture/11111111-1111-4111-8111-111111111111")),("script",serde_json::json!("forged"))]{let mut changed=ready.clone();changed[field]=value;assert!(fixture_chat_script(&serde_json::to_vec(&changed).unwrap()).is_err());}
    }
    #[test]
    fn release_and_default_cannot_activate_fixture() {
        assert!(requested(&[], false).unwrap().is_none());
        let args = vec![FLAG.into(), "C:/private/install.json".into()];
        assert!(requested(&args, false).is_err());
        assert!(requested(&args, true).unwrap().is_some());
        assert!(requested(&[FLAG.into(), "relative.json".into()], true).is_err());
    }
    #[test]fn main_window_profile_and_debugging_refuse_global_overrides(){
        assert!(fixture_window(PathBuf::from("C:/task/profile"),Some(12345),false,PathBuf::from("C:/task")).is_ok());
        assert!(fixture_window(PathBuf::from("C:/task/profile"),Some(12345),true,PathBuf::from("C:/task")).is_err());
        assert!(fixture_window(PathBuf::from("C:/task/profile"),Some(0),false,PathBuf::from("C:/task")).is_err());
    }
    #[test]
    fn scoped_paths_refuse_escape_before_creating_any_directory() {
        let root = Path::new("C:/private/task");
        for path in ["C:/private/task/../outside", "C:/private/task/x/../../outside", "C:/private/task", "C:/private/other", "relative"] {
            assert!(!scoped_path(root, Path::new(path)));
        }
        assert!(scoped_path(root, Path::new("C:/private/task/data")));
    }
    #[cfg(all(windows, debug_assertions))]
    #[test]
    fn fixture_record_has_no_extra_authority_or_optional_companions() {
        assert!(serde_json::from_str::<record::Artifact>(
            r#"{"program":"C:/p.exe","digest":"a","capability":"foreign"}"#
        )
        .is_err());
        assert!(serde_json::from_str::<record::Acceptance>(r#"{"kind":"model","directory":"C:/task/data"}"#).is_err());
        assert!(serde_json::from_str::<record::Acceptance>(r#"{"kind":"cleanup_probe","directory":"C:/task/data/probe","environment":{}}"#).is_err());
        assert!(serde_json::from_str::<record::Acceptance>(r#"{"kind":"cleanup_probe","directory":"C:/task/data/probe"}"#).is_ok());
        assert!(serde_json::from_str::<record::Script>(r#"{"program":"C:/bun.exe","programDigest":"a","script":"C:/engine.js","scriptDigest":"b"}"#).is_err());
    }
    #[cfg(all(windows,debug_assertions))]
    #[test]
    fn fixed_model_selector_has_only_reference_artifacts_and_publisher_metadata(){
        let valid=serde_json::json!({"kind":"model","directory":"C:/task/data/engine/acceptance","configuration":{"path":"C:/task/data/engine/acceptance/configuration.json","digest":"1".repeat(64)},"manifest":{"path":"C:/task/engine.js.manifest.json","digest":"2".repeat(64)},"publisher":{"pipeName":"acceptance-key-fixture","process":{"pid":1,"createdAt":"1"},"taskId":"3".repeat(64)}});
        assert!(serde_json::from_value::<record::Acceptance>(valid.clone()).is_ok());
        for field in ["key","environment","argv","dataDirectory"]{let mut value=valid.clone();value[field]=serde_json::json!("extra");assert!(serde_json::from_value::<record::Acceptance>(value).is_err())}
    }
    #[cfg(all(windows,debug_assertions))]
    #[test]
    fn model_chat_setup_keeps_exact_model_and_cannot_reuse_cleanup_readiness(){
        let mut ready=serde_json::json!({"session_id":"12345678-1234-1234-1234-123456789abc","mode":"model","model":"deepseek:deepseek-flash","state":"select_this_chat_then_create_start_once","tools":[]});
        let bytes=serde_json::to_vec(&ready).unwrap();assert!(fixture_chat_script_for(&bytes,FixtureMode::Model).is_ok());assert!(fixture_chat_script(&bytes).is_err());
        ready["model"]=serde_json::json!("foreign:model");assert!(fixture_chat_script_for(&serde_json::to_vec(&ready).unwrap(),FixtureMode::Model).is_err());
    }
    #[cfg(all(windows,debug_assertions))]
    #[test]
    fn private_children_reject_junction_parent_before_creating_outside(){
        use crate::supervisor::windows_owner::create_restricted_root;
        let base=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../work/self-edit-supervisor").canonicalize().unwrap();
        let command_base=PathBuf::from(base.to_string_lossy().trim_start_matches("\\\\?\\"));
        let suffix=format!("{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        let root=command_base.join(format!("native-selector-{suffix}"));let outside=command_base.join(format!("native-selector-outside-{suffix}"));
        create_restricted_root(&root).unwrap();create_restricted_root(&outside).unwrap();let link=root.join("link");
        let result=std::panic::catch_unwind(||{
            let canonical=root.canonicalize().unwrap();
            let owned=private_child(&root,&canonical,&root.join("owned")).unwrap();
            let serialized=script_directory(&owned).unwrap();assert!(!serialized.starts_with("\\\\?\\"));assert_eq!(PathBuf::from(serialized).canonicalize().unwrap(),owned);
            assert!(private_child(&root,&canonical,&outside.join("refused")).is_err());
            create_restricted_root(&link).unwrap();assert!(fixture_reparse::set(&link,&outside).unwrap());
            assert!(private_child(&root,&canonical,&link.join("refused")).is_err());
            assert!(!outside.join("refused").exists());
        });
        if link.exists(){std::fs::remove_dir(&link).unwrap();}
        for owned in [&root,&outside]{assert_eq!(owned.parent().unwrap().canonicalize().unwrap(),base);std::fs::remove_dir_all(owned).unwrap();}
        if let Err(error)=result{std::panic::resume_unwind(error)}
    }
}
