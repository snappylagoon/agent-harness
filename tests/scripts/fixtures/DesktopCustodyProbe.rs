#[path = "../../../apps/agent-harness-app/src-tauri/src/supervisor.rs"]
mod native;
use native::windows_owner::{assert_loopback_peer, self_identity, DesktopClient, ProcessIdentity};
use std::{
    io::{self, BufRead, Read, Write},
    net::{TcpListener, TcpStream},
    process::{Command, Stdio},
};
fn main() -> io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--child") {
        let identity = self_identity()?;
        println!("{} {}", identity.pid, identity.created_at);
        io::stdout().flush()?;
        let mut byte = [0];
        let _ = io::stdin().read(&mut byte);
        return Ok(());
    }
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--child")
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let result = (|| -> io::Result<()> {
        let mut line = String::new();
        io::BufReader::new(child.stdout.take().unwrap()).read_line(&mut line)?;
        let p: Vec<_> = line.split_whitespace().collect();
        let old = ProcessIdentity {
            pid: p[0].parse().unwrap(),
            created_at: p[1].parse().unwrap(),
        };
        let current = self_identity()?;
        let mut client = DesktopClient::open(&old)?;
        if !client.accepts(&old) || client.rebind(&current).is_ok() {
            return Err(io::Error::other("live_rebind_accepted"));
        }
        drop(child.stdin.take());
        child.wait()?;
        if client.is_running()
            || client
                .rebind(&ProcessIdentity {
                    pid: current.pid,
                    created_at: current.created_at + 1,
                })
                .is_ok()
        {
            return Err(io::Error::other("birth_refused_failure"));
        }
        let foreign = ProcessIdentity {
            pid: args[0].parse().unwrap(),
            created_at: args[1].parse().unwrap(),
        };
        if client.rebind(&foreign).is_ok() {
            return Err(io::Error::other("foreign_image_rebind_accepted"));
        }
        client.rebind(&current)?;
        if !client.accepts(&current) {
            return Err(io::Error::other("same_image_rebind_failed"));
        }
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let stream = TcpStream::connect(listener.local_addr()?)?;
        let (peer, _) = listener.accept()?;
        assert_loopback_peer(
            &current,
            listener.local_addr()?.port(),
            stream.local_addr()?.port(),
        )?;
        if assert_loopback_peer(
            &ProcessIdentity {
                pid: current.pid,
                created_at: current.created_at + 1,
            },
            listener.local_addr()?.port(),
            stream.local_addr()?.port(),
        )
        .is_ok()
        {
            return Err(io::Error::other("foreign_peer_accepted"));
        }
        drop((stream, peer, listener));
        println!("DESKTOP_GUARD_OK");
        Ok(())
    })();
    let _ = child.kill();
    let _ = child.wait();
    result
}
