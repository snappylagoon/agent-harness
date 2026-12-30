
use crate::{desktop_bootstrap::{DesktopInstall, DesktopStartup, NormalProviderInstall, NormalProviderResources, ScriptAsset, ScriptInstall}, managed_desktop::NativeDesktopState, reviewed_artifact::ReviewedArtifact};
use serde::Deserialize;
use std::{io, path::{Path,PathBuf}};

static MANIFEST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/managed-install.json"));
#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Closure { build_id:String, entry:ScriptAsset, assets:Vec<ScriptAsset> }
#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Manifest { version:u8, tier:String, build_id:String, directory:String, helper:ScriptAsset, runtime:ScriptAsset, driver:Closure, engine:Closure, normal:NormalResources }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NormalResources {outer:ScriptAsset,manifest:ScriptAsset,references:String}
fn failure()->io::Error { io::Error::other("managed_desktop_installation_unavailable") }
fn relative(path:&str)->bool { !path.is_empty() && path.len()<=1024 && !path.contains(['\\',':','\0']) && path.split('/').all(|part| !part.is_empty() && part!="." && part!="..") }
fn artifact(root:&Path, value:&ScriptAsset)->io::Result<ReviewedArtifact> {
    if !relative(&value.path)||value.bytes==0||value.digest.len()!=64||!value.digest.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)){return Err(failure())}
    let path=root.join(&value.path);
    if std::fs::metadata(&path)?.len()!=value.bytes{return Err(failure())}
    Ok(ReviewedArtifact{path,digest:value.digest.clone()})
}
fn installation(resources:&Path,data:&Path,bytes:&[u8])->io::Result<(DesktopInstall,NormalProviderResources)>{
    if bytes.is_empty()||bytes.len()>65536{return Err(failure())}
    let manifest:Manifest=serde_json::from_slice(bytes).map_err(|_|failure())?;
    if manifest.version!=1||manifest.tier!="trusted_bun_script"||manifest.directory.len()!=64||!manifest.directory.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))||manifest.build_id.is_empty()||manifest.build_id.len()>128||manifest.driver.build_id!=manifest.build_id||manifest.engine.build_id!=manifest.build_id||manifest.helper.path!="owner.exe"||manifest.runtime.path!="runtime/bun.exe"||manifest.driver.entry.path!="driver/driver.js"||manifest.engine.entry.path!="engine/engine.js"{return Err(failure())}
    crate::reviewed_artifact::safe_absolute(resources)?;
    let resources=PathBuf::from(crate::desktop_bootstrap::script_directory(resources)?);
    let root=resources.join("managed").join(manifest.directory);
    let runtime=artifact(&root,&manifest.runtime)?;
    if manifest.normal.outer.path!="normal-outer.exe"||manifest.normal.manifest.path!="normal-engine.json"{return Err(failure())}
    let normal=NormalProviderResources{manifest:artifact(&root,&manifest.normal.manifest)?,outer:artifact(&root,&manifest.normal.outer)?,outer_bytes:manifest.normal.outer.bytes,runtime_bytes:manifest.runtime.bytes,references:crate::supervisor::normal_provider::FixedReferences::parse(&manifest.normal.references)?};
    let script=|closure:Closure|->io::Result<ScriptInstall>{Ok(ScriptInstall{runtime:runtime.clone(),script:artifact(&root,&closure.entry)?,assets:closure.assets})};
    let custody=data.join("managed-desktop");
    let install=DesktopInstall{helper:artifact(&root,&manifest.helper)?,driver:Some(script(manifest.driver)?),engine:script(manifest.engine)?,source_root:custody.join("source"),deployment_root:custody.join("deployment"),working_directory:custody.join("deployment/work"),engine_args:vec![],build_id:manifest.build_id,startup:crate::desktop_bootstrap::DesktopStartup::Ordinary};
    let _pins=normal.closure(&install.engine,&install.build_id,data)?.pin_resources(std::time::Instant::now()+std::time::Duration::from_secs(30))?;
    Ok((install,normal))
}
pub(crate) fn load(resources:&Path,data:&Path,profile:&Path)->io::Result<NativeDesktopState>{
    load_manifest(resources,data,profile,MANIFEST)
}
fn load_manifest(resources:&Path,data:&Path,profile:&Path,bytes:&[u8])->io::Result<NativeDesktopState>{
    use crate::supervisor::windows_owner::{create_restricted_root,verify_restricted_root};
    let (mut install,normal)=installation(resources,data,bytes)?;
    let (_artifacts,_pins)=install.pin_artifacts(std::time::Instant::now()+std::time::Duration::from_secs(30))?;
    let mut missing=Vec::new();let mut ancestor=data;
    while !ancestor.exists(){missing.push(ancestor.to_path_buf());ancestor=ancestor.parent().ok_or_else(failure)?;}
    let mut directories=crate::reviewed_artifact::pin_path(ancestor)?;
    for path in missing.into_iter().rev(){create_restricted_root(&path)?;directories.extend(crate::reviewed_artifact::pin_path(&path)?);}
    directories.extend(crate::reviewed_artifact::pin_path(data)?);
    install.engine_args=vec!["--data".into(),crate::desktop_bootstrap::script_directory(data)?];
    if let Some(parent)=crate::supervisor::normal_provider::read_normal_parent(&normal.outer.path,&normal.manifest.digest)?{
        install.startup=DesktopStartup::Normal(NormalProviderInstall{resources:normal,data_directory:data.into(),parent});
    }else{install.startup=DesktopStartup::KeylessNormal(normal);}
    let deployment=install.deployment_root.clone();
    let state=NativeDesktopState::reviewed(install)?;
    for path in [data.join("managed-desktop"),data.join("managed-desktop/source"),data.join("managed-desktop/deployment"),data.join("managed-desktop/deployment/work")] {
        if !path.exists(){create_restricted_root(&path)?}verify_restricted_root(&path)?;directories.extend(crate::reviewed_artifact::pin_path(&path)?);
    }
    if !profile.exists(){create_restricted_root(profile)?}directories.extend(crate::reviewed_artifact::pin_path(profile)?);
    state.retain_local_directories(deployment,directories)?;
    state.expect_main_profile(profile.canonicalize()?)?;
    Ok(state)
}
pub(crate) fn attest_main(view:&tauri::Webview,origin:String){
    use tauri::Manager;
    use crate::desktop_startup_diagnostics::{record as startup_diagnostic, Stage as StartupDiagnostic};
    let app=view.app_handle().clone();let Some(expected)=app.state::<NativeDesktopState>().expected_main_profile()else{return};
    crate::desktop_startup_diagnostics::record(crate::desktop_startup_diagnostics::Stage::AttestationRequested);
    let window=match view.window().hwnd(){Ok(value)=>value.0 as usize,Err(_)=>{startup_diagnostic(StartupDiagnostic::AttestationWindowUnavailable);return}};
    let failure_app=app.clone();
    if view.with_webview(move|platform|{
        let result=(||{if !crate::main_origin_allowed(origin.as_str()){startup_diagnostic(StartupDiagnostic::AttestationOriginRefused);return Err("managed_desktop_main_origin_refused".into())}crate::browser::preflight_browser_environment().map_err(|error|{startup_diagnostic(StartupDiagnostic::AttestationEnvironmentRefused);error})?;crate::browser::attest_browser_view(&platform.environment(),&platform.controller(),&expected).map_err(|error|{startup_diagnostic(StartupDiagnostic::AttestationViewRefused);error})})();
        let evidence=result.as_ref().ok().and_then(|proof|crate::supervisor::windows_owner::self_identity().ok().map(|identity|serde_json::json!({"kind":"managed_main_profile_verified","origin":origin,"windowHandle":window.to_string(),"app":{"pid":identity.pid,"createdAt":identity.created_at.to_string()},"browser":{"pid":proof.process.pid,"createdAt":proof.process.created_at.to_string()},"userDataFolder":proof.user_data_folder})));
        if app.state::<NativeDesktopState>().main_profile_result(result){if let Some(evidence)=evidence{eprintln!("MANAGED_MAIN_PROFILE {evidence}");}}
    }).is_err(){startup_diagnostic(StartupDiagnostic::AttestationDispatchRefused);let _=failure_app.state::<NativeDesktopState>().main_profile_result(Err("managed_desktop_main_unavailable".into()));}
}

