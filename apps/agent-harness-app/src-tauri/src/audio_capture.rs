//! Native microphone capture for dictation (cpal), the Rust half of the `AudioSource` named "native".
//!
//! Compiled on Windows only so far; the macOS and Linux paths and a real window are not yet exercised.
//!
//! Contract with `src/features/dictation` (names are spelled the same there):
//!   - `dictation_native_available() -> bool`: a default input device exists.
//!   - `dictation_capture_start(device_id, on_frame)`: opens the input at its own config, downmixes to mono, resamples to 16 kHz
//!     (linear, the same algorithm as `createResampler` in `Audio.ts`), cuts 1600-sample frames and sends them over the channel.
//!   - `dictation_capture_stop()`: drops the stream; idempotent.
//!
//! The pure part (`Pipeline`, `float_to_pcm16`, `pcm16_level`) is kept apart from the cpal glue so it can be unit tested without a device.
//! cpal streams are not `Send` on every platform, so the stream lives on its own thread and is stopped through a channel.

use std::sync::{mpsc, Mutex};
use std::thread::JoinHandle;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, SizedSample};
use serde::Serialize;
use tauri::ipc::Channel;

pub const SAMPLE_RATE_HZ: u32 = 16_000;
pub const FRAME_SAMPLES: usize = 1600;

/// What the page receives. `kind` and `error_kind` are wire strings (snake_case), the same as the TS `AudioSourceErrorKind`.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DictationNativeEvent {
    /// 100 ms of 16 kHz mono PCM16 little-endian, base64.
    Frame { pcm_b64: String },
    /// 0..1 RMS of the frame just sent.
    Level { level: f32 },
    Error { error_kind: String, message: String },
}

pub const ERR_PERMISSION_DENIED: &str = "permission_denied";
pub const ERR_DEVICE_LOST: &str = "device_lost";
pub const ERR_FAILED: &str = "failed";

// ---------------------------------------------------------------- pure part

/// Averages interleaved channels into one.
pub fn downmix_to_mono(input: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return input.to_vec();
    }
    input
        .chunks_exact(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

/// Streaming linear resampler to 16 kHz; the fractional position carries across calls (mirrors `createResampler`).
pub struct Resampler {
    input_rate: u32,
    step: f64,
    tail: Vec<f32>,
    pos: f64,
}

impl Resampler {
    pub fn new(input_rate: u32) -> Self {
        Self { input_rate, step: input_rate as f64 / SAMPLE_RATE_HZ as f64, tail: Vec::new(), pos: 0.0 }
    }

    pub fn push(&mut self, mono: &[f32]) -> Vec<f32> {
        if self.input_rate == SAMPLE_RATE_HZ {
            return mono.to_vec();
        }
        let mut buf = Vec::with_capacity(self.tail.len() + mono.len());
        buf.extend_from_slice(&self.tail);
        buf.extend_from_slice(mono);
        let mut out = Vec::new();
        while (self.pos.floor() as usize) + 1 < buf.len() {
            let i = self.pos.floor() as usize;
            let f = (self.pos - i as f64) as f32;
            out.push(buf[i] * (1.0 - f) + buf[i + 1] * f);
            self.pos += self.step;
        }
        let drop = (self.pos.floor() as usize).min(buf.len());
        self.tail = buf[drop..].to_vec();
        self.pos -= drop as f64;
        out
    }
}

/// Clamps to [-1, 1] and scales to signed 16 bit (same rounding as `floatToPcm16`).
pub fn float_to_pcm16(input: &[f32]) -> Vec<i16> {
    input
        .iter()
        .map(|s| {
            let s = s.clamp(-1.0, 1.0);
            (if s < 0.0 { s * 32768.0 } else { s * 32767.0 }).round() as i16
        })
        .collect()
}

/// RMS level 0..1 of a PCM16 frame.
pub fn pcm16_level(frame: &[i16]) -> f32 {
    if frame.is_empty() {
        return 0.0;
    }
    let sum: f64 = frame.iter().map(|v| (*v as f64) * (*v as f64)).sum();
    ((sum / frame.len() as f64).sqrt() / 32768.0).min(1.0) as f32
}

/// Little-endian bytes of PCM16 samples.
pub fn pcm16_bytes(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

/// Interleaved device samples in, exact 1600-sample PCM16 frames out.
pub struct Pipeline {
    channels: usize,
    resampler: Resampler,
    pending: Vec<i16>,
}

impl Pipeline {
    pub fn new(input_rate: u32, channels: u16) -> Self {
        Self { channels: channels.max(1) as usize, resampler: Resampler::new(input_rate), pending: Vec::new() }
    }

    pub fn push(&mut self, interleaved: &[f32]) -> Vec<Vec<i16>> {
        let mono = downmix_to_mono(interleaved, self.channels);
        let pcm = float_to_pcm16(&self.resampler.push(&mono));
        self.pending.extend_from_slice(&pcm);
        let mut frames = Vec::new();
        while self.pending.len() >= FRAME_SAMPLES {
            frames.push(self.pending.drain(..FRAME_SAMPLES).collect());
        }
        frames
    }
}

/// Maps a backend error message to the wire kind. cpal reports a denied microphone only as a backend-specific string.
pub fn classify_backend_message(message: &str) -> &'static str {
    let m = message.to_ascii_lowercase();
    if m.contains("denied") || m.contains("permission") || m.contains("not authorized") || m.contains("access") {
        ERR_PERMISSION_DENIED
    } else if m.contains("disconnect") || m.contains("not available") || m.contains("no longer") {
        ERR_DEVICE_LOST
    } else {
        ERR_FAILED
    }
}

// ---------------------------------------------------------------- cpal glue

struct Running {
    stop: mpsc::Sender<()>,
    thread: JoinHandle<()>,
}

/// One capture at a time.
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);

