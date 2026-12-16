# Composer dictation: speech to text in the message box

Status: built, real-device checks pending (16 Dec 2026). Built: d0 spike, d1 pure parts, d2 engine slice (fake engine and a Bun child), d3 composer slice, d4 Settings > Voice and docs (how it works: [DICTATION.md](../DICTATION.md)). Pending (the list in DICTATION.md, "Pending real-device gates"): Windows x64 end to end, Windows arm64 not available (no engine), macOS arm64 and x64, Linux x64 and arm64, the native Rust capture not compiled, the engine archive not pinned, the Silero VAD not built, the network-blocked acceptance test. Spike reported: [research/2026-12-16-dictation-engine-spike.md](research/2026-12-16-dictation-engine-spike.md) (`transcribe-cpp` under Bun works on Windows x64; Windows arm64 has no prebuilt engine; Linux capture is native by default).

## Goal

A mic button and a shortcut in the composer: the person speaks, the words appear in the message box at the caret. Recognition runs **on the device** by default; nothing leaves the machine unless the person turns on a cloud destination in the settings.

## What the two reference apps do (research, `references/orca`, `references/t3code`)

| | Orca | T3 Code |
|---|---|---|
| Capture | `getUserMedia` (echo cancellation, noise suppression), AudioWorklet to 16 kHz mono Float32, 100 ms frames | the same shape |
| Engine on desktop | `transcribe-cpp` (koffi FFI, GGUF models: Parakeet v3, Whisper, SenseVoice) in a separate utility process; Silero VAD cuts phrases at 0.6 s | a local model in its server (Parakeet / Nemotron GGUF) fed PCM over a WebSocket; Apple Speech on macOS 26+ |
| Text | pill with pending words; only final phrases are inserted | final text after the recording stops, at the caret mapped through edits made meanwhile |
| Start and stop | toggle, hold (push to talk), auto; stop after silence | tap, 300 ms hold, long-press cancels |
| State machine | pure reducer: idle, starting, listening, stopping, error; a `run` counter makes late events lose | controller: idle, preparing, recording, transcribing, post-processing, error; an operation token makes late results no-ops |
| Consent | none beyond the OS prompt | nothing records until a destination (device, environment, cloud) is chosen |
| Retry | the recording is kept | the audio is kept |

## Platforms: one behaviour on all of them

The app ships on Windows (x64, arm64), macOS (arm64, x64) and Linux (x64, arm64). Dictation is only done when it works on each, so the platform is part of every step, not a later port.

| Concern | Windows (WebView2) | macOS (WKWebView) | Linux (WebKitGTK) |
|---|---|---|---|
| Mic in the web layer (`getUserMedia`, AudioWorklet) | supported; the window must allow the permission for the app origin only | supported; needs `NSMicrophoneUsageDescription` in the app plist and the audio-input entitlement; the OS prompt appears once | the weakest: media streams must be enabled in the webview settings and depend on the distribution's WebKitGTK build and PipeWire or PulseAudio |
| Fallback capture | native capture in the Rust shell (`cpal`) streaming PCM to the sidecar | same | same, and the likely default here if the web path is unreliable |
| Engine binary | x64 and arm64 builds | arm64 (Metal or CPU) and x64 | x64 and arm64 (CPU, Vulkan optional) |
| Permission denied | open Settings > Privacy > Microphone | open System Settings > Privacy > Microphone | no central setting: explain the sound server or the sandbox (Flatpak, Snap portals) |

Rules that follow: (1) capture sits behind ONE interface (`AudioSource`: web or native), chosen per platform at runtime by a capability check, so the session machine and everything after it never know which; (2) the engine is one pinned artifact per platform and architecture with size and sha256, downloaded only after consent; (3) a platform where no capture path or engine works shows "Dictation is not available here" with the reason, and the mic button is not drawn; it never fails silently; (4) the golden and unit tiers run the pure parts and a fake source and engine everywhere; a real-device checklist (one sentence on each OS) is a pending gate for the person, never run by a swarm.

