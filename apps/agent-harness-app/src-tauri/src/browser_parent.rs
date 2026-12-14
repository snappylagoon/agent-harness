//! Browser-only private relay to the retained engine. No endpoint, headers or capability cross IPC.
use crate::{
    browser::{BrowserControllerReference as Reference, BrowserRelay},
    managed_desktop::NativeDesktopState,
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
const MAX_PNG: usize = 16 * 1024 * 1024;
const ROOT: &str = "/api/v1/harness/_native/browser-controller";
fn failure() -> String {
    "native_browser_controller_unavailable".into()
}
fn unhex(value: &str) -> Result<String, String> {
    if value.len() % 2 != 0 || value.len() > 32768 {
        return Err(failure());
    }
    String::from_utf8(
        value
            .as_bytes()
            .chunks_exact(2)
            .map(|p| {
                Some((((p[0] as char).to_digit(16)?) * 16 + (p[1] as char).to_digit(16)?) as u8)
            })
            .collect::<Option<Vec<_>>>()
            .ok_or_else(failure)?,
    )
    .map_err(|_| failure())
}
fn identifier(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
    {
        Err(failure())
    } else {
        Ok(())
    }
}
fn remaining(deadline: Instant) -> Result<Duration, String> {
    deadline
        .checked_duration_since(Instant::now())
        .filter(|d| !d.is_zero())
        .ok_or_else(failure)
}
struct Custody {
    reference: Reference,
    capability: String,
    port: u16,
    process: crate::supervisor::windows_owner::ProcessIdentity,
    scope: Option<String>,
}
pub(crate) struct RetainedBrowserRelay {
    app: AppHandle,
}
impl RetainedBrowserRelay {
    pub(crate) fn new(app: AppHandle) -> Self {
        Self { app }
    }
    fn custody(&self, deadline: Instant) -> Result<Option<Custody>, String> {
        self.custody_for(deadline, false)
    }
    fn custody_for(&self, deadline: Instant, cleanup: bool) -> Result<Option<Custody>, String> {
        remaining(deadline)?;
        let Some(registration) = self
            .app
            .state::<NativeDesktopState>()
            .observed_registration()?
        else {
            return Ok(None);
        };
        let scope = crate::desktop_scope::RetainedScope {
            pipe_name: &registration.pipe_name,
            owner: crate::supervisor::windows_owner::ProcessIdentity {
                pid: registration.owner.pid,
                created_at: registration
                    .owner
                    .created_at
                    .parse()
                    .map_err(|_| failure())?,
            },
            source_file_id: &registration.source_file_id,
            deployment_file_id: &registration.deployment_file_id,
            source_generation: registration.source_generation,
            generation: registration.generation,
        };
        let (reply,cleanup_scope)=if cleanup {
            let pipe=format!("{}-browser-cleanup",registration.pipe_name);
            let observed=crate::supervisor::windows_owner::private_owner_request(&pipe,&scope.owner,"OBSERVE",deadline).map_err(|_|failure())?;
            let fields:Vec<_>=observed.split(' ').collect();
            if fields.len()!=9||fields[0]!="SCOPE"||fields[1].parse::<u64>().ok().filter(|n|*n>=registration.source_generation).is_none()||fields[2].parse::<u64>().ok().filter(|n|*n>=registration.generation).is_none(){return Err(failure())}
            let exact=observed.strip_prefix("SCOPE ").ok_or_else(failure)?;
            let reply=crate::supervisor::windows_owner::private_owner_request(&pipe,&scope.owner,&format!("PRIVATE {exact}"),deadline).map_err(|_|failure())?;
            (reply,Some(exact.to_string()))
        }else{
        let (_, offer) = crate::managed_desktop::current_at(&registration, deadline)?;
        (crate::desktop_scope::browser_custody_for(
            &scope,
            &offer.engine_binding()?,
            deadline,
            cleanup,
        )
        .map_err(|_| failure())?,None)
        };
        let p: Vec<_> = reply.split(' ').collect();
        if p.len() != 7 || p[0] != "BROWSER" {
            return Err(failure());
        }
        let instance = unhex(p[1])?;
        identifier(&instance)?;
        let epoch = p[2]
            .parse::<u64>()
            .ok()
            .filter(|n| *n > 0 && *n <= 9_007_199_254_740_991)
            .ok_or_else(failure)?;
        if p[3].len() != 64
            || !p[3]
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(failure());
        }
        let listening: Value = serde_json::from_str(&unhex(p[4])?).map_err(|_| failure())?;
        let port = listening
            .get("port")
            .and_then(Value::as_u64)
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0)
            .ok_or_else(failure)?;
        Ok(Some(Custody {
            reference: Reference {
                controller_instance_id: instance,
                controller_epoch: epoch,
            },
            capability: p[3].into(),
            port,
            process: crate::supervisor::windows_owner::ProcessIdentity {
                pid: p[5].parse().map_err(|_| failure())?,
                created_at: p[6].parse().map_err(|_| failure())?,
            },
            scope: cleanup_scope,
        }))
    }
    fn matching(&self, reference: &Reference, deadline: Instant) -> Result<Custody, String> {
        self.matching_for(reference, deadline, false)
    }
    fn matching_for(
        &self,
        reference: &Reference,
        deadline: Instant,
        cleanup: bool,
    ) -> Result<Custody, String> {
        let custody = self.custody_for(deadline, cleanup)?.ok_or_else(failure)?;
        if custody.reference.controller_instance_id != reference.controller_instance_id
            || custody.reference.controller_epoch != reference.controller_epoch
        {
            return Err(failure());
        }
        Ok(custody)
    }
    fn post(
        &self,
        reference: &Reference,
        verb: &str,
        query: &str,
        body: &[u8],
        binary: bool,
        deadline: Instant,
    ) -> Result<Option<Value>, String> {
        if body.len() > if binary { MAX_PNG } else { 128 * 1024 } {
            return Err(failure());
        }
        let cleanup = matches!(verb, "release" | "page-release");
        let custody = self.matching_for(reference, deadline, cleanup)?;
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, custody.port));
        let mut stream =
            TcpStream::connect_timeout(&address, remaining(deadline)?).map_err(|_| failure())?;
        // Verify this exact established connection's server process before sending the capability.
        let client_port = stream.local_addr().map_err(|_| failure())?.port();
        crate::supervisor::windows_owner::assert_loopback_peer(
            &custody.process,
            custody.port,
            client_port,
        )
        .map_err(|_| failure())?;
        let content_type = if binary {
            "application/octet-stream"
        } else {
            "application/json"
        };
        let header=format!("POST {ROOT}/{verb}{query} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nx-agent-harness-browser-controller-capability: {}\r\n\r\n",custody.port,body.len(),custody.capability);
        for bytes in std::iter::once(header.as_bytes()).chain(body.chunks(64 * 1024)) {
            let mut pending = bytes;
            while !pending.is_empty() {
                stream
                    .set_write_timeout(Some(remaining(deadline)?))
                    .map_err(|_| failure())?;
                let sent = stream.write(pending).map_err(|_| failure())?;
                if sent == 0 {
                    return Err(failure());
                }
                pending = &pending[sent..];
            }
        }
        let mut response = Vec::new();
        let mut chunk = [0; 8192];
        loop {
            stream
                .set_read_timeout(Some(remaining(deadline)?))
                .map_err(|_| failure())?;
            let count = stream.read(&mut chunk).map_err(|_| failure())?;
            if count == 0 {
                break;
            }
            if response.len() + count > 256 * 1024 {
                return Err(failure());
            }
            response.extend_from_slice(&chunk[..count]);
        }
        // Refuse a response from a retired registration, even when the old connection completed.
        let current = self.matching_for(reference, deadline, cleanup)?;
        if current.process != custody.process || current.port != custody.port || current.scope!=custody.scope {
            return Err(failure());
        }
        decode_response(&response)
    }
    fn reference_of(value: &Value) -> Result<Reference, String> {
        let identity = value.get("identity").ok_or_else(failure)?;
        let instance = identity
            .get("controller_instance_id")
            .and_then(Value::as_str)
            .ok_or_else(failure)?;
        identifier(instance)?;
        let epoch = identity
            .get("controller_epoch")
            .and_then(Value::as_u64)
            .ok_or_else(failure)?;
        Ok(Reference {
            controller_instance_id: instance.into(),
            controller_epoch: epoch,
        })
    }
}
fn decode_response(bytes: &[u8]) -> Result<Option<Value>, String> {
    let split = bytes
        .windows(4)
        .position(|p| p == b"\r\n\r\n")
        .filter(|n| *n <= 8192)
        .ok_or_else(failure)?;
    let headers = std::str::from_utf8(&bytes[..split]).map_err(|_| failure())?;
    let mut lines = headers.split("\r\n");
    let status = lines.next().ok_or_else(failure)?;
    let status = status.split(' ').nth(1).ok_or_else(failure)?;
    if status != "200" && status != "204" {
        return Err(failure());
    }
    let mut length = None;
    let mut chunked = false;
    for line in lines {
        let (name, value) = line.split_once(':').ok_or_else(failure)?;
        match name.to_ascii_lowercase().as_str() {
            "content-length" => {
                if length.is_some() {
                    return Err(failure());
                }
                length = Some(value.trim().parse::<usize>().map_err(|_| failure())?);
            }
            "transfer-encoding" => {
                if chunked || !value.trim().eq_ignore_ascii_case("chunked") {
                    return Err(failure());
                }
                chunked = true;
            }
            _ => {}
        }
    }
    if length.is_some() && chunked {
        return Err(failure());
    }
    let raw = &bytes[split + 4..];
    let mut decoded = Vec::new();
    let body = if chunked {
        let mut rest = raw;
        loop {
            let end = rest
                .windows(2)
                .position(|p| p == b"\r\n")
                .ok_or_else(failure)?;
            let size = usize::from_str_radix(
                std::str::from_utf8(&rest[..end]).map_err(|_| failure())?,
                16,
            )
            .map_err(|_| failure())?;
            rest = &rest[end + 2..];
            if size == 0 {
                if rest != b"\r\n" {
                    return Err(failure());
                }
                break;
            }
            if size > 128 * 1024
                || rest.len() < size + 2
                || &rest[size..size + 2] != b"\r\n"
                || decoded.len() + size > 128 * 1024
            {
                return Err(failure());
            }
            decoded.extend_from_slice(&rest[..size]);
            rest = &rest[size + 2..];
        }
        decoded.as_slice()
    } else {
        if let Some(length) = length {
            if length != raw.len() {
                return Err(failure());
            }
        }
        raw
    };
    if status == "204" {
        if !body.is_empty() {
            return Err(failure());
        }
        Ok(None)
    } else {
        serde_json::from_slice(body)
            .map(Some)
            .map_err(|_| failure())
    }
}
impl BrowserRelay for RetainedBrowserRelay {
    fn reference(&self, deadline: Instant) -> Result<Option<Reference>, String> {
        Ok(self.custody(deadline)?.map(|c| c.reference))
    }
    fn assert(&self, reference: &Reference, deadline: Instant) -> Result<bool, String> {
        Ok(self.matching(reference, deadline).is_ok())
    }
    fn claim(
        &self,
        reference: &Reference,
        action_id: &str,
        deadline: Instant,
    ) -> Result<Option<Value>, String> {
        identifier(action_id)?;
        let body=serde_json::to_vec(&json!({"controller_instance_id":reference.controller_instance_id,"controller_epoch":reference.controller_epoch,"action_id":action_id})).map_err(|_|failure())?;
        self.post(reference, "claim", "", &body, false, deadline)
    }
    fn receipt(&self, value: &Value, deadline: Instant) -> Result<(), String> {
        let reference = Self::reference_of(value)?;
        let body = serde_json::to_vec(value).map_err(|_| failure())?;
        if self
            .post(&reference, "receipt", "", &body, false, deadline)?
            .is_some()
        {
            return Err(failure());
        }
        Ok(())
    }
    fn capture(
        &self,
        reference: &Reference,
        action_id: &str,
        artifact_id: &str,
        png: &[u8],
        deadline: Instant,
    ) -> Result<(), String> {
        identifier(action_id)?;
        identifier(artifact_id)?;
        identifier(&reference.controller_instance_id)?;
        if png.is_empty() || png.len() > MAX_PNG {
            return Err(failure());
        }
        let query=format!("?controller_instance_id={}&controller_epoch={}&action_id={action_id}&artifact_id={artifact_id}",reference.controller_instance_id,reference.controller_epoch);
        if self
            .post(reference, "capture", &query, png, true, deadline)?
            .is_some()
        {
            return Err(failure());
        }
        Ok(())
    }
    fn release(&self, value: &Value, deadline: Instant) -> Result<(), String> {
        let reference = Self::reference_of(value)?;
        let body = serde_json::to_vec(value).map_err(|_| failure())?;
        if self
            .post(&reference, "release", "", &body, false, deadline)?
            .is_some()
        {
            return Err(failure());
        }
        Ok(())
    }
    fn page_release(&self, value: &Value, deadline: Instant) -> Result<(), String> {
        let reference = Self::reference_of(value)?;
        let body = serde_json::to_vec(value).map_err(|_| failure())?;
        if self
            .post(&reference, "page-release", "", &body, false, deadline)?
            .is_some()
        {
            return Err(failure());
        }
        Ok(())
    }
    fn digest_png(&self, png: &[u8], deadline: Instant) -> Result<String, String> {
        if png.is_empty() || png.len() > MAX_PNG {
            return Err(failure());
        }
        crate::reviewed_artifact::digest(&mut std::io::Cursor::new(png), deadline)
            .map_err(|_| failure())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_http_decoder() {
        for packet in [
            b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n".as_slice(),
            b"HTTP/1.1 204 No Content\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
        ] {
            assert!(decode_response(packet).unwrap().is_none());
        }
        assert_eq!(
            decode_response(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}").unwrap(),
            Some(json!({}))
        );
    }
    #[test]
    fn malformed_http_refuses() {
        for packet in [
            "HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n{}",
            "HTTP/1.1 204 OK\r\n\r\nx",
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 2\r\n\r\n{}",
            "HTTP/1.1 403 Refused\r\nContent-Length: 0\r\n\r\n",
        ] {
            assert!(decode_response(packet.as_bytes()).is_err());
        }
    }
}
