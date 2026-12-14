#![cfg_attr(windows,windows_subsystem="windows")]
//! Task-only debug transport: both local client and established upstream are bound to actual birth handles.
#[path="../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]mod native;
use native::windows_owner::{assert_loopback_peer,DesktopClient,ProcessIdentity};
use std::{io::{self,Read,Write},net::{TcpListener,TcpStream,SocketAddr,Ipv4Addr,Shutdown},sync::{Arc,atomic::{AtomicBool,Ordering}},thread,time::{Instant,Duration}};
fn copy(mut from:TcpStream,mut to:TcpStream,alive:Arc<AtomicBool>,deadline:Instant){
 let _=from.set_read_timeout(Some(Duration::from_millis(500)));let _=to.set_write_timeout(Some(Duration::from_secs(2)));let mut buffer=[0;65536];
 while alive.load(Ordering::SeqCst)&&Instant::now()<deadline{match from.read(&mut buffer){Ok(0)=>break,Ok(count)=>{if to.write_all(&buffer[..count]).is_err(){break}},Err(error)if matches!(error.kind(),io::ErrorKind::WouldBlock|io::ErrorKind::TimedOut)=>continue,Err(_)=>break}}
 alive.store(false,Ordering::SeqCst);let _=from.shutdown(Shutdown::Both);let _=to.shutdown(Shutdown::Both);
}
fn main()->io::Result<()>{
 let args:Vec<_>=std::env::args().skip(1).collect();if args.len()!=5{return Err(io::Error::other("fixture_debug_scope_invalid"))}
 let browser=ProcessIdentity{pid:args[0].parse().map_err(|_|io::Error::other("fixture_debug_scope_invalid"))?,created_at:args[1].parse().map_err(|_|io::Error::other("fixture_debug_scope_invalid"))?};
 let port:u16=args[2].parse().map_err(|_|io::Error::other("fixture_debug_scope_invalid"))?;
 let client=ProcessIdentity{pid:args[3].parse().map_err(|_|io::Error::other("fixture_debug_scope_invalid"))?,created_at:args[4].parse().map_err(|_|io::Error::other("fixture_debug_scope_invalid"))?};
 let browser_guard=DesktopClient::open(&browser)?;let client_guard=DesktopClient::open(&client)?;
 let listener=TcpListener::bind((Ipv4Addr::LOCALHOST,0))?;listener.set_nonblocking(true)?;let own=listener.local_addr()?.port();println!("PROXY {own}");io::stdout().flush()?;
 let deadline=Instant::now()+Duration::from_secs(120);let mut accepted=0;
 while Instant::now()<deadline&&browser_guard.is_running()&&client_guard.is_running()&&accepted<8{
  let (downstream,peer)=match listener.accept(){Ok(pair)=>pair,Err(error)if error.kind()==io::ErrorKind::WouldBlock=>{thread::sleep(Duration::from_millis(10));continue},Err(error)=>return Err(error)};
  if assert_loopback_peer(&client,peer.port(),own).is_err(){eprintln!("fixture_debug_client_refused");continue}
  let upstream=match TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST,port)),Duration::from_secs(1)){Ok(stream)=>stream,Err(error)=>{eprintln!("fixture_debug_listener_unavailable {}",error.raw_os_error().unwrap_or(0));continue}};
  if assert_loopback_peer(&browser,port,upstream.local_addr()?.port()).is_err(){eprintln!("fixture_debug_browser_refused");continue}
  accepted+=1;let alive=Arc::new(AtomicBool::new(true));let next=alive.clone();let reverse=upstream.try_clone()?;let forward=downstream.try_clone()?;
  thread::spawn(move||copy(downstream,upstream,alive,deadline));thread::spawn(move||copy(reverse,forward,next,deadline));
 }
 Ok(())
}
