Status: Fixed and measured in the packaged speech worker on Windows x64; desktop window and microphone capture not rerun.

# Windows speech native paths

Parakeet TDT v3 was downloaded, but its first transcription failed with `transcribe_init_backends found no usable compute device`. The app's speech log recorded the failure at 2026-12-18T18:56:14Z. The machine has an Intel Core i7-12700H, Intel Iris Xe and NVIDIA RTX 3070 Ti Laptop GPU.

## Cause and correction

The original packaged engine, under the checkout's `src-tauri/target/debug/managed/<digest>/speech-engine/win32-x64/node_modules/`, registered zero devices. The installed development package registered the CPU and both Vulkan devices. The packaged and installed `transcribe.dll` and `ggml-cpu-alderlake.dll` hashes matched. Loading the packaged binding with a shallow copy of those DLLs also registered all three devices.

Windows native backend discovery fails under these deep npm paths. A still deeper reproduction also failed while loading Koffi's native addon. Adding Windows namespaced paths or changing the working directory alone did not repair the original engine.

The Windows packaging now places the engine DLLs in `native/` and the Koffi addon in `native/koffi/`. The child driver supplies the fixed packaged library path, and the worker uses Koffi's supported resources lookup. The JavaScript packages remain in `node_modules/`. Other platforms keep their previous layout. The managed preparation continues hashing every packaged file.

## Verification

- 28 focused packaging and child-engine tests passed. Documentation checks passed.
- Packaged the actual engine and bundled worker beneath a synthetic managed root 185 characters long. The old CPU backend path would be 282 characters; the new path is 239.
- Used the person's existing Parakeet TDT v3 model read only. A 16 kHz mono WAV, generated locally with Windows speech synthesis, said "The speech engine works on this computer."
- Through `ChildEngineDriver`, both CPU and GPU loads succeeded and returned exactly that sentence. CPU load and transcription completed by 2.2 seconds; the GPU run completed by 10.9 seconds. Both children were unloaded. No step went stale.
- Host typechecking remains blocked by the same pre-existing `string | null` error at `packages/sessions/src/services/ComputerAutomation.ts:244`, reproduced on unchanged `dev` and on the fix branch.

The desktop executable needs a rebuild to ship the new layout. No model download, user model deletion or system driver change is required. This proof exercised the real packaged native worker and model, not the desktop microphone or renderer.