fn send(channel: &Channel<DictationNativeEvent>, event: DictationNativeEvent) {
    let _ = channel.send(event);
}

fn send_error(channel: &Channel<DictationNativeEvent>, kind: &str, message: String) {
    send(channel, DictationNativeEvent::Error { error_kind: kind.to_string(), message });
}

fn emit_frames(channel: &Channel<DictationNativeEvent>, pipeline: &mut Pipeline, interleaved: &[f32]) {
    for frame in pipeline.push(interleaved) {
        send(channel, DictationNativeEvent::Frame { pcm_b64: STANDARD.encode(pcm16_bytes(&frame)) });
        send(channel, DictationNativeEvent::Level { level: pcm16_level(&frame) });
    }
}

fn find_device(host: &cpal::Host, device_id: Option<&str>) -> Result<cpal::Device, (&'static str, String)> {
    match device_id.filter(|id| !id.is_empty()) {
        None => host.default_input_device().ok_or((ERR_DEVICE_LOST, "no default input device".to_string())),
        Some(id) => host
            .input_devices()
            .map_err(|e| (ERR_FAILED, e.to_string()))?
            .find(|d| d.name().is_ok_and(|n| n == id))
            .ok_or((ERR_DEVICE_LOST, format!("input device not found: {id}"))),
    }
}

fn build_typed<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut pipeline: Pipeline,
    channel: Channel<DictationNativeEvent>,
) -> Result<cpal::Stream, cpal::BuildStreamError>
where
    T: SizedSample + 'static,
    f32: cpal::FromSample<T>,
{
    let error_channel = channel.clone();
    device.build_input_stream(
        config,
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            let floats: Vec<f32> = data.iter().map(|s| <f32 as cpal::FromSample<T>>::from_sample_(*s)).collect();
            emit_frames(&channel, &mut pipeline, &floats);
        },
        move |err| {
            let kind = match err {
                cpal::StreamError::DeviceNotAvailable => ERR_DEVICE_LOST,
                cpal::StreamError::BackendSpecific { ref err } => classify_backend_message(&err.to_string()),
            };
            send_error(&error_channel, kind, err.to_string());
        },
        None,
    )
}

