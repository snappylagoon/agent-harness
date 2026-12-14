#![cfg_attr(windows, windows_subsystem = "windows")]
//! Read-only disposable diagnostic of an exact named Job Object. Never an adoption/stop API.
#[path="../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]mod native;
use std::{ffi::c_void,io,fs::OpenOptions,os::windows::{ffi::{OsStrExt,OsStringExt},fs::OpenOptionsExt,io::FromRawHandle},ptr};
type Handle=*mut c_void;
#[link(name="kernel32")]unsafe extern "system"{
 fn OpenJobObjectW(access:u32,inherit:i32,name:*const u16)->Handle;
 fn QueryInformationJobObject(job:Handle,class:u32,info:*mut c_void,size:u32,length:*mut u32)->i32;
 fn OpenProcess(access:u32,inherit:i32,pid:u32)->Handle;
 fn QueryFullProcessImageNameW(process:Handle,flags:u32,path:*mut u16,size:*mut u32)->i32;
 fn IsProcessInJob(process:Handle,job:Handle,result:*mut i32)->i32;
 fn WaitForSingleObject(process:Handle,timeout:u32)->u32;
}
fn main()->io::Result<()>{
 let name=std::env::args().nth(1).ok_or_else(||io::Error::other("fixture_job_missing"))?;
 if !name.starts_with("Local\\self-edit-engine-controller-"){return Err(io::Error::other("fixture_job_refused"))}
 let wide:Vec<_>=std::ffi::OsStr::new(&name).encode_wide().chain(Some(0)).collect();
 let job=unsafe{OpenJobObjectW(4,0,wide.as_ptr())};if job.is_null(){return Err(io::Error::last_os_error())}let _job=unsafe{std::fs::File::from_raw_handle(job)};
 let mut list=vec![0usize;34];if unsafe{QueryInformationJobObject(job,3,list.as_mut_ptr().cast(),(list.len()*std::mem::size_of::<usize>())as u32,ptr::null_mut())}==0{return Err(io::Error::last_os_error())}
 let count=unsafe{(list.as_ptr().cast::<u32>()).add(1).read()}as usize;if count>32{return Err(io::Error::other("fixture_job_oversize"))}
 for &pid in &list[1..=count]{
  let pid=u32::try_from(pid).map_err(|_|io::Error::other("fixture_pid_invalid"))?;let process=unsafe{OpenProcess(0x1000|0x00100000,0,pid)};if process.is_null(){return Err(io::Error::last_os_error())}let _process=unsafe{std::fs::File::from_raw_handle(process)};
  let birth=native::windows_owner::process_identity(pid,process)?;let mut member=0;if unsafe{IsProcessInJob(process,job,&mut member)}==0||member==0||unsafe{WaitForSingleObject(process,0)}!=258{return Err(io::Error::other("fixture_membership_changed"))}
  let mut path=vec![0u16;32768];let mut len=path.len()as u32;if unsafe{QueryFullProcessImageNameW(process,0,path.as_mut_ptr(),&mut len)}==0||len==0||len as usize>=path.len(){return Err(io::Error::other("fixture_image_unknown"))}
  let path=std::path::PathBuf::from(std::ffi::OsString::from_wide(&path[..len as usize]));let image=OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(&path)?;let(_,image_id)=native::windows_owner::held_file_identity(&image)?;
  let name=path.file_name().and_then(|v|v.to_str()).ok_or_else(||io::Error::other("fixture_image_invalid"))?;let hex:String=name.as_bytes().iter().map(|b|format!("{b:02x}")).collect();println!("MEMBER {pid} {} {hex} {image_id}",birth.created_at);
 }Ok(())
}
