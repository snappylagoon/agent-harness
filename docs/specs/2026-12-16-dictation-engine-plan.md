# Dictation engine: get it onto the device

Status: Proposed, 2026-12-16, written against `dev` after the dictation merge (`5d9175ab`). Nothing here is built.

## Why

The composer dictation button is drawn only when `speech.status` says `available: true`. The host says so only when the `transcribe-cpp` engine
exists on the device: unpacked at `<data dir>/speech/engine/<platform>-<arch>/transcribe-cpp/dist/index.js`, or installed as an npm package.
Nothing puts it there. The package is not a dependency, and `ENGINE_TARGETS[...].engineArchive` is `null` for every target. So the button never shows
in a real build. The unit tests pass because they use a fake engine.

Goal: after the person agrees once (Settings > Voice), the host downloads, checks and unpacks the engine for this OS and architecture, and
`speech.status` turns `available: true`. No other change to the dictation behaviour.

## What the engine is made of (read from the npm registry, 2026-12-16)

`transcribe-cpp@0.6.0` has one dependency, `koffi ^3.0.2`, and an optional native package per target. Each package is a `.tgz` with SRI integrity (sha512).

| Target | Package | Unpacked | npm integrity (sha512, base64) |
|---|---|---|---|
| win32-x64 | `@transcribe-cpp/win32-x64-cpu-vulkan` | 56,755,889 | `G9em/adZI7z/vvYcU1253b3qe2QaXvbKC9qqJCrAtXMFAEtAY/PFRdA64jIkiMETWamQ69FDDjhf9bfb9fQ51g==` |
| darwin-arm64 | `@transcribe-cpp/darwin-arm64-metal` | 9,876,338 | `T0hXEe/osxe6WVkWGEwyQbCvWy78rJrvEa+iKuvPldSvuWocBFb97kfs7BB+h888kSLovL+ElW/lKuC5UIm6Uw==` |
| darwin-x64 | `@transcribe-cpp/darwin-x64-cpu` | 4,292,118 | `iv/oGJZbllafV7P9FI6q06WHlABl9Ut3B1q1+qGOLytaD6bQSdBqQTzxv0gDhsFxDh7PMh5+JL5pKPRH0tPM5w==` |
| linux-x64 | `@transcribe-cpp/linux-x64-cpu-vulkan` | 67,233,410 | `e263U+LEvahKQS907B+/gKymIQf0Znl8VzkD2VpJlkzYCj1W6dIkzr7qZcoy/EmKgmEg2g0xqapTZ0OrudIbUA==` |
| linux-arm64 | `@transcribe-cpp/linux-arm64-cpu-vulkan` | 55,440,464 | `e5enhwuzJ9EdO9U/JrLCYunZ8cQm1065GCpI2g4LJ6zz7mSdTfSUegDpLlUX+ScKYUOtjNVT22boWkR8XOITdw==` |
| win32-arm64 | none published | n/a | n/a (stays `available: false` with the reason) |

Each target also needs the `transcribe-cpp` JS package itself (small) and the matching `koffi` prebuilt (`@koromix/koffi-<os>-<arch>`, about 1.8 MB on
Windows x64) plus `koffi`'s JS. That makes three archives per target: `transcribe-cpp`, the native engine, `koffi` (+ its prebuilt). The pinned sizes of the
`.tgz` files (compressed) and the `koffi` pieces are measured in step e0, not guessed here.

## Decisions (defaults, change them if you disagree)

1. **Where the archives come from:** the npm registry tarball URLs, pinned by exact version and by the registry's sha512 integrity. Reason: no new
   hosting, the integrity is published, and it is the same artefact the spike ran. A mirror we host is a later option; the catalogue holds a URL, so it is a one-line change.
2. **Consent-first:** nothing is fetched before `consent: true` (same rule as the model). One consent covers engine plus model, with both sizes and
   both licences shown before the button.
3. **Hash:** the catalogue pins sha512 (SRI) for the engine archives. The model keeps its sha256. The verifier accepts the algorithm named in the entry.
4. **Unpack in the host, no `npm`, no shell:** a small in-process tar.gz reader (Bun has `Bun.gunzipSync`; tar parsing is about 60 lines) that rejects
   absolute paths, `..` and links that leave the folder, and caps the unpacked size at the pinned `unpackedSize` plus a margin.
5. **Atomic install:** unpack into `<engine>/<target>.part<attempt>/`, check that `transcribe-cpp/dist/index.js` and the native library exist, then
   rename to `<target>/`. A failure or cancel removes the partial folder.
6. **Windows prerequisite:** the engine needs the Visual C++ Redistributable 14.40 or newer. The load failure maps to a Voice message with the Microsoft link; we do not install it.
7. **Windows arm64:** unchanged, `available: false` with the reason, no download button.