## Defaults chosen (change any before building)

1. **On device only in v1.** No cloud destination, no AI cleanup, no outbound audio. Downloading a model is the one network call and happens only after the person presses "Download" in the settings (consent first, as T3 does).
2. **Engine runs in the Bun sidecar's own child process** (not in the engine process: a native crash or hang must not take the engine down), chosen by the spike (d0), as one artifact per OS and architecture.
3. **Final text only** in the box: no live interim text in v1 (Orca's pill is a follow-up). The phrase is inserted when the VAD closes it (Orca) or at stop for models that cannot stream.
4. **Controls:** a mic button in the composer row and one shortcut with two modes, toggle (tap) and push to talk (hold 300 ms or more, release stops); Esc or long-press cancels. Stop after silence: off by default.
5. **Insertion:** at the caret captured at the start, mapped through edits made while recording; a space only where needed (no space for CJK or Thai). If the box can no longer take it (another session, cleared), the text goes to the clipboard with a toast.
6. **Language:** the interface language by default, a setting to pick another; a multilingual model by default.
7. **No change to any prompt, agent instruction or tool description** (evidence gate): dictation only fills the message box.

## Design

### The session machine (one pure reducer, `features/dictation/DictationState.ts`)

| State | Event | Next |
|---|---|---|
| Idle | Start | Preparing(run n) |
| Preparing | PermissionDenied | Error(microphone) |
| Preparing | ModelMissing | Error(model_missing), offers the settings |
| Preparing | EngineFailed | Error(engine) |
| Preparing | Ready | Listening(run n) |
| Preparing | Stop | Stopping (a stop during preparing still ends the session) |
| Listening | Phrase(text, run n) | Listening (text queued, inserted in order) |
| Listening | Stop | Stopping |
| Listening | Cancel | Idle |
| Listening | DeviceLost / Interrupted / SessionChanged | Error(interrupted) |
| Stopping | Final(text, run n) | Idle (committed) |
| Stopping | Empty | Error(no_speech), clears itself after 2.5 s |
| Stopping | EngineFailed | Error(transcription), keeps the recording for Retry |
| Error | Retry (recording kept) | Stopping(new run) |
| Error | Start / Dismiss | Preparing / Idle |
| any | an event whose run is not the current run | unchanged (stale) |

One dictation at a time (a second Start while not Idle is refused). The model download has its own small machine (NotDownloaded, Downloading(percent), Ready, Failed, with Cancel and Retry), owned by the settings slice, never by the session.

### Slices (AGENTS.md: vertical, one observable behaviour each)

- **Capture** behind the `AudioSource` interface: the web source (`getUserMedia` plus an AudioWorklet to 16 kHz mono, 100 ms frames, a level reading for the meter) and the native source (Rust `cpal`, same format), picked per platform by a capability check. Pure resampler and chunker with table tests.
- **Transport:** frames go to the sidecar over the existing local connection (a binary stream method), flow-controlled (at most 2 frames in flight), cancelable. A new protocol method family (`speech.*`: status, download, start, stop) follows the method pattern (protocol, host, REST, SDK, demo client, dispatcher count, docs).
- **Engine** (sidecar child process): the model runtime chosen by d0, a VAD that cuts phrases, a model manager (pinned revision, size and sha256 checked, stored under the app data folder, never the repository).
- **Insertion:** a pure `resolveTranscriptCommit(draft, caret, edits, text)` with a table of cases (caret in the middle, edits during recording, CJK, quotes, empty draft).
- **UI:** mic button and meter in the composer row (chrome tokens only), the shortcut in the keymap with its two modes, Settings > Voice (language, microphone, model with download state, shortcut mode, consent text), toasts for each error.

### Events

A finished or failed dictation is a local transition: it does not use the event bus. The settings (model, language) persist through the existing settings path and reach the composer by the established invalidation.

## Steps

| Step | What | Depends on |
|---|---|---|
| **d0 spike** | In a throwaway worktree, find out whether a local speech model runs from the Bun sidecar, first on this Windows x64 machine, then (by reading the packages' published targets, and running where a machine is available) for Windows arm64, macOS arm64 and x64, Linux x64 and arm64: (a) load `transcribe-cpp` (koffi) under Bun, run one short WAV (16 kHz mono) through a small multilingual GGUF model (Whisper tiny or Parakeet), measure load time, real-time factor on this machine's CPU, peak memory, model size; (b) if (a) fails, try one alternative (a `whisper.cpp` binary spawned as a child process, or `onnxruntime` with a Silero VAD); (c) confirm the model licence allows shipping or downloading it; (d) per platform, report whether a prebuilt engine exists, how big it is, and whether the web layer's `getUserMedia` and AudioWorklet are reliable there (Linux WebKitGTK especially) or the native capture is needed. Output: `docs/specs/research/2026-12-16-dictation-engine-spike.md` with the numbers, the chosen engine and the rejected ones with the reason. No app code, no model committed, downloads only into the worktree's scratch folder. | none |
| d1 | Pure parts: `DictationState` (table above, stale runs), the model download machine, `resolveTranscriptCommit`, the resampler and chunker, with table-driven tests | d0 (types only; can run beside it) |
| d2 | Engine slice: the sidecar child process, VAD phrase cutting, the model manager, `speech.*` protocol methods end to end, a fake engine for tests | d0, d1 |
| d3 | Composer slice: the `AudioSource` interface with the web and native sources, mic button and meter, shortcut with toggle and push to talk, insertion, errors and toasts, component tests per state | d1, d2 |
| d4 | Settings > Voice: language, microphone, model download with progress and cancel, consent text; docs (`docs/APP.md`, a new `docs/DICTATION.md` indexed in `docs/README.md`) | d2, d3 |

## Acceptance

- On each of Windows, macOS and Linux the capability check picks a working source, or the button is hidden with the reason shown in Settings > Voice.
- A short sentence spoken into the mic appears in the box at the caret, in order, with no network use after the model is downloaded (a test with the network blocked proves it).
- Start, stop, cancel, push to talk and a second Start during a session each end in the state the table says; a late event from an older run changes nothing.
- Edits made while recording are kept and the text lands at the mapped caret; a changed session sends the text to the clipboard with a toast.
- Denied microphone, a missing model, an engine crash and an empty recording each show their own message, and a crash never takes the engine process down.
- Nothing is recorded or downloaded before the person has pressed the settings button that says so.
- No prompt, agent instruction or tool description changed; typecheck, guards, `docs:check` and the golden tiers pass.

## Risks and open questions

- The engine may not load under Bun (d0 answers it); the fallback is a spawned binary, which needs a signed, pinned download.
- Model size and licence differ per model (Orca lists CC-BY-4.0, Apache-2.0, MIT, NVIDIA Open Model License, OpenMDW-1.1, FunASR): d0 records them; shipping or downloading a model needs the licence checked first.
- CPU use while transcribing and memory while the model is loaded: unload after an idle timeout (Orca: 15 minutes).
- Each webview differs on `getUserMedia`: WebView2 needs the window's permission handler to allow the app origin only, WKWebView needs the plist key and entitlement, WebKitGTK needs media streams enabled and a working PipeWire or PulseAudio (and a portal in Flatpak or Snap). The native source is the fallback.
- Engine binaries per OS and architecture multiply the download catalogue and its sha256 pins; an architecture with no prebuilt engine is "not available" rather than a half-working feature.
- Hold mode needs key-up events, which the browser gives only while the page has focus; a global shortcut is a follow-up.
- Not in this plan: live interim text, cloud engines, AI cleanup, a personal dictionary and spelling fixes (Orca's word-list step), mobile.
