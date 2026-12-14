//! Disposable fixture-only mount-point controls. No production module includes this code.
use std::{io,fs::OpenOptions,path::Path,os::windows::{fs::OpenOptionsExt,io::AsRawHandle}};
#[link(name="kernel32")]unsafe extern "system"{fn DeviceIoControl(handle:*mut std::ffi::c_void,code:u32,input:*mut std::ffi::c_void,input_size:u32,output:*mut std::ffi::c_void,output_size:u32,returned:*mut u32,overlapped:*mut std::ffi::c_void)->i32;}
pub fn set(path:&Path,target:&Path)->io::Result<bool>{
 let file=OpenOptions::new().access_mode(0x40000000).share_mode(7).custom_flags(0x02200000).open(path)?;
 let target=target.canonicalize()?;let print=target.to_string_lossy().trim_start_matches("\\\\?\\").to_string();let substitute=format!("\\??\\{print}");let sub:Vec<u16>=substitute.encode_utf16().collect();let name:Vec<u16>=print.encode_utf16().collect();
 let mut data=vec![0u8;16];data[0..4].copy_from_slice(&0xa0000003u32.to_le_bytes());data[10..12].copy_from_slice(&u16::try_from(sub.len()*2).map_err(|_|io::Error::other("fixture_path_oversize"))?.to_le_bytes());data[12..14].copy_from_slice(&u16::try_from(sub.len()*2+2).map_err(|_|io::Error::other("fixture_path_oversize"))?.to_le_bytes());data[14..16].copy_from_slice(&u16::try_from(name.len()*2).map_err(|_|io::Error::other("fixture_path_oversize"))?.to_le_bytes());
 for word in sub.into_iter().chain(Some(0)).chain(name).chain(Some(0)){data.extend(word.to_le_bytes());}let size=u16::try_from(data.len()-8).map_err(|_|io::Error::other("fixture_path_oversize"))?;data[4..6].copy_from_slice(&size.to_le_bytes());let mut returned=0;
 Ok(unsafe{DeviceIoControl(file.as_raw_handle(),0x900a4,data.as_mut_ptr().cast(),data.len()as u32,std::ptr::null_mut(),0,&mut returned,std::ptr::null_mut())}!=0)
}
pub fn clear(path:&Path)->io::Result<()>{
 let file=OpenOptions::new().access_mode(0x40000000).share_mode(7).custom_flags(0x02200000).open(path)?;let mut header=[0u8;8];header[0..4].copy_from_slice(&0xa0000003u32.to_le_bytes());let mut returned=0;
 if unsafe{DeviceIoControl(file.as_raw_handle(),0x900ac,header.as_mut_ptr().cast(),8,std::ptr::null_mut(),0,&mut returned,std::ptr::null_mut())}==0{Err(io::Error::last_os_error())}else{Ok(())}
}
