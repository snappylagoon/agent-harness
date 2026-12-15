//! Reviewed installer entry, never a renderer-supplied launch specification. Packed programs remain unsupported here.
use super::{
    managed_desktop::{Process, Registration},
    reviewed_artifact::{digest, random_reference, PinnedArtifact, ReviewedArtifact},
    supervisor::windows_owner::{
        create_restricted_root, private_owner_request, process_identity, trusted_system_root,
        verify_private_file, verify_restricted_root, ProcessIdentity,
    },
};
use serde::{Deserialize, Serialize};
#[allow(unused_imports)]
use std::{
    fs::{File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Clone)]
pub(crate) struct ScriptInstall {
    pub runtime: ReviewedArtifact,
    pub script: ReviewedArtifact,
    pub assets: Vec<ScriptAsset>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct ScriptAsset {
    pub path: String,
    pub digest: String,
    pub bytes: u64,
}
impl ScriptInstall {
    fn artifacts(&self) -> io::Result<Vec<ReviewedArtifact>> {
        use std::{collections::HashSet, path::Component};
        if self.assets.len() > 32 {
            return Err(failure());
        }
        let root = self.script.path.parent().ok_or_else(failure)?;
        let mut seen = HashSet::new();
        let mut result = vec![self.runtime.clone(), self.script.clone()];
        for asset in &self.assets {
            let path = Path::new(&asset.path);
            if asset.bytes == 0
                || asset.bytes > 64 * 1024 * 1024
                || asset.path.is_empty()
                || asset.path.contains(':')
                || asset.path.contains('\\')
                || asset
                    .path
                    .split('/')
                    .any(|part| part.is_empty() || part == "." || part == "..")
                || path.is_absolute()
                || !path.components().all(|c| matches!(c, Component::Normal(_)))
                || !seen.insert(asset.path.to_ascii_lowercase())
            {
                return Err(failure());
            }
            let resolved = root.join(path);
            if std::fs::metadata(&resolved)?.len() != asset.bytes {
                return Err(failure());
            }
            result.push(ReviewedArtifact {
                path: resolved,
                digest: asset.digest.clone(),
            });
        }
        Ok(result)
    }
}
#[derive(Clone)]
pub(crate) struct DesktopInstall {
    pub helper: ReviewedArtifact,
    pub driver: Option<ScriptInstall>,
    pub engine: ScriptInstall,
    pub source_root: PathBuf,
    pub deployment_root: PathBuf,
    pub working_directory: PathBuf,
    pub engine_args: Vec<String>,
    pub build_id: String,
    pub startup:DesktopStartup,
}
#[derive(Clone)]
pub(crate) enum DesktopStartup{Ordinary,KeylessNormal(NormalProviderResources),Acceptance(ModelAcceptanceInstall),Normal(NormalProviderInstall)}
#[derive(Clone)]
pub(crate) struct NormalProviderResources{pub manifest:ReviewedArtifact,pub outer:ReviewedArtifact,pub outer_bytes:u64,pub runtime_bytes:u64,pub references:crate::supervisor::normal_provider::FixedReferences}
#[derive(Clone)]
pub(crate) struct NormalProviderInstall{pub resources:NormalProviderResources,pub data_directory:PathBuf,pub parent:crate::supervisor::normal_provider::NormalParent}
impl NormalProviderResources{
    pub(crate) fn closure(&self,engine:&ScriptInstall,build_id:&str,data:&Path)->io::Result<crate::supervisor::normal_provider::NormalClosure>{
        use crate::supervisor::normal_provider::{NormalClosure,NormalFile};
        let root=self.manifest.path.parent().ok_or_else(failure)?;
        if root.join("normal-outer.exe").canonicalize()?!=self.outer.path.canonicalize()?||root.join("runtime/bun.exe").canonicalize()?!=engine.runtime.path.canonicalize()?||root.join("engine/engine.js").canonicalize()?!=engine.script.path.canonicalize()?{return Err(failure())}
        Ok(NormalClosure{manifest:self.manifest.clone(),build_id:build_id.into(),outer:NormalFile{path:"normal-outer.exe".into(),digest:self.outer.digest.clone(),bytes:self.outer_bytes},runtime:NormalFile{path:"runtime/bun.exe".into(),digest:engine.runtime.digest.clone(),bytes:self.runtime_bytes},entry:NormalFile{path:"engine/engine.js".into(),digest:engine.script.digest.clone(),bytes:std::fs::metadata(&engine.script.path)?.len()},assets:engine.assets.iter().map(|asset|NormalFile{path:format!("engine/{}",asset.path),digest:asset.digest.clone(),bytes:asset.bytes}).collect(),references:self.references,data_directory:data.into()})
    }
}
impl NormalProviderInstall{
    fn bind(&self,install:&DesktopInstall,resource:&ResourceRecord,launch_key:&str,deadline:Instant)->io::Result<()>{
        if self.parent.manifest_digest!=self.resources.manifest.digest{return Err(failure())}
        let current=format!("LEASE {} {} {} {}",resource.owner.pid,resource.owner.created_at,resource.source_generation,resource.generation);
        let exact=||->io::Result<()>{if command(resource,&["CURRENT".into()],deadline)?!=current||directories(resource,deadline)?!=[resource.source_directory_file_id.clone(),resource.deployment_directory_file_id.clone(),resource.deployment_id.clone()]{return Err(failure())}Ok(())};exact()?;
        let closure=self.resources.closure(&install.engine,&install.build_id,&self.data_directory)?;let proof=closure.pin(deadline)?;
        let mut fields=vec!["NORMAL_PROVIDER_BIND".into(),self.parent.nonce.clone(),launch_key.into(),self.parent.publisher_name.clone(),self.parent.publisher.pid.to_string(),self.parent.publisher.created_at.to_string(),self.parent.outer.pid.to_string(),self.parent.outer.created_at.to_string(),hex(&script_directory(&self.resources.manifest.path)?),self.resources.manifest.digest.clone(),install.build_id.clone(),self.resources.references.wire().into(),hex(&script_directory(&self.data_directory)?)];
        for file in [&closure.outer,&closure.runtime,&closure.entry]{fields.extend([hex(&file.path),file.digest.clone(),file.bytes.to_string()]);}fields.push(closure.assets.len().to_string());for file in &closure.assets{fields.extend([hex(&file.path),file.digest.clone(),file.bytes.to_string()]);}
        if command(resource,&fields,deadline)?!="NORMAL_KEY_PENDING"{return Err(failure())}
        println!("NORMAL_ARM1 {} {} {} {} {} {launch_key} {} {} {} {} {}",resource.pipe_name,resource.owner.pid,resource.owner.created_at,resource.source_generation,resource.generation,resource.source_directory_file_id,resource.deployment_directory_file_id,proof.data_directory_file_id,self.parent.nonce,self.resources.manifest.digest);io::stdout().flush()?;
        let timeout=deadline.saturating_duration_since(Instant::now()).as_millis().min(25000);if timeout==0{return Err(failure())}
        let owner=ProcessIdentity{pid:resource.owner.pid,created_at:resource.owner.created_at.parse().map_err(|_|failure())?};
        let result=private_owner_request(&format!("{}-normal-key",resource.pipe_name),&owner,&format!("NORMAL_KEY_WAIT {} {} {launch_key} {timeout}",resource.source_generation,resource.generation),deadline)?;
        if !matches!(result.as_str(),"NORMAL_KEY_READY"|"NORMAL_KEY_UNAVAILABLE"){return Err(failure())}exact()
    }
    fn consumed(&self,process:&Process,generation:u64,launch_key:&str)->io::Result<()>{println!("NORMAL_CONSUMED {} {} {} {} {generation} {launch_key}",self.parent.nonce,self.resources.manifest.digest,process.pid,process.created_at);io::stdout().flush()}
}
#[derive(Clone)]
pub(crate) struct ModelAcceptanceInstall{
    pub directory:PathBuf,
    pub data_directory:PathBuf,
    pub configuration:ReviewedArtifact,
    pub manifest:ReviewedArtifact,
    pub publisher_name:String,
    pub publisher:ProcessIdentity,
    pub task_id:String,
}
#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
struct ModelConfiguration{version:u8,model:String,provider_id:String,credential_ref:String,context_length:u64,max_completion_tokens:u64,max_output_tokens:u64}
fn validate_model_configuration(bytes:&[u8])->io::Result<()>{
    let value:ModelConfiguration=serde_json::from_slice(bytes).map_err(|_|failure())?;
    if bytes.len()>4096||value.version!=1||value.model!="deepseek:deepseek-flash"||value.provider_id!="deepseek"||value.credential_ref!="secret:env:DEEPSEEK_API_KEY"||value.context_length==0||value.context_length>1048576||value.max_completion_tokens==0||value.max_completion_tokens>393216||value.max_completion_tokens>value.context_length||value.max_output_tokens==0||value.max_output_tokens>8192||value.max_output_tokens>value.max_completion_tokens||serde_json::to_vec(&value).map_err(|_|failure())?!=bytes{return Err(failure())}Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]struct ManifestRuntime{program:PathBuf,digest:String}
#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct ModelManifest{version:u8,tier:String,build_id:String,runtime:ManifestRuntime,entry:ScriptAsset,assets:Vec<ScriptAsset>}
impl ModelAcceptanceInstall{
    fn closure(&self,engine:&ScriptInstall,build_id:&str,deadline:Instant)->io::Result<crate::supervisor::acceptance_credential::EngineClosure>{
        use crate::supervisor::acceptance_credential::{ClosureEntry,EngineClosure};
        if self.configuration.path.file_name()!=Some(std::ffi::OsStr::new("configuration.json"))||self.configuration.path.parent().ok_or_else(failure)?.canonicalize()?!=self.directory.canonicalize()?{return Err(failure())}
        let mut manifest=self.manifest.pin(deadline)?;let mut config=self.configuration.pin(deadline)?;
        validate_model_configuration(&config.private_bytes(4096)?)?;
        let manifest:ModelManifest=serde_json::from_slice(&manifest.private_bytes(65536)?).map_err(|_|failure())?;
        let root=self.manifest.path.parent().ok_or_else(failure)?;
        if manifest.version!=1||manifest.tier!="trusted_bun_script"||manifest.build_id!=build_id||manifest.runtime.program.canonicalize()?!=engine.runtime.path.canonicalize()?||manifest.runtime.digest!=engine.runtime.digest||root.join(&manifest.entry.path).canonicalize()?!=engine.script.path.canonicalize()?||manifest.entry.digest!=engine.script.digest||manifest.assets!=engine.assets{return Err(failure())}
        let entry=|value:ScriptAsset|ClosureEntry{path:value.path,digest:value.digest,bytes:value.bytes};
        Ok(EngineClosure{manifest:self.manifest.clone(),runtime:ReviewedArtifact{path:manifest.runtime.program,digest:manifest.runtime.digest},build_id:manifest.build_id,entry:entry(manifest.entry),assets:manifest.assets.into_iter().map(entry).collect(),configuration:self.configuration.clone(),acceptance_directory:self.directory.clone(),data_directory:self.data_directory.clone()})
    }
    fn bind(&self,install:&DesktopInstall,resource:&ResourceRecord,launch_key:&str,deadline:Instant)->io::Result<()>{
        // READY was observed on the independent controller wait pipe. Re-read native
        // identity/scope before binding and again after waiting; neither wait owns main.
        let current=format!("LEASE {} {} {} {}",resource.owner.pid,resource.owner.created_at,resource.source_generation,resource.generation);
        let exact=||->io::Result<()>{if command(resource,&["CURRENT".into()],deadline)?!=current||directories(resource,deadline)?!=[resource.source_directory_file_id.clone(),resource.deployment_directory_file_id.clone(),resource.deployment_id.clone()]{return Err(failure())}Ok(())};
        exact()?;
        let closure=self.closure(&install.engine,&install.build_id,deadline)?;
        let mut fields=vec!["ACCEPTANCE_KEY_BIND".into(),self.task_id.clone(),launch_key.into(),self.publisher_name.clone(),self.publisher.pid.to_string(),self.publisher.created_at.to_string(),hex(&text(&closure.manifest.path)?),closure.manifest.digest.clone(),hex(&text(&closure.runtime.path)?),closure.runtime.digest.clone(),closure.build_id.clone(),hex(&closure.entry.path),closure.entry.digest.clone(),closure.entry.bytes.to_string(),hex(&text(&closure.configuration.path)?),closure.configuration.digest.clone(),hex(&text(&closure.acceptance_directory)?),hex(&text(&closure.data_directory)?),closure.assets.len().to_string()];
        for asset in closure.assets{fields.extend([hex(&asset.path),asset.digest,asset.bytes.to_string()]);}
        if command(resource,&fields,deadline)?!="KEY_PENDING"{return Err(failure())}
        verify_restricted_root(&self.directory)?;
        let final_path=self.directory.join("credential.arm.json");if final_path.exists(){return Err(failure())}
        let data_pins=crate::reviewed_artifact::pin_path(&self.data_directory)?;
        let data_directory_file_id=crate::supervisor::windows_owner::held_file_identity(data_pins.first().ok_or_else(failure)?)?.1;
        let bytes=serde_json::to_vec(&serde_json::json!({"version":1,"kind":"acceptance_key_arm","taskId":self.task_id,"owner":resource.owner,"sourceDirectoryFileId":resource.source_directory_file_id,"deploymentDirectoryFileId":resource.deployment_directory_file_id,"dataDirectoryFileId":data_directory_file_id,"sourceGeneration":resource.source_generation,"generation":resource.generation,"launchKey":launch_key,"engineManifestDigest":self.manifest.digest,"configurationDigest":self.configuration.digest})).map_err(|_|failure())?;
        let temporary=self.directory.join(format!("credential-arm-{}.partial",random_reference()?));
        let mut file=OpenOptions::new().write(true).create_new(true).share_mode(1).custom_flags(0x00200000).open(&temporary)?;verify_private_file(&file)?;file.write_all(&bytes)?;file.sync_all()?;drop(file);std::fs::rename(temporary,final_path)?;
        let timeout=deadline.checked_duration_since(Instant::now()).ok_or_else(failure)?.as_millis().min(25000);
        if timeout==0{return Err(failure())}
        let owner=ProcessIdentity{pid:resource.owner.pid,created_at:resource.owner.created_at.parse().map_err(|_|failure())?};
        let response=private_owner_request(&format!("{}-acceptance-key",resource.pipe_name),&owner,&format!("KEY_WAIT {} {} {launch_key} {timeout}",resource.source_generation,resource.generation),deadline)?;
        if response!="KEY_READY"{return Err(failure())}exact()
    }
}
impl DesktopInstall {
    pub(crate) fn pin_artifacts(
        &self,
        deadline: Instant,
    ) -> io::Result<(Vec<ReviewedArtifact>, Vec<PinnedArtifact>)> {
        let driver = self.driver.as_ref().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::Unsupported,
                "managed_desktop_reviewed_driver_unavailable",
            )
        })?;
        let mut artifacts = vec![self.helper.clone()];
        artifacts.extend(driver.artifacts()?);
        artifacts.extend(self.engine.artifacts()?);
        if let DesktopStartup::Acceptance(model)=&self.startup{
            // Validate the same complete closure in the desktop before controller READY.
            let _proof=model.closure(&self.engine,&self.build_id,deadline)?.pin(deadline)?;
            artifacts.extend([model.manifest.clone(),model.configuration.clone()]);
        }
        if let DesktopStartup::Normal(normal)=&self.startup{let _proof=normal.resources.closure(&self.engine,&self.build_id,&normal.data_directory)?.pin(deadline)?;artifacts.extend([normal.resources.manifest.clone(),normal.resources.outer.clone()]);}
        if let DesktopStartup::KeylessNormal(normal)=&self.startup{let _proof=normal.closure(&self.engine,&self.build_id,&self.source_root)?.pin_resources(deadline)?;artifacts.extend([normal.manifest.clone(),normal.outer.clone()]);}
        let pins = artifacts
            .iter()
            .map(|artifact| artifact.pin(deadline))
            .collect::<io::Result<Vec<_>>>()?;
        driver.artifacts()?;
        self.engine.artifacts()?;
        Ok((artifacts, pins))
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ArtifactRecord {
    program: String,
    digest: String,
}
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScriptRecord {
    program: String,
    program_digest: String,
    script: String,
    script_digest: String,
    assets: Vec<ScriptAsset>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResourceRecord {
    pipe_name: String,
    owner: Process,
    source_root: String,
    deployment_root: String,
    source_file_id: String,
    deployment_file_id: String,
    source_directory_file_id:String,
    deployment_directory_file_id:String,
    deployment_id:String,
    source_generation: u64,
    generation: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PreviousRecord {
    launch_id: String,
    connection_ref: String,
    process: Process,
    generation: u64,
    credential_ref: String,
    artifact_digest: String,
    build_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Stage {
    Prepared {},
    Bootstrapped {
        previous: PreviousRecord,
        controller: ControllerRecord,
    },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ControllerRecord {
    launch_id: String,
    process: Process,
    generation: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    version: u32,
    tier: String,
    client_tier: String,
    helper: ArtifactRecord,
    driver: ScriptRecord,
    engine: ScriptRecord,
    resource: ResourceRecord,
    stage: Stage,
}
fn failure() -> io::Error {
    io::Error::other("managed_desktop_bootstrap_unconfirmed")
}
/// Only the normal parent's actual CLOSED reply plus retained owner exit calls this.
/// Delete the verified file object, never an unchecked path or a saved closed boolean.
pub(crate) fn retire_registration(root:&Path,expected:&Registration)->io::Result<()>{
    use std::{io::Read,os::windows::io::AsRawHandle};
    #[link(name="kernel32")]unsafe extern "system"{fn SetFileInformationByHandle(file:*mut std::ffi::c_void,class:u32,data:*const std::ffi::c_void,size:u32)->i32;}
    verify_restricted_root(root)?;
    let _ancestors=crate::reviewed_artifact::pin_path(root)?;
    let path=root.join("native-desktop-registration.json");crate::reviewed_artifact::safe_absolute(&path)?;
    let mut file=OpenOptions::new().access_mode(0x80000000|0x10000).share_mode(1).custom_flags(0x00200000).open(path)?;
    verify_private_file(&file)?;
    if file.metadata()?.len()>16384{return Err(failure())}
    let mut bytes=Vec::new();Read::by_ref(&mut file).take(16385).read_to_end(&mut bytes)?;
    let record:Record=serde_json::from_slice(&bytes).map_err(|_|failure())?;
    if registration(&record.resource)!=*expected||PathBuf::from(&record.resource.deployment_root).canonicalize()?!=root.canonicalize()?{return Err(failure())}
    let delete:u32=1;
    if unsafe{SetFileInformationByHandle(file.as_raw_handle(),4,(&delete as *const u32).cast(),4)}==0{return Err(std::io::Error::last_os_error())}Ok(())
}
pub(crate) fn script_directory(path:&Path)->io::Result<String>{
    let value=path.to_str().ok_or_else(failure)?;
    let normalized=value.strip_prefix("\\\\?\\").unwrap_or(value);
    let script=PathBuf::from(normalized);
    crate::reviewed_artifact::safe_absolute(&script)?;
    if script.canonicalize()?!=path.canonicalize()?{return Err(failure())}
    Ok(normalized.into())
}
fn text(path: &Path) -> io::Result<String> {
    path.to_str().map(str::to_string).ok_or_else(failure)
}
fn hex(value: &str) -> String {
    value
        .as_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn unhex(value: &str) -> io::Result<String> {
    if value.len() % 2 != 0 || value.len() > 32768 {
        return Err(failure());
    }
    let bytes = value
        .as_bytes()
        .chunks_exact(2)
        .map(|p| {
            let a = (p[0] as char).to_digit(16).ok_or_else(failure)?;
            let b = (p[1] as char).to_digit(16).ok_or_else(failure)?;
            Ok((a * 16 + b) as u8)
        })
        .collect::<io::Result<Vec<_>>>()?;
    String::from_utf8(bytes).map_err(|_| failure())
}
fn command(record: &ResourceRecord, fields: &[String], deadline: Instant) -> io::Result<String> {
    let timeout = deadline
        .saturating_duration_since(Instant::now())
        .as_millis()
        .min(30000);
    if timeout == 0 {
        return Err(failure());
    }
    let owner = ProcessIdentity {
        pid: record.owner.pid,
        created_at: record.owner.created_at.parse().map_err(|_| failure())?,
    };
    let frame = [
        vec![
            "OWNER1".into(),
            record.source_generation.to_string(),
            record.generation.to_string(),
            timeout.to_string(),
        ],
        fields.to_vec(),
    ]
    .concat()
    .join("\t");
    let reply = private_owner_request(&record.pipe_name, &owner, &frame, deadline)?;
    if reply == "REFUSED" {
        return Err(failure());
    }
    Ok(reply)
}
fn wait_controller(
    record: &ResourceRecord,
    launch: &str,
    phase: &str,
    deadline: Instant,
) -> io::Result<String> {
    private_owner_request(
        &format!("{}-controller", record.pipe_name),
        &ProcessIdentity {
            pid: record.owner.pid,
            created_at: record.owner.created_at.parse().map_err(|_| failure())?,
        },
        &format!("WAIT {launch} {phase}"),
        deadline,
    )
}
fn script_record(script: &ScriptInstall) -> io::Result<ScriptRecord> {
    Ok(ScriptRecord {
        program: text(&script.runtime.path)?,
        program_digest: script.runtime.digest.clone(),
        script: text(&script.script.path)?,
        script_digest: script.script.digest.clone(),
        assets: script.assets.clone(),
    })
}
fn publish(root: &Path, record: &Record) -> io::Result<()> {
    verify_restricted_root(root)?;
    let temporary = root.join(format!(
        "native-desktop-registration-{}.tmp",
        random_reference()?
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .share_mode(1)
        .open(&temporary)?;
    verify_private_file(&file)?;
    let bytes = serde_json::to_vec(record).map_err(|_| failure())?;
    file.write_all(&bytes)?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(temporary, root.join("native-desktop-registration.json"))
}
fn registration(record: &ResourceRecord) -> Registration {
    Registration {
        pipe_name: record.pipe_name.clone(),
        owner: record.owner.clone(),
        source_generation: record.source_generation,
        generation: record.generation,
        source_file_id: record.source_file_id.clone(),
        deployment_file_id: record.deployment_file_id.clone(),
        source_directory_file_id:record.source_directory_file_id.clone(),
        deployment_directory_file_id:record.deployment_directory_file_id.clone(),
        deployment_id:record.deployment_id.clone(),
    }
}
fn key(value: &str, deadline: Instant) -> io::Result<String> {
    digest(&mut value.as_bytes(), deadline)
}
fn directories(resource:&ResourceRecord,deadline:Instant)->io::Result<[String;3]>{
    let response=command(resource,&["DIRECTORIES".into()],deadline)?;
    let fields:Vec<_>=response.split(' ').collect();
    if fields.len()!=6||fields[0]!="DIRECTORIES"||unhex(fields[1])?!=resource.source_root||unhex(fields[2])?!=resource.deployment_root||!fields[3..5].iter().all(|id|id.len()==48&&id.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)))||fields[5].strip_prefix("deployment:")!=Some(fields[4]){return Err(failure())}
    Ok([fields[3].into(),fields[4].into(),fields[5].into()])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normal_registration_retirement_deletes_only_the_matching_private_file_object(){
        let temporary=std::env::temp_dir();let root=temporary.join(format!("normal-registration-{}",random_reference().unwrap()));
        assert_eq!(root.parent(),Some(temporary.as_path()));create_restricted_root(&root).unwrap();
        let script=||ScriptRecord{program:"C:/fixture/bun.exe".into(),program_digest:"a".repeat(64),script:"C:/fixture/entry.js".into(),script_digest:"b".repeat(64),assets:vec![]};
        let resource=ResourceRecord{pipe_name:"fixture".into(),owner:Process{pid:1,created_at:"1".into()},source_root:"C:/fixture/source".into(),deployment_root:root.canonicalize().unwrap().to_string_lossy().into(),source_file_id:"a".repeat(48),deployment_file_id:"b".repeat(48),source_directory_file_id:"c".repeat(48),deployment_directory_file_id:"d".repeat(48),deployment_id:format!("deployment:{}","d".repeat(48)),source_generation:1,generation:1};
        let expected=registration(&resource);
        let record=Record{version:1,tier:"trusted_bun_script".into(),client_tier:"desktop".into(),helper:ArtifactRecord{program:"C:/fixture/helper.exe".into(),digest:"a".repeat(64)},driver:script(),engine:script(),resource,stage:Stage::Prepared{}};
        let path=root.join("native-desktop-registration.json");std::fs::write(&path,serde_json::to_vec(&record).unwrap()).unwrap();
        let mut foreign=expected.clone();foreign.owner.created_at="2".into();
        assert!(retire_registration(&root,&foreign).is_err());assert!(path.exists());
        retire_registration(&root,&expected).unwrap();assert!(!path.exists());
        assert!(root.is_absolute()&&root.parent()==Some(temporary.as_path()));std::fs::remove_dir_all(&root).unwrap();
    }
    #[test]
    fn model_configuration_is_exact_finite_reference_only_json(){
        let valid=r#"{"version":1,"model":"deepseek:deepseek-flash","provider_id":"deepseek","credential_ref":"secret:env:DEEPSEEK_API_KEY","context_length":128000,"max_completion_tokens":8192,"max_output_tokens":2048}"#;
        assert!(validate_model_configuration(valid.as_bytes()).is_ok());
        for value in [valid.replace("secret:env:DEEPSEEK_API_KEY","literal-key"),valid.replace("128000","0"),valid.replace("8192","9999999"),valid.replace("}",",\"provider_id\":\"deepseek\"}"),valid.replace("}",",\"other\":1}"),format!("{valid}\n")]{assert!(validate_model_configuration(value.as_bytes()).is_err())}
    }
    #[test]
    fn missing_driver_refuses_before_files_or_processes() {
        let absent = ReviewedArtifact {
            path: PathBuf::from("fixture-must-not-be-inspected"),
            digest: "0".repeat(64),
        };
        let install = DesktopInstall {
            helper: absent.clone(),
            driver: None,
            engine: ScriptInstall {
                runtime: absent.clone(),
                script: absent,
                assets: vec![],
            },
            source_root: PathBuf::new(),
            deployment_root: PathBuf::new(),
            working_directory: PathBuf::new(),
            engine_args: vec![],
            build_id: "fixture".into(),
            startup:DesktopStartup::Ordinary,
        };
        let error = match bootstrap(&install, Instant::now()) {
            Ok(_) => panic!("missing driver accepted"),
            Err(error) => error,
        };
        assert_eq!(
            error.to_string(),
            "managed_desktop_reviewed_driver_unavailable"
        );
    }
    #[test]
    fn registration_stage_is_strict_and_contains_no_bootstrap_credentials() {
        assert!(
            serde_json::from_str::<Stage>(r#"{"kind":"prepared","capability":"foreign"}"#).is_err()
        );
        assert_eq!(
            serde_json::to_string(&Stage::Prepared {}).unwrap(),
            r#"{"kind":"prepared"}"#
        );
    }
    #[test]
    fn legacy_resource_cannot_acquire_directory_authority_from_generation_file_fields(){
        let legacy=serde_json::json!({"pipeName":"fixture","owner":{"pid":1,"createdAt":"1"},"sourceRoot":"C:/task/source","deploymentRoot":"C:/task/deployment","sourceFileId":"a".repeat(48),"deploymentFileId":"b".repeat(48),"sourceGeneration":1,"generation":1});
        assert!(serde_json::from_value::<ResourceRecord>(legacy).is_err());
    }
    #[test]
    fn relative_asset_contract_refuses_escape_and_unbounded_closure_before_io() {
        let inert = ReviewedArtifact {
            path: PathBuf::from("C:/fixture/entry.js"),
            digest: "0".repeat(64),
        };
        for path in [
            "../escape",
            "/absolute",
            "a\\b",
            "a:b",
            "assets/./x",
            "assets//x",
            "",
        ] {
            let script = ScriptInstall {
                runtime: inert.clone(),
                script: inert.clone(),
                assets: vec![ScriptAsset {
                    path: path.into(),
                    digest: "0".repeat(64),
                    bytes: 1,
                }],
            };
            assert!(script.artifacts().is_err(), "{path}");
        }
        let script = ScriptInstall {
            runtime: inert.clone(),
            script: inert,
            assets: (0..33)
                .map(|_| ScriptAsset {
                    path: "asset".into(),
                    digest: "0".repeat(64),
                    bytes: 1,
                })
                .collect(),
        };
        assert!(script.artifacts().is_err());
        assert!(serde_json::from_str::<ScriptAsset>(
            r#"{"path":"x","digest":"x","bytes":1,"capability":"foreign"}"#
        )
        .is_err());
    }
    #[test]
    fn exact_asset_closure_pins_parent_and_refuses_tamper_or_size_mismatch() {
        let temporary = std::env::temp_dir();
        let root = temporary.join(format!("selfedit-assets-{}", random_reference().unwrap()));
        assert!(root.is_absolute() && root.parent() == Some(temporary.as_path()));
        create_restricted_root(&root).unwrap();
        let result = (|| -> io::Result<()> {
            std::fs::create_dir(root.join("assets"))?;
            std::fs::write(root.join("entry.js"), b"// inert fixture")?;
            std::fs::write(root.join("assets/data.bin"), b"inert fixture")?;
            let artifact = |path: PathBuf| -> io::Result<ReviewedArtifact> {
                let hash = digest(
                    &mut std::fs::File::open(&path)?,
                    Instant::now() + Duration::from_secs(2),
                )?;
                Ok(ReviewedArtifact { path, digest: hash })
            };
            let entry = artifact(root.join("entry.js"))?;
            let asset = artifact(root.join("assets/data.bin"))?;
            let mut script = ScriptInstall {
                runtime: entry.clone(),
                script: entry,
                assets: vec![ScriptAsset {
                    path: "assets/data.bin".into(),
                    digest: asset.digest,
                    bytes: 13,
                }],
            };
            let artifacts = script.artifacts()?;
            let pins = artifacts
                .iter()
                .map(|a| a.pin(Instant::now() + Duration::from_secs(2)))
                .collect::<io::Result<Vec<_>>>()?;
            assert!(std::fs::rename(root.join("assets"), root.join("renamed")).is_err());
            assert!(std::fs::write(root.join("assets/data.bin"), b"changed").is_err());
            drop(pins);
            script.assets[0].bytes = 1;
            assert!(script.artifacts().is_err());
            script.assets[0].bytes = 13;
            script.assets[0].digest = "0".repeat(64);
            let values = script.artifacts()?;
            assert!(values
                .last()
                .unwrap()
                .pin(Instant::now() + Duration::from_secs(2))
                .is_err());
            Ok(())
        })();
        assert!(root.is_absolute() && root.parent() == Some(temporary.as_path()));
        std::fs::remove_dir_all(&root).unwrap();
        result.unwrap();
    }
}
/// No reviewed external driver means no helper/previous spawn. Caller retains pins until registration;
/// the same native owner also PINs them, so window/process exit cannot unpin a running driver script.
pub(crate) fn bootstrap(
    install: &DesktopInstall,
    deadline: Instant,
) -> io::Result<(Registration, Vec<PinnedArtifact>)> {
    let driver = install.driver.as_ref().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::Unsupported,
            "managed_desktop_reviewed_driver_unavailable",
        )
    })?;
    let (artifacts, pins) = install.pin_artifacts(deadline)?;
    if install.engine_args.len() > 32
        || install
            .engine_args
            .iter()
            .any(|a| a.len() > 4096 || a.contains('\0'))
        || install.build_id.is_empty()
        || install.build_id.len() > 128
    {
        return Err(failure());
    }
    let path = install
        .deployment_root
        .join("native-desktop-registration.json");
    if path.exists() {
        use std::{io::Read, os::windows::fs::MetadataExt};
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(1)
            .custom_flags(0x00200000)
            .open(path)?;
        verify_private_file(&file)?;
        if file.metadata()?.file_attributes() & 0x400 != 0 || file.metadata()?.len() > 16384 {
            return Err(failure());
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let record: Record = serde_json::from_slice(&bytes).map_err(|_| failure())?;
        if record.version != 1
            || record.client_tier != "desktop"
            || record.tier != "trusted_bun_script"
            || record.helper.program != text(&install.helper.path)?
            || record.helper.digest != install.helper.digest
            || record.driver != script_record(driver)?
            || record.engine != script_record(&install.engine)?
        {
            return Err(failure());
        }
        let roots = command(&record.resource, &["ROOTS".into()], deadline)?;
        let roots: Vec<_> = roots.split(' ').collect();
        if roots.len() != 5
            || roots[0] != "ROOTS"
            || roots[3] != record.resource.source_file_id
            || roots[4] != record.resource.deployment_file_id
        {
            return Err(failure());
        }
        if directories(&record.resource,deadline)?!=[record.resource.source_directory_file_id.clone(),record.resource.deployment_directory_file_id.clone(),record.resource.deployment_id.clone()]{return Err(failure())}
        // Reconnect only to the same OS-birth/DACL-verified custody process. Never adopt an OS engine.
        return Ok((registration(&record.resource), pins));
    }
    if !install.working_directory.exists() {
        create_restricted_root(&install.working_directory)?;
    }
    verify_restricted_root(&install.working_directory)?;
    let client = super::supervisor::windows_owner::self_identity()?;
    let mut child = Command::new(&install.helper.path)
        .args([
            "--desktop-client",
            &client.pid.to_string(),
            &client.created_at.to_string(),
        ])
        .args([&install.source_root, &install.deployment_root])
        .current_dir(&install.working_directory)
        .env_clear()
        .env("SystemRoot", trusted_system_root()?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(0x00000008 | 0x00000200 | 0x08000000)
        .spawn()?;
    let identity = process_identity(child.id(), child.as_raw_handle())?;
    let stdout = child.stdout.take().ok_or_else(failure)?;
    let (send, receive) = mpsc::sync_channel(4);
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if line.len() > 16384 {
                        break;
                    }
                    if send.send(line.trim_end().to_string()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let line = |deadline: Instant| {
        receive
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| failure())
    };
    let lease = match line(deadline) {
        Ok(line) => line,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let parts: Vec<_> = lease.split(' ').collect();
    if parts.len() != 5
        || parts[0] != "LEASE"
        || parts[1] != identity.pid.to_string()
        || parts[2] != identity.created_at.to_string()
    {
        let _ = child.kill();
        let _ = child.wait();
        return Err(failure());
    }
    let pipe_name = format!("managed-desktop-{}-{}", identity.pid, identity.created_at);
    let mut input = child.stdin.take().ok_or_else(failure)?;
    writeln!(input, "MANAGED {pipe_name}")?;
    input.flush()?;
    if line(deadline)? != "MANAGED" {
        return Err(failure());
    }
    let mut resource = ResourceRecord {
        pipe_name,
        owner: Process {
            pid: identity.pid,
            created_at: identity.created_at.to_string(),
        },
        source_root: text(&install.source_root)?,
        deployment_root: text(&install.deployment_root)?,
        source_file_id: String::new(),
        deployment_file_id: String::new(),
        source_directory_file_id:String::new(),
        deployment_directory_file_id:String::new(),
        deployment_id:String::new(),
        source_generation: parts[3].parse().map_err(|_| failure())?,
        generation: parts[4].parse().map_err(|_| failure())?,
    };
    let roots = command(&resource, &["ROOTS".into()], deadline)?;
    let roots: Vec<_> = roots.split(' ').collect();
    if roots.len() != 5 || roots[0] != "ROOTS" {
        return Err(failure());
    }
    resource.source_root = unhex(roots[1])?;
    resource.deployment_root = unhex(roots[2])?;
    resource.source_file_id = roots[3].into();
    resource.deployment_file_id = roots[4].into();
    let [source_directory_file_id,deployment_directory_file_id,deployment_id]=directories(&resource,deadline)?;
    resource.source_directory_file_id=source_directory_file_id;resource.deployment_directory_file_id=deployment_directory_file_id;resource.deployment_id=deployment_id;
    let mut record = Record {
        version: 1,
        tier: "trusted_bun_script".into(),
        client_tier: "desktop".into(),
        helper: ArtifactRecord {
            program: text(&install.helper.path)?,
            digest: install.helper.digest.clone(),
        },
        driver: script_record(driver)?,
        engine: script_record(&install.engine)?,
        resource,
        stage: Stage::Prepared {},
    };
    publish(&install.deployment_root, &record)?;
    for artifact in &artifacts {
        if command(
            &record.resource,
            &["PIN".into(), hex(&text(&artifact.path)?)],
            deadline,
        )? != "PINNED"
        {
            return Err(failure());
        }
    }
    let controller_id = format!("driver-{}", random_reference()?);
    let controller_key = key(&controller_id, deadline)?;
    let prepared = serde_json::to_string(&record).map_err(|_| failure())?;
    let ready = command(
        &record.resource,
        &[
            "CONTROLLER_START".into(),
            controller_key.clone(),
            hex(&text(&driver.runtime.path)?),
            hex(&text(&install.working_directory)?),
            "3".into(),
            hex("--no-install"),
            hex("--no-env-file"),
            hex(&text(&driver.script.path)?),
            hex(&prepared),
        ],
        deadline,
    )?;
    if !ready.starts_with("CONTROLLER ") {
        return Err(failure());
    }
    if wait_controller(&record.resource, &controller_key, "READY", deadline)? != ready {
        return Err(failure());
    }
    let controller: Vec<_> = ready.split(' ').collect();
    if controller.len() != 4 {
        return Err(failure());
    }
    let controller = ControllerRecord {
        launch_id: controller_id,
        process: Process {
            pid: controller[2].parse().map_err(|_| failure())?,
            created_at: controller[3].into(),
        },
        generation: controller[1].parse().map_err(|_| failure())?,
    };
    let launch_id = format!("bootstrap-{}", random_reference()?);
    let launch_key = key(&launch_id, deadline)?;
    match &install.startup{DesktopStartup::Ordinary|DesktopStartup::KeylessNormal(_)=>{},DesktopStartup::Acceptance(model)=>model.bind(install,&record.resource,&launch_key,deadline)?,DesktopStartup::Normal(normal)=>normal.bind(install,&record.resource,&launch_key,deadline)?}
    let connection_ref = format!("native:{}", random_reference()?);
    let credential_ref = format!("native:{}", random_reference()?);
    let token = format!("agha_launch_{}", random_reference()?);
    let mut fields = vec![
        "LAUNCH_BOOTSTRAP".into(),
        launch_key.clone(),
        hex(&text(&install.engine.runtime.path)?),
        hex(&text(&install.working_directory)?),
        hex(&connection_ref),
        hex(&token),
        String::new(),
        (install.engine_args.len() + 3).to_string(),
        hex("--no-install"),
        hex("--no-env-file"),
        hex(&text(&install.engine.script.path)?),
    ];
    fields.extend(install.engine_args.iter().map(|a| hex(a)));
    let started = command(&record.resource, &fields, deadline)?;
    let started: Vec<_> = started.split(' ').collect();
    if started.len() != 5 || started[0] != "STARTED" {
        return Err(failure());
    }
    let previous = PreviousRecord {
        launch_id,
        connection_ref,
        process: Process {
            pid: started[2].parse().map_err(|_| failure())?,
            created_at: started[3].into(),
        },
        generation: started[1].parse().map_err(|_| failure())?,
        credential_ref,
        artifact_digest: install.engine.script.digest.clone(),
        build_id: install.build_id.clone(),
    };
    if let DesktopStartup::Normal(normal)=&install.startup{normal.consumed(&previous.process,previous.generation,&launch_key)?;}
    record.stage = Stage::Bootstrapped {
        previous: previous.clone(),
        controller,
    };
    publish(&install.deployment_root, &record)?;
    let bootstrapped = serde_json::to_string(&record).map_err(|_| failure())?;
    if command(
        &record.resource,
        &[
            "CONTROLLER_BOOTSTRAP".into(),
            controller_key.clone(),
            hex(&bootstrapped),
        ],
        deadline,
    )? != ready
    {
        return Err(failure());
    }
    if wait_controller(&record.resource, &controller_key, "BOOTSTRAPPED", deadline)? != ready {
        return Err(failure());
    }
    let offered = command(
        &record.resource,
        &[
            "OFFER".into(),
            key(&previous.launch_id, deadline)?,
            "bootstrap".into(),
            previous.artifact_digest,
            hex(&previous.build_id),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            String::new(),
        ],
        deadline,
    )?;
    if offered != "OFFERED" {
        return Err(failure());
    }
    // Dropping app-held stdio/process handles deliberately does not stop either native-owned process.
    drop(input);
    drop(child);
    Ok((registration(&record.resource), pins))
}