## States and events (one machine, as for the model)

One lifecycle per engine, in `packages/host/src/speech/EngineManager.ts`, with the phases of `ModelManager`:

| state \ event | Download(consent) | Progress | Completed | Failed | Cancel | Remove | Found |
|---|---|---|---|---|---|---|---|
| NotInstalled | Downloading (no consent: `speech_consent_required`) | ignored | ignored | ignored | ignored | ignored | Ready |
| Downloading | ignored (idempotent) | Downloading | Ready | Failed(reason) | NotInstalled | Cancel then Remove | ignored |
| Ready | ignored | ignored | ignored | ignored | ignored | NotInstalled | ignored |
| Failed | Downloading (retry) | ignored | ignored | ignored | NotInstalled | NotInstalled | Ready |
| Unsupported (no entry for this target) | `speech_engine_unsupported` | ignored | ignored | ignored | ignored | ignored | ignored |

A stale event (an old attempt's progress or completion) carries the attempt number and is dropped. The three archives are one attempt; progress is bytes
over the sum of the pinned sizes.

## Steps (a vertical slice each)

- **e0 Measure and pin (a script, run once with network):** `scripts/PinSpeechEngine.ts` reads the registry for the five targets, downloads each of the
  three archives, and prints the catalogue entries (URL, compressed size, sha512) for review. Output goes into `Catalogue.ts`: `engineArchive` becomes
  `{ parts: [{ url, sizeBytes, sha512 }...], unpackedBytes }`. A test proves every target (except win32-arm64) has a pinned entry and every hash is well formed.
- **e1 EngineManager:** the machine above, the download (streamed to `.part<attempt>`, size and hash checked), the safe untar, the atomic rename,
  `found()` at start. Tests use a small fake archive served by a local `fetch` stub: consent refused, size too big, wrong hash, a `..` entry, a
  link entry, cancel removes the partial folder, retry after a failure, a stale attempt is dropped. No real network in tests.
- **e2 Protocol and status:** `speech.status` gets the engine state beside the model state (one raw shape, `select` for views, per `docs/APP.md`).
  `speech.download` takes `{ consent, what: "engine" | "model" | "both" }` with `both` as the default; a new `speech.cancel` is NOT added (the
  existing cancel covers both). Error codes: `speech_engine_unsupported`, `speech_engine_corrupt`, in `AiErrorCode`. `ChildEngineDriver.availability()` reads the
  engine state first.
- **e3 Settings > Voice:** one section "Speech engine and model": size, source, licence (MIT plus the notices that ship in the package) and the OS
  reason when unsupported; a Download button (consent text names both sizes); progress, cancel, retry, remove. The composer button appears by itself
  once `available` is true (the existing path). A test table over the states.
- **e4 Docs and notices:** `docs/DICTATION.md` (remove the stale "no Rust toolchain" line and the "not pinned" TODO; document the engine download, the folder and the Windows
  redistributable), third-party notices copied from the packages' `licenses/` into `<engine>/<target>/licenses/` at install, a `CHANGELOG.md` line.
- **Order:** e0, then e1, then e2 and e3 (e3 after e2), then e4. One slice per branch, each merged into `dev` after its scoped tests, `test:guards`
  and `docs:check` pass.

## Verification

- Automated: the tests named in e1 to e3, plus `bun run test:guards` and `bun run docs:check`. Golden: `bun run golden --tier=app` once at the end (G51 has timed out before; report it as it is).
- A real download is a **pending device gate**, run by a person, never by a swarm: on each of the five targets, press Download, see the progress, see
  the button appear, speak one sentence. Failure cases to try by hand: offline, a cancel half way, and disk full.
- The evidence gate does not apply: no system prompt, tool description or meter text changes.

## Risks

- **macOS hardened runtime and library validation:** an unpacked, unsigned `.dylib` may not load in a signed app. Mitigation: ship with the
  `com.apple.security.cs.disable-library-validation` entitlement, or sign the downloaded libraries. This is a device gate, not a guess.
- **Antivirus on Windows** may quarantine a downloaded `.dll`. The unpack result check turns it into `speech_engine_corrupt` with a clear message.
- **Registry availability and a changed tarball:** the pinned hash fails closed. A new engine version is a new pinned entry.
- **Linux with no Vulkan loader:** the engine is loaded with the CPU backend first (already so).
- **Size:** 4 to 67 MB per target plus a 46 MB model; shown before the consent.

## Out of scope

Optional larger models, cloud speech, a hosted mirror, installing the Visual C++ Redistributable, Windows arm64 support.