fn open_stream(device_id: Option<&str>, channel: &Channel<DictationNativeEvent>) -> Result<cpal::Stream, (&'static str, String)> {
    let host = cpal::default_host();
    let device = find_device(&host, device_id)?;
    let supported = device.default_input_config().map_err(|e| match e {
        cpal::DefaultStreamConfigError::DeviceNotAvailable => (ERR_DEVICE_LOST, e.to_string()),
        other => (classify_backend_message(&other.to_string()), other.to_string()),
    })?;
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let pipeline = Pipeline::new(config.sample_rate.0, config.channels);
    let channel = channel.clone();
    let stream = match format {
        SampleFormat::F32 => build_typed::<f32>(&device, &config, pipeline, channel),
        SampleFormat::I16 => build_typed::<i16>(&device, &config, pipeline, channel),
        SampleFormat::U16 => build_typed::<u16>(&device, &config, pipeline, channel),
        other => return Err((ERR_FAILED, format!("unsupported sample format {other:?}"))),
    }
    .map_err(|e| match e {
        cpal::BuildStreamError::DeviceNotAvailable => (ERR_DEVICE_LOST, e.to_string()),
        other => (classify_backend_message(&other.to_string()), other.to_string()),
    })?;
    stream.play().map_err(|e| (classify_backend_message(&e.to_string()), e.to_string()))?;
    Ok(stream)
}

fn stop_running() {
    let running = RUNNING.lock().ok().and_then(|mut slot| slot.take());
    if let Some(running) = running {
        let _ = running.stop.send(());
        let _ = running.thread.join();
    }
}

#[tauri::command]
pub fn dictation_native_available() -> bool {
    cpal::default_host().default_input_device().is_some()
}

#[tauri::command]
pub fn dictation_capture_start(device_id: Option<String>, on_frame: Channel<DictationNativeEvent>) -> Result<(), String> {
    let mut slot = RUNNING.lock().map_err(|_| "capture_state_poisoned".to_string())?;
    if slot.is_some() {
        return Err("capture_already_running".to_string());
    }
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), (&'static str, String)>>();
    let channel = on_frame.clone();
    let thread = std::thread::spawn(move || match open_stream(device_id.as_deref(), &channel) {
        Ok(stream) => {
            let _ = ready_tx.send(Ok(()));
            // Hold the stream until stop (or until the sender is dropped), then drop it.
            let _ = stop_rx.recv();
            drop(stream);
        }
        Err(e) => {
            let _ = ready_tx.send(Err(e));
        }
    });
    match ready_rx.recv() {
        Ok(Ok(())) => {
            *slot = Some(Running { stop: stop_tx, thread });
            Ok(())
        }
        Ok(Err((kind, message))) => {
            let _ = thread.join();
            send_error(&on_frame, kind, message.clone());
            Err(format!("{kind}: {message}"))
        }
        Err(_) => {
            let _ = thread.join();
            Err(format!("{ERR_FAILED}: capture thread ended"))
        }
    }
}

#[tauri::command]
pub fn dictation_capture_stop() -> Result<(), String> {
    stop_running();
    Ok(())
}

// ---------------------------------------------------------------- webview permissions (the web source)

/// Windows: allow the WebView2 microphone permission for the app origin only; every other kind and origin is denied.
/// Installed once on the main webview.
#[cfg(windows)]
pub fn install_main_webview_permissions(view: &tauri::Webview) {
    use std::sync::atomic::{AtomicBool, Ordering};
    use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler};
    use windows::core::PWSTR;
    static INSTALLED: AtomicBool = AtomicBool::new(false);
    if INSTALLED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = view.with_webview(|platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else { return };
        let mut token = Default::default();
        let _ = core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                args.PermissionKind(&mut kind)?;
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let origin = take_pwstr(uri);
                let allowed = kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE && is_app_origin(&origin);
                args.SetState(if allowed { COREWEBVIEW2_PERMISSION_STATE_ALLOW } else { COREWEBVIEW2_PERMISSION_STATE_DENY })?;
                Ok(())
            })),
            &mut token,
        );
    });
}

