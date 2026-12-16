# Dictation engine and platform spike (step d0)

Status: reported (16 Dec 2026). Result of step d0 of [the composer dictation plan](../2026-12-16-composer-dictation-plan.md). No app code was written; the scratch folder `.work-dict0/` (git-ignored, with the model, the WAV and `node_modules`) is not committed.

## Result in short

- **Chosen engine: `transcribe-cpp` 0.6.0 (koffi FFI over the prebuilt `transcribe.dll` / ggml), loaded in a Bun child process, default model Whisper tiny Q8_0 (multilingual GGUF).** Status: **measured** on Windows x64 under Bun 1.4.5. It loaded, ran, and returned the exact text. No fallback (b) was needed.
- **Chosen capture path: web (`getUserMedia` plus AudioWorklet) first on Windows and macOS, native (`cpal` in the Rust shell) as the fallback and the likely default on Linux**, behind the one `AudioSource` interface chosen by a capability check at runtime. Status on every OS: **inferred** (no webview was driven in this spike; see the platform table for the sources).
- Per platform engine status: Windows x64 **measured**; macOS arm64, macOS x64, Linux x64, Linux arm64 **inferred** from the published npm packages (artifact exists, not run); **Windows arm64 has no prebuilt engine** (inferred from the package's `optionalDependencies`, which lists five targets and no `win32-arm64`), so it is "Dictation is not available here" until an artifact exists.

## Numbers (measured, Windows x64)

Machine: Intel Core Ultra 7 165H, 22 logical CPUs, Windows 11, CPU backend forced (`backend: "cpu"`). Input: a 7.9 s, 16 kHz mono 16-bit WAV synthesized locally with the Windows built-in speech synthesizer (`System.Speech`, no cloud, no recording of a person). One process, one load, three consecutive runs of the same clip.

| Item | Value |
|---|---|
| Runtime | Bun 1.4.5, `transcribe-cpp` 0.6.0, koffi 3.5.0 (prebuilt `@koromix/koffi-win32-x64`) |
| Model | `handy-computer/whisper-tiny-gguf`, revision `6687f30c99641ee265df421e582354adbc8848fc`, `whisper-tiny-Q8_0.gguf` |
| Model size | 45,981,088 bytes (43.9 MiB); sha256 `325b9c79...706834` matches the pin Orca keeps |
| Model load time | 930 ms (first load, file in the OS cache) |
| Transcription time, 7.9 s clip | 603, 443, 493 ms |
| Real-time factor | 0.076, 0.056, 0.062 (about 16x faster than real time) |
| Process memory | 50 MB before the load; peak resident set 177 MB after load plus three runs (Bun `maxRSS`) |
| Engine artifact on disk (Windows x64) | 54.1 MB unpacked (npm: 56.8 MB unpacked, `win32-x64-cpu-vulkan`: CPU kernels for sse42 to alderlake plus a Vulkan backend); koffi adds 1.8 MB |
| Text correct | Yes, word for word, with punctuation: "Hello, this is a short test of dictation in the message box. Please send the report to the team tomorrow morning." |

Caveats: one synthetic voice and one clean clip, so this proves the engine runs and is fast, not accuracy on accented or noisy speech (a model-quality check belongs with the real-device gates). Timing is on a fast laptop CPU; a slow CPU is a risk (a Raspberry-class arm64 box is not measured). The README of the package asks for the Microsoft Visual C++ 2015-2022 Redistributable 14.40 or newer on Windows (older ones crash with an access violation): the installer must carry or check it.

### Child process isolation (measured)

A Bun child that calls `memset(NULL, 0, 8)` through koffi (a real native fault) exited with code 3 while the parent kept running; a child that hangs was killed by the parent after a timeout (exit 143) and the parent kept running. So the plan's default holds: the engine runs in its own child process, the parent supervises it with a timeout and a restart, and a native crash or hang never takes the engine process down.

## Rejected or not needed

| Option | Decision and reason |
|---|---|
| `whisper.cpp` binary spawned as a child | Not needed: (a) worked. Kept as the fallback for a platform where the koffi package fails, but it needs a signed pinned download per OS (more catalogue) and has no streaming API. |
| `onnxruntime` plus Silero VAD | Not needed. Silero VAD is still the sensible phrase cutter for d2; Orca does this. Not measured here. |
| Parakeet TDT 0.6b v2 Q8_0 | 729,574,912 bytes (695 MiB) and English only for v2: too big for a default download. Offer as an optional larger model later (Orca's catalogue has it). |
| Whisper large v3 turbo Q8_0 | 886,381,760 bytes: too big for a default. Optional. |
| Cloud speech | Out of scope for v1 (plan default 1). |

## Model licence

| Model | Licence | Shipping or downloading |
|---|---|---|
| Whisper tiny GGUF (`handy-computer/whisper-tiny-gguf`, base `openai/whisper-tiny`) | Apache-2.0 (Hugging Face model card metadata read in the spike; Whisper weights are published by OpenAI under MIT, the GGUF conversion card says Apache-2.0: both permit redistribution and download with the licence text and notice kept) | Allowed. The app downloads it after consent (never bundled in the repository); the settings page shows the licence and source. Re-read the card at the pinned revision when pinning for d2. |
| `transcribe-cpp` and `@transcribe-cpp/*` | MIT; the native packages carry the third-party licence texts (ggml, miniz, others) in `licenses/` | Allowed; ship the notices with the app. |
| koffi | MIT-style (`LICENSE.txt` in the package) | Allowed. |
| Parakeet and other models | Differ (Orca lists CC-BY-4.0, NVIDIA Open Model License, OpenMDW-1.1, FunASR) | Check each before it is added to the catalogue. This is not a legal opinion. |

## Per platform (artifact and capture)

Engine artifact column: sizes are the npm `unpackedSize` of `@transcribe-cpp/<target>@0.6.0` read from the registry (inferred except Windows x64, which was installed and run). Source: the `optionalDependencies` of `transcribe-cpp@0.6.0` and the registry metadata; koffi 3.5.0 publishes `@koromix/koffi-<os>-<arch>` for win32 x64 and arm64, darwin x64 and arm64, linux x64 and arm64 (its `optionalDependencies`).

| Platform | Engine artifact (status) | Size unpacked | koffi | Capture in the webview (all inferred) | Capture decision |
|---|---|---|---|---|---|
| Windows x64 | `win32-x64-cpu-vulkan` (measured) | 56.8 MB | yes | WebView2 (Chromium): `getUserMedia` and AudioWorklet are supported; the host must allow the `microphone` permission request for the app origin only (WebView2 `PermissionRequested`; Tauri/wry exposes a handler). | web |
| Windows arm64 | none published | n/a | yes | as Windows x64 | web capture would work, but no engine: not available until an artifact exists (option: spawned `whisper.cpp` arm64 build, unmeasured) |
| macOS arm64 | `darwin-arm64-metal` (inferred) | 9.9 MB (Metal; the small size suggests the Metal library is system-linked) | yes | WKWebView supports `getUserMedia` and AudioWorklet on current macOS; needs `NSMicrophoneUsageDescription` in the app plist and the `com.apple.security.device.audio-input` entitlement for a hardened or sandboxed build (Apple docs); the OS prompt appears once. The repo's `src-tauri` has no such key or entitlement today (grep), so d3 adds them. | web |
| macOS x64 | `darwin-x64-cpu` (inferred) | 4.3 MB | yes | as macOS arm64 | web |
| Linux x64 | `linux-x64-cpu-vulkan` (inferred) | 67.2 MB | yes | WebKitGTK: weakest. Media streams are off unless `enable-media-stream` is set and the `permission-request` signal is answered (WebKitGTK settings API); it also needs a WebKitGTK build compiled with media-stream support (distribution dependent) and a working PipeWire or PulseAudio; Flatpak and Snap need the audio portal or plug. | native `cpal` by default, web only when the capability check proves it works |
| Linux arm64 | `linux-arm64-cpu-vulkan` (inferred) | 55.4 MB | yes | as Linux x64 | native by default |

Notes: the Linux artifacts include a Vulkan backend, so the Linux load must tolerate a machine with no Vulkan loader (Orca keeps a GPU-failure marker and a CPU fallback worker: `stt-gpu-failure-marker.ts`, `stt-worker-cpu-fallback.ts` in `references/orca`); the d2 engine forces `backend: "cpu"` first, as this spike did. The artifact is a set of native libraries, so the pinned catalogue download must be a per-OS-and-arch archive with size and sha256, extracted next to the app's data, not the npm tree. Whether a Bun-compiled single binary can `dlopen` the unpacked libraries from a path was not tested (the spike ran `bun bench.mjs` from a plain install); d2 must prove it with the real sidecar build before d3 depends on it.

## Pending real-device checks (a person runs them; a swarm cannot)

- **Windows:** speak a sentence into a real microphone in the Tauri app with the WebView2 permission handler, and confirm the denied-permission path opens Settings > Privacy > Microphone, on x64 and (when an engine exists) arm64.
- **macOS:** on arm64 and on an Intel Mac, confirm the plist key and the audio-input entitlement produce the one-time prompt in a signed and notarized build, that the engine libraries load under hardened runtime (library validation), and that dictation works after the prompt is denied then re-allowed.
- **Linux:** on x64 and arm64 with PipeWire and with PulseAudio, and inside Flatpak or Snap, confirm which of web and native capture works, that the engine loads without a Vulkan driver, and that the "not available here" message shows when neither does.

## Consequences for steps d1 to d4

- **d1 (pure parts):** unchanged. Frame size 100 ms of 16 kHz mono Float32 matches the engine input (`transcribe(pcm: Float32Array)`); the resampler and chunker are shared by the web and native sources. Add the `NotAvailable(reason)` outcome (no engine for this OS and architecture, no capture path) beside the error states, since Windows arm64 needs it today.
- **d2 (engine slice):** use `transcribe-cpp` in a supervised Bun child (crash and hang isolation measured). Add Silero VAD for phrase cutting. Catalogue entries per OS and architecture: engine archive plus Whisper tiny Q8_0 (45,981,088 bytes, sha256 above, revision pinned), size and sha256 checked, download only after consent. Force the CPU backend first. Prove the load from the real packaged sidecar and ship or check the Visual C++ Redistributable on Windows. Typical budget: model load about 1 s and RSS about 180 MB for tiny; unload after the idle timeout.
- **d3 (composer slice):** `AudioSource` with the web source (Windows, macOS) and a `cpal` native source (Linux default, any platform where the web check fails). Add the macOS plist key and entitlement and the WebView2 and WebKitGTK permission handling (origin-only allow; `enable-media-stream` on Linux). The capability check also reports "engine missing for this OS and architecture".
- **d4 (settings and docs):** Settings > Voice shows the model licence and source before the download button, the per-OS reason when dictation is not available (for example Windows arm64: no engine yet), and the licence notices of the engine packages. Optional larger models (Parakeet, Whisper turbo) are a later catalogue addition with their licences checked first.