#[cfg(test)]mod tests{
    use super::*;
    #[test]fn resource_names_cannot_escape(){for name in ["","../owner.exe","/owner.exe","a//b","a/./b","a\\b","C:/owner.exe","a\0b"]{assert!(!relative(name),"{name:?}")}assert!(relative("engine/assets/module.node"));}
    #[test]fn missing_or_foreign_manifest_refuses_before_data(){for bytes in [b"".as_slice(),b"{}",b"{\"version\":1,\"foreign\":true}"]{assert!(installation(Path::new("C:/unused"),Path::new("C:/unused-data"),bytes).is_err());}}
    #[test]fn actual_default_pins_preserve_existing_data_and_refuse_changed_resources(){
        use crate::supervisor::windows_owner::create_restricted_root;
        let temporary=std::env::temp_dir();let root=temporary.join(format!("managed-install-{}",crate::reviewed_artifact::random_reference().unwrap()));
        assert_eq!(root.parent(),Some(temporary.as_path()));create_restricted_root(&root).unwrap();
        let resources=root.join("resources");let version="a".repeat(64);let bundle=resources.join("managed").join(&version);
        for path in [&resources,&resources.join("managed"),&bundle,&bundle.join("runtime"),&bundle.join("driver"),&bundle.join("engine")]{create_restricted_root(path).unwrap();}
        let mut asset=|path:&str|{let full=bundle.join(path);std::fs::write(&full,b"fixture").unwrap();let hash=crate::reviewed_artifact::digest(&mut std::fs::File::open(full).unwrap(),std::time::Instant::now()+std::time::Duration::from_secs(5)).unwrap();serde_json::json!({"path":path,"digest":hash,"bytes":7})};
        let helper=asset("owner.exe");let runtime=asset("runtime/bun.exe");let driver=asset("driver/driver.js");let engine=asset("engine/engine.js");
        let outer=asset("normal-outer.exe");let build_id="1".repeat(40);
        let closure=crate::supervisor::normal_provider::NormalClosure{manifest:ReviewedArtifact{path:bundle.join("normal-engine.json"),digest:String::new()},build_id:build_id.clone(),outer:crate::supervisor::normal_provider::NormalFile{path:"normal-outer.exe".into(),digest:outer["digest"].as_str().unwrap().into(),bytes:7},runtime:crate::supervisor::normal_provider::NormalFile{path:"runtime/bun.exe".into(),digest:runtime["digest"].as_str().unwrap().into(),bytes:7},entry:crate::supervisor::normal_provider::NormalFile{path:"engine/engine.js".into(),digest:engine["digest"].as_str().unwrap().into(),bytes:7},assets:vec![],references:crate::supervisor::normal_provider::FixedReferences::None,data_directory:root.join("data")};
        std::fs::write(bundle.join("normal-engine.json"),closure.canonical_manifest().unwrap()).unwrap();
        let normal_path=bundle.join("normal-engine.json");let normal_digest=crate::reviewed_artifact::digest(&mut std::fs::File::open(&normal_path).unwrap(),std::time::Instant::now()+std::time::Duration::from_secs(5)).unwrap();
        let normal=serde_json::json!({"outer":outer,"manifest":{"path":"normal-engine.json","digest":normal_digest,"bytes":std::fs::metadata(normal_path).unwrap().len()},"references":"none"});
        let bytes=serde_json::to_vec(&serde_json::json!({"version":1,"tier":"trusted_bun_script","buildId":build_id,"directory":version,"helper":helper,"runtime":runtime,"driver":{"buildId":build_id,"entry":driver,"assets":[]},"engine":{"buildId":build_id,"entry":engine,"assets":[]},"normal":normal})).unwrap();
        let data=root.join("data");create_restricted_root(&data).unwrap();std::fs::write(data.join("existing-record"),b"preserved").unwrap();
        let canonical_resources=resources.canonicalize().unwrap();
        let (normalized,_)=installation(&canonical_resources,&data,&bytes).unwrap();
        assert!(!normalized.helper.path.to_str().unwrap().starts_with("\\\\?\\"));
        assert_eq!(normalized.helper.path.canonicalize().unwrap(),bundle.join("owner.exe").canonicalize().unwrap());
        let state=load_manifest(&canonical_resources,&data,&data.join("webview"),&bytes).unwrap();
        assert!(state.observed_registration().unwrap().is_none());
        assert_eq!(std::fs::read(data.join("existing-record")).unwrap(),b"preserved");
        assert!(std::fs::write(bundle.join("owner.exe"),b"changed").is_err());
        assert!(std::fs::rename(&data,root.join("foreign-data")).is_err());
        drop(state);
        std::fs::write(bundle.join("owner.exe"),b"changed").unwrap();
        let absent=root.join("new-data");assert!(load_manifest(&resources,&absent,&absent.join("webview"),&bytes).is_err());assert!(!absent.exists());
        assert!(root.is_absolute()&&root.parent()==Some(temporary.as_path()));std::fs::remove_dir_all(&root).unwrap();
    }
}