/// The page origins of the app itself (the same list as the `agh-ui` scheme's allowed origins in `lib.rs`).
pub fn is_app_origin(uri: &str) -> bool {
    let rest_ok = |rest: &str| rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('#');
    if ["http://tauri.localhost", "tauri://localhost", "http://localhost:1420"]
        .iter()
        .any(|origin| uri == *origin || uri.strip_prefix(origin).is_some_and(rest_ok))
    {
        return true;
    }
    // a debug build on another dev port (`AGENT_HARNESS_DEV_PORT`): the origin is the uri up to its path
    let end = uri.find(['/', '?', '#']).unwrap_or(uri.len());
    crate::main_origin_allowed(&uri[..end])
}

/// Linux: WebKitGTK ships media streams off; turn them on for the main webview so `getUserMedia` can work.
#[cfg(target_os = "linux")]
pub fn enable_media_stream(view: &tauri::Webview) {
    let _ = view.with_webview(|platform| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = platform.inner().settings() {
            settings.set_enable_media_stream(true);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downmix_averages_channels() {
        assert_eq!(downmix_to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(downmix_to_mono(&[0.25, 0.75], 1), vec![0.25, 0.75]);
    }

    #[test]
    fn resampler_is_identity_at_16k_and_halves_at_32k() {
        assert_eq!(Resampler::new(16_000).push(&[0.1, 0.2, 0.3]), vec![0.1, 0.2, 0.3]);
        let out = Resampler::new(32_000).push(&[0.0, 1.0, 0.0, 1.0, 0.0, 1.0]);
        assert_eq!(out, vec![0.0, 0.0]);
    }

    #[test]
    fn resampler_streaming_equals_one_shot() {
        let input: Vec<f32> = (0..4800).map(|i| ((i as f32) * 0.01).sin()).collect();
        let whole = Resampler::new(48_000).push(&input);
        let mut streamed = Vec::new();
        let mut r = Resampler::new(48_000);
        for chunk in input.chunks(333) {
            streamed.extend(r.push(chunk));
        }
        assert_eq!(whole.len(), streamed.len());
        for (a, b) in whole.iter().zip(&streamed) {
            assert!((a - b).abs() < 1e-5);
        }
    }

    #[test]
    fn pcm16_clamps_and_scales() {
        assert_eq!(float_to_pcm16(&[2.0, -2.0, 0.0, 1.0, -1.0]), vec![32767, -32768, 0, 32767, -32768]);
    }

    #[test]
    fn level_is_rms_between_0_and_1() {
        assert_eq!(pcm16_level(&[]), 0.0);
        assert_eq!(pcm16_level(&[0, 0]), 0.0);
        assert!((pcm16_level(&[32767, -32768]) - 1.0).abs() < 1e-3);
    }

    #[test]
    fn pipeline_emits_exact_frames_and_keeps_the_remainder() {
        let mut p = Pipeline::new(16_000, 2);
        // 1000 stereo frames = 1000 mono samples: no frame yet.
        assert!(p.push(&vec![0.5; 2000]).is_empty());
        // 1000 more: one full frame (1600), 400 pending.
        let frames = p.push(&vec![0.5; 2000]);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].len(), FRAME_SAMPLES);
        assert_eq!(pcm16_bytes(&frames[0]).len(), FRAME_SAMPLES * 2);
    }

    #[test]
    fn backend_messages_map_to_wire_kinds() {
        for (message, kind) in [
            ("Access is denied", ERR_PERMISSION_DENIED),
            ("device disconnected", ERR_DEVICE_LOST),
            ("something odd", ERR_FAILED),
        ] {
            assert_eq!(classify_backend_message(message), kind, "{message}");
        }
    }

    #[test]
    fn only_the_app_origin_may_use_the_microphone() {
        for (uri, ok) in [
            ("http://tauri.localhost/", true),
            ("tauri://localhost", true),
            ("http://localhost:1420/index.html", true),
            ("http://tauri.localhost.evil.com/", false),
            ("https://example.com/", false),
        ] {
            assert_eq!(is_app_origin(uri), ok, "{uri}");
        }
    }
}
