#![cfg_attr(windows,windows_subsystem="windows")]
//! Task-only fixed native menu selection. Never a model, page or production control port.
#[allow(dead_code)]
#[path="../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]mod native;
use std::{ffi::c_void,fs::{File,OpenOptions},io,os::windows::{ffi::OsStringExt,fs::OpenOptionsExt,io::{AsRawHandle,FromRawHandle}}};
use native::windows_owner::{DesktopClient,ProcessIdentity,held_file_identity,process_identity};
type Handle=*mut c_void;
#[link(name="kernel32")]unsafe extern "system"{fn OpenProcess(access:u32,inherit:i32,pid:u32)->Handle;fn QueryFullProcessImageNameW(process:Handle,flags:u32,path:*mut u16,size:*mut u32)->i32;}
#[link(name="user32")]unsafe extern "system"{
 fn IsWindow(window:Handle)->i32;fn GetWindowThreadProcessId(window:Handle,pid:*mut u32)->u32;
 fn GetMenu(window:Handle)->Handle;fn GetSubMenu(menu:Handle,index:i32)->Handle;fn GetMenuItemCount(menu:Handle)->i32;
 fn GetMenuStringW(menu:Handle,item:u32,text:*mut u16,count:i32,flags:u32)->i32;
 fn GetMenuState(menu:Handle,item:u32,flags:u32)->u32;fn GetMenuItemID(menu:Handle,index:i32)->u32;
 fn SendMessageTimeoutW(window:Handle,message:u32,wparam:usize,lparam:isize,flags:u32,timeout:u32,result:*mut usize)->isize;
}
fn refused()->io::Error{io::Error::other("fixture_stop_refused")}
fn item(menu:Handle,label:&str)->io::Result<i32>{
 if menu.is_null(){return Err(refused())}let count=unsafe{GetMenuItemCount(menu)};if !(1..=32).contains(&count){return Err(refused())}
 let mut found=None;for index in 0..count{let mut text=[0u16;256];let len=unsafe{GetMenuStringW(menu,index as u32,text.as_mut_ptr(),text.len()as i32,0x400)};if len<=0||len as usize>=text.len()-1{return Err(refused())}
  if String::from_utf16(&text[..len as usize]).map_err(|_|refused())?==label{if found.is_some()||unsafe{GetMenuState(menu,index as u32,0x400)}&3!=0{return Err(refused())}found=Some(index);}
 }found.ok_or_else(refused)
}
fn run()->io::Result<()>{
 let args:Vec<_>=std::env::args().skip(1).collect();let label=match args.get(3).map(String::as_str){None if args.len()==3=>"Stop owned fixture engine",Some("select_chat")if args.len()==4=>"Select owned fixture Chat",_=>return Err(refused())};
 let identity=ProcessIdentity{pid:args[0].parse().map_err(|_|refused())?,created_at:args[1].parse().map_err(|_|refused())?};let hwnd=args[2].parse::<usize>().map_err(|_|refused())?as Handle;
 let guard=DesktopClient::open(&identity).map_err(|_|refused())?;
 let process=unsafe{OpenProcess(0x1000|0x100000,0,identity.pid)};if process.is_null(){return Err(refused())}let process=unsafe{File::from_raw_handle(process)};
 if process_identity(identity.pid,process.as_raw_handle()).map_err(|_|refused())?!=identity{return Err(refused())}
 let mut image_path=vec![0u16;32768];let mut len=image_path.len()as u32;if unsafe{QueryFullProcessImageNameW(process.as_raw_handle(),0,image_path.as_mut_ptr(),&mut len)}==0||len==0||len as usize>=image_path.len(){return Err(refused())}
 let actual=std::path::PathBuf::from(std::ffi::OsString::from_wide(&image_path[..len as usize]));let expected=std::env::current_exe()?.parent().ok_or_else(refused)?.join("native-app-target/debug/agent-harness-app.exe");
 let open=|path:&std::path::Path|OpenOptions::new().read(true).share_mode(1).custom_flags(0x00200000).open(path).map_err(|_|refused());let actual=open(&actual)?;let expected=open(&expected)?;
 if held_file_identity(&actual).map_err(|_|refused())?.1!=held_file_identity(&expected).map_err(|_|refused())?.1{return Err(refused())}
 let check=||{let mut pid=0;guard.is_running()&&unsafe{IsWindow(hwnd)}!=0&&unsafe{GetWindowThreadProcessId(hwnd,&mut pid)}!=0&&pid==identity.pid};if !check(){return Err(refused())}
 let menu=unsafe{GetMenu(hwnd)};let fixture=item(menu,"Fixture")?;let submenu=unsafe{GetSubMenu(menu,fixture)};let stop=item(submenu,label)?;let id=unsafe{GetMenuItemID(submenu,stop)};if id==0||id>65535{return Err(refused())}
 if !check()||unsafe{GetMenu(hwnd)}!=menu||item(menu,"Fixture")?!=fixture||unsafe{GetSubMenu(menu,fixture)}!=submenu||item(submenu,label)?!=stop||unsafe{GetMenuItemID(submenu,stop)}!=id{return Err(refused())}
 let mut result=0;if unsafe{SendMessageTimeoutW(hwnd,0x111,id as usize,0,3,2000,&mut result)}==0{return Err(refused())}println!("{}",if args.len()==4{"FIXTURE_CHAT_REQUESTED"}else{"FIXTURE_STOP_REQUESTED"});Ok(())
}
fn main(){if run().is_err(){eprintln!("fixture_stop_refused");std::process::exit(1);}}
