use std::{
    borrow::Cow,
    fs::{self, File},
    io::{BufReader, Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use rodio::{buffer::SamplesBuffer, Decoder, OutputStream, Sink, Source};
use serde::{Deserialize, Serialize};
use tauri::{Manager, Webview};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_PLAY_TIME: Duration = Duration::from_secs(30);
const RATE: u32 = 44_100;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Notice {
    SessionStarted,
    SessionClosed,
    QuestionWaiting,
    ApprovalNeeded,
    TurnFinished,
    TurnFailed,
    SubagentStarted,
    SubagentQuestionReceived,
    SubagentFinished,
}

impl Notice {
    fn default_audio(self) -> Option<&'static [u8]> {
        Some(match self {
            Self::QuestionWaiting | Self::ApprovalNeeded => {
                include_bytes!("../../src/assets/hook-sounds/question-and-approval.mp3")
            }
            Self::TurnFinished => include_bytes!("../../src/assets/hook-sounds/turn-finished.mp3"),
            Self::TurnFailed => include_bytes!("../../src/assets/hook-sounds/turn-failed.mp3"),
            Self::SubagentFinished => {
                include_bytes!("../../src/assets/hook-sounds/subagent-finished.mp3")
            }
            _ => return None,
        })
    }

    fn directory(self) -> &'static str {
        match self {
            Self::SessionStarted => "session_started",
            Self::SessionClosed => "session_closed",
            Self::QuestionWaiting => "question_waiting",
            Self::ApprovalNeeded => "approval_needed",
            Self::TurnFinished => "turn_finished",
            Self::TurnFailed => "turn_failed",
            Self::SubagentStarted => "subagent_started",
            Self::SubagentQuestionReceived => "subagent_question_received",
            Self::SubagentFinished => "subagent_finished",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Sound {
    SoundDefault,
    SoundChime,
    SoundBell,
    SoundCustom,
}

#[derive(Deserialize, Serialize)]
struct Asset {
    name: String,
    file: String,
}

#[derive(Default)]
pub(crate) struct HookAudio {
    files: Mutex<()>,
    playback: Mutex<Option<Arc<AtomicBool>>>,
}

fn directory(view: &Webview, kind: Notice) -> Result<PathBuf, String> {
    if view.label() != "main" {
        return Err("Hook audio is available from the main window.".into());
    }
    Ok(super::data_dir(view.app_handle())
        .map_err(|error| error.to_string())?
        .join("hook-sounds")
        .join(kind.directory()))
}

fn current(dir: &Path) -> Result<Option<Asset>, String> {
    let path = dir.join("current.json");
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Could not read the sound settings: {error}")),
    };
    let asset: Asset =
        serde_json::from_slice(&bytes).map_err(|_| "The saved sound settings are invalid.")?;
    let valid_file = asset.file.strip_prefix(".tmp").is_some_and(|suffix| {
        !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
    });
    if !valid_file {
        return Err("The saved sound settings are invalid.".into());
    }
    Ok(Some(asset))
}

fn read_audio(path: &Path) -> Result<Vec<u8>, String> {
    let file =
        File::open(path).map_err(|error| format!("Could not open the sound file: {error}"))?;
    let meta = file.metadata().map_err(|error| error.to_string())?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return Err("Choose an audio file of 16 MB or less.".into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("Choose an audio file of 16 MB or less.".into());
    }
    Ok(bytes)
}

fn io_error(error: impl std::fmt::Display) -> String {
    format!("Could not save the sound in app data: {error}")
}

fn import(dir: &Path, path: &Path) -> Result<String, String> {
    let bytes: Arc<[u8]> = read_audio(path)?.into();
    let mut decoder = Decoder::new(BufReader::new(Cursor::new(bytes.clone()))).map_err(|_| {
        "This file could not be decoded. Choose a WAV, MP3, M4A or FLAC audio file."
    })?;
    if decoder.next().is_none() {
        return Err("This file contains no playable audio.".into());
    }
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    fs::create_dir_all(dir).map_err(io_error)?;
    let previous = current(dir).ok().flatten();
    let mut audio = NamedTempFile::new_in(dir).map_err(io_error)?;
    audio.write_all(&bytes).map_err(io_error)?;
    audio.as_file().sync_all().map_err(io_error)?;
    let asset = Asset {
        name: name.clone(),
        file: audio
            .path()
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
    };
    let mut manifest = NamedTempFile::new_in(dir).map_err(io_error)?;
    serde_json::to_writer(&mut manifest, &asset).map_err(io_error)?;
    manifest.as_file().sync_all().map_err(io_error)?;
    let (_, audio_path) = audio.keep().map_err(io_error)?;
    if let Err(error) = manifest.persist(dir.join("current.json")) {
        let _ = fs::remove_file(audio_path);
        return Err(io_error(error));
    }
    if let Some(old) = previous {
        let _ = fs::remove_file(dir.join(old.file));
    }
    Ok(name)
}

fn tone(sound: Sound) -> SamplesBuffer<f32> {
    let notes = match sound {
        Sound::SoundBell => [784.0, 1047.0],
        _ => [523.0, 659.0],
    };
    let note_length = RATE / 5;
    let samples = notes
        .into_iter()
        .flat_map(|frequency| {
            (0..note_length).map(move |sample| {
                let t = sample as f32 / RATE as f32;
                let envelope = (t / 0.015).min(1.0) * (1.0 - t / 0.2).max(0.0);
                (t * frequency * std::f32::consts::TAU).sin() * envelope * 0.22
            })
        })
        .collect::<Vec<_>>();
    SamplesBuffer::new(1, RATE, samples)
}

#[tauri::command]
pub(crate) fn hook_sound_file(view: Webview, kind: Notice) -> Result<Option<String>, String> {
    let dir = directory(&view, kind)?;
    let state = view.state::<HookAudio>();
    let _files = state
        .files
        .lock()
        .map_err(|_| "Hook audio is unavailable.")?;
    Ok(current(&dir)?
        .filter(|asset| dir.join(&asset.file).is_file())
        .map(|asset| asset.name))
}

#[tauri::command]
pub(crate) async fn import_hook_sound(
    view: Webview,
    kind: Notice,
) -> Result<Option<String>, String> {
    let dir = directory(&view, kind)?;
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = view
            .dialog()
            .file()
            .set_title("Choose a notification sound")
            .add_filter("Audio", &["wav", "mp3", "m4a", "flac"])
            .blocking_pick_file();
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|_| "Choose an audio file on this computer.")?;
        let state = view.state::<HookAudio>();
        let _files = state
            .files
            .lock()
            .map_err(|_| "Hook audio is unavailable.")?;
        import(&dir, &path).map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn play_hook_sound(
    view: Webview,
    kind: Notice,
    sound: Sound,
    preview: bool,
) -> Result<(), String> {
    let dir = directory(&view, kind)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = view.state::<HookAudio>();
        let bytes = if matches!(sound, Sound::SoundCustom) {
            let _files = state
                .files
                .lock()
                .map_err(|_| "Hook audio is unavailable.")?;
            match current(&dir)? {
                Some(asset) if dir.join(&asset.file).is_file() => {
                    Some(Cow::Owned(read_audio(&dir.join(asset.file))?))
                }
                _ if preview => {
                    return Err("The saved sound is missing. Browse to choose it again.".into())
                }
                _ => kind.default_audio().map(Cow::Borrowed),
            }
        } else if matches!(sound, Sound::SoundDefault) {
            kind.default_audio().map(Cow::Borrowed)
        } else {
            None
        };
        let (_stream, output) = OutputStream::try_default()
            .map_err(|error| format!("Could not open an audio output device: {error}"))?;
        let sink = Sink::try_new(&output)
            .map_err(|error| format!("Could not start sound playback: {error}"))?;
        sink.pause();
        if let Some(bytes) = bytes {
            let decoded = Decoder::new(BufReader::new(Cursor::new(bytes)))
                .map_err(|_| "The sound cannot be played.")?;
            sink.append(decoded.take_duration(MAX_PLAY_TIME));
        } else {
            sink.append(tone(sound));
        }
        let stopped = Arc::new(AtomicBool::new(false));
        {
            let mut active = state
                .playback
                .lock()
                .map_err(|_| "Hook audio is unavailable.")?;
            if let Some(previous) = active.replace(stopped.clone()) {
                previous.store(true, Ordering::Release);
            }
            sink.play();
        }
        let deadline = Instant::now() + MAX_PLAY_TIME + Duration::from_secs(1);
        while !sink.empty() && !stopped.load(Ordering::Acquire) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        let mut active = state
            .playback
            .lock()
            .map_err(|_| "Hook audio is unavailable.")?;
        if active
            .as_ref()
            .is_some_and(|one| Arc::ptr_eq(one, &stopped))
        {
            *active = None;
        }
        if Instant::now() >= deadline && !sink.empty() {
            return Err("The audio output did not finish playing.".into());
        }
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav() -> Vec<u8> {
        let mut bytes = b"RIFF".to_vec();
        bytes.extend(38u32.to_le_bytes());
        bytes.extend(b"WAVEfmt ");
        bytes.extend(16u32.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(RATE.to_le_bytes());
        bytes.extend((RATE * 2).to_le_bytes());
        bytes.extend(2u16.to_le_bytes());
        bytes.extend(16u16.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend(2u32.to_le_bytes());
        bytes.extend(1200i16.to_le_bytes());
        bytes
    }

    #[test]
    fn imported_audio_survives_the_original_and_a_failed_replacement() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("my sound.wav");
        let app_data = root.path().join("hook-sounds").join("approval_needed");
        fs::write(&source, wav()).unwrap();
        assert_eq!(import(&app_data, &source).unwrap(), "my sound.wav");
        fs::remove_file(&source).unwrap();
        fs::write(&source, b"not an audio file").unwrap();
        assert!(import(&app_data, &source).is_err());
        let saved = current(&app_data).unwrap().unwrap();
        assert_eq!(read_audio(&app_data.join(saved.file)).unwrap(), wav());
    }

    #[test]
    fn the_builtin_sound_produces_audible_samples() {
        assert!(tone(Sound::SoundChime).any(|sample| sample.abs() > 0.1));
        assert!(tone(Sound::SoundBell).any(|sample| sample.abs() > 0.1));
    }

    #[test]
    fn the_bundled_sounds_decode_to_audible_samples() {
        for notice in [
            Notice::QuestionWaiting,
            Notice::TurnFinished,
            Notice::TurnFailed,
            Notice::SubagentFinished,
        ] {
            let bytes = notice.default_audio().unwrap();
            let decoded = Decoder::new(BufReader::new(Cursor::new(bytes))).unwrap();
            assert!(decoded
                .convert_samples::<f32>()
                .any(|sample| sample.abs() > 0.01));
        }
    }
}
