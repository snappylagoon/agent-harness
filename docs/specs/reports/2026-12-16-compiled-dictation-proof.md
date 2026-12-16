# Compiled dictation proof

Status: Measured. The engine bundle of the desktop app (`ManagedDesktopEntry.ts`, built as `PrepareManagedDesktop.ts` builds it) transcribes with the real engine and real models, through the host's speech methods, with the GPU on and off. No new defect was found: the two fixes already on `dev` (the `plugin-seams/LocalTranscriber` entry in `Modules.ts`, and `source: () => engine` for the plugin loader) are the ones that made it work. The installed desktop app and the Tauri shell were not run.

## What was run

`bun scripts/CompiledDictationProof.ts --work <new folder> --sample <jfk.wav> --model <id>=<gguf> ... [--gpu on|off|both] [--bare-env] [--keep]`

1. Build, in the work folder only: `BuildSidecar.ts ManagedDesktopEntry.ts engine.js --script --minify` (2.1 s), `PackageEngine.ts` (`speech-engine/win32-x64`: `transcribe-cpp`, `koffi`, its addon, `@transcribe-cpp/win32-x64-cpu-vulkan`, `worker.js`), a copy of the Bun runtime to `runtime/bun.exe`, and the three config files. This is the managed layout; the engine finds `../speech-engine/<key>` from the runtime.
2. Start `runtime/bun.exe --no-env-file --no-install engine/engine.js --data <work>/data` with the environment of the native outer: `SystemRoot`, `TEMP`, `TMP`, `APPDATA`, `LOCALAPPDATA`, `AGENT_HARNESS_DATA_DIR` and a launch token (`agha_launch_...`); no `PATH`. Port 0. The engine child (`worker.js`) therefore gets only `SystemRoot`, `TEMP` and `TMP`, as in the app. A second run used `--bare-env` (only `SystemRoot` and `AGENT_HARNESS_*`).
3. Models copied (read only source) from the app data into `<data>/speech/models/<revision>/<file>`: Parakeet TDT v3 Q8_0 (739 MB) and Whisper tiny Q8_0 (46 MB). Sample: the public-domain JFK clip (sha256 `59dfb9a4...7860e`).
4. Per model and GPU setting: `speech.status` (socket), a session (`POST speech/sessions` with `use_gpu`, `speech.follow`, 100 ms `speech.audio` frames plus one second of silence, `stop`), `speech.status` again, then the whole file by REST multipart. Each text is held to WER at most 0.2 and to the phrase (the session to "what your country can do for you": the cutter splits "ask not", see the live proof report).

## Results (Windows x64, this machine, host.log empty after every run)

| Model | GPU | Backend after | Session (incl. load on first use) | REST whole file | Session text |
|---|---|---|---|---|---|
| Parakeet TDT v3 | off | cpu | 3.8 s, WER 0.000 | 1.1 s, WER 0.000 | "And so, my fellow Americans. Ask not. What your country can do for you, ask what you can do for your country." |
| Parakeet TDT v3 | on | gpu | 2.2 s, WER 0.000 | 0.2 s, WER 0.000 | same |
| Whisper tiny | off | cpu | 1.9 s, WER 0.091 | 0.4 s, WER 0.000 | "And so my fellow Americans. As not! What your country can do for you as what you can do for your country." |
| Whisper tiny | on | gpu | 0.8 s, WER 0.091 | 0.1 s, WER 0.000 | same |

`--bare-env`, Parakeet only: session 2.2 s (cpu) and 3.8 s (gpu, first GPU load), REST 1.2 s and 0.1 s, all WER 0.000, `gpu_fallback` null. `speech.status` reported `available: true`, engine `transcribe-cpp`, and `backend.active` `cpu` or `gpu` as asked. The engine ended without a stderr line; the script stopped it by pid (it has no stdin-close exit unless asked).

## Notes

- The proof would have failed on both earlier defects: the missing module made the engine row unmountable; the copied class made `transcribe` undefined. Neither is reproduced here, as both are fixed on this branch.
- Not verified: the installed app and WebView capture (the packaged app failure may be an old build made before the two fixes; rebuild with `app:desktop:local:build` to check), the launch of the engine by the Rust outer (the environment is copied from its source, not run through it), macOS and Linux, other catalogue models.
- Practical: the work folder name must be unique; a shared name in the temp folder collided with another process's files.
