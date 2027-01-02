# References

External repositories, libraries, specifications, model artefacts, and audio samples studied, benchmarked, or compared while designing and building `agent-harness`.

Local research clones live under `references/` (gitignored; linked into new worktrees instead of copied: `.worktreeshare` for this repository's workspaces, `orca.yaml` for Orca and `.claude/settings.json` for Claude Code) and are treated as read-only reference material unless explicitly noted under provenance notices. Every clone in the tables below is a shallow `--depth 1` clone of the upstream default branch (the most recent commit as of 2026-12-25; `pi-mono` and `pi` point at the same commit).

---

## 1. Cloned Reference Repositories (`references/`)

### Agent Harnesses, Shells & Worktree Control Planes

| Repository | Upstream | License | Local Clone | Studied / Referenced For |
|---|---|---|---|---|
| **DeepSeek Harness (`dsh`)** | [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | MIT | `references/deepseek-harness` | Cordis plugin kernel & HMR reload, core/session boundaries, sub-agents & jobs, guard/sandbox approvals, prompt-cache prefix stability, lazy MCP/skill catalogue, UI plugin self-authoring (`docs/specs/references/deepseek-harness/`) |
| **Orca** | [stablyai/orca](https://github.com/stablyai/orca) | MIT | `references/orca` | Multi-repo projects & task folders, git worktree lifecycle and tri-state probing, docking workspace layout, subscription CLI harnesses, local speech/dictation catalogue & GPU fallback |
| **T3 Code** | [pingdotgg/t3code](https://github.com/pingdotgg/t3code) (`@t3tools/monorepo`) | MIT | `references/t3code` | Coding-agent control plane, git worktree detection & `VcsDriver`, forge PR sync architecture, subscription/ACP agent surfaces, dictation comparison |
| **pi-mono** | [badlogic/pi-mono](https://github.com/badlogic/pi-mono) | MIT | `references/pi-mono` | Multi-provider reasoning & thinking block replay, Bedrock Converse tool-call streaming, composer pills & skill loading (`docs/specs/references/pi-mono/`) |
| **pi** | [earendil-works/pi](https://github.com/earendil-works/pi) | MIT | `references/pi` | Pi coding-agent CLI, skills, extensions, harness integration; Pi Roam (`apps/roam`, `packages/chord`) and the durability package (`packages/durable`) (`docs/specs/2026-12-25-malleable-shell-and-fullstack-plugins-plan.md`) |
| **DeepSeek TUI** | [Hmbown/DeepSeek-TUI](https://github.com/Hmbown/DeepSeek-TUI) | MIT | `references/deepseek-tui` | Terminal UI composer pills and skill-loading comparison |
| **FreeHand** | FreeHand (`freehand`) | — | *(no upstream; not cloned)* | Single-shell-tool loop, spilled bash output, per-turn workspace snapshots & Changes/Undo feed, per-turn meter note, and A/B evidence gate (`docs/specs/FREEHAND_ADOPTION_PLAN.md`) |
| **freefall** | [walidboulanouar/freefall](https://github.com/walidboulanouar/freefall) | MIT | `references/freefall` | Native desktop computer-use actions, multi-display capture on Windows, and dictation/computer-use composition (`docs/specs/2026-12-17-computer-use-plan.md`) |

### Code Graph & Codebase Intelligence

| Repository | Upstream | License | Local Clone | Studied / Referenced For |
|---|---|---|---|---|
| **Graphify** | [Graphify-Labs/graphify](https://github.com/Graphify-Labs/graphify) | Apache-2.0 | `references/graphify` | Two-stage Tree-sitter AST + LLM semantic extraction over docs/schemas/configs/diagrams, confidence-labeled edges (`EXTRACTED`, `INFERRED`, `AMBIGUOUS`), Leiden community detection, MCP & skill packaging |
| **CodeGraph** | [colbymchenry/codegraph](https://github.com/colbymchenry/codegraph) | MIT | `references/codegraph` | Rust kernel + TypeScript CLI/MCP, deterministic incremental Tree-sitter indexing backed by local SQLite + FTS5 (`.codegraph/codegraph.db`), framework route & cross-stack resolution |
| **codebase-memory-mcp** | [DeusData/codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) | MIT | `references/codebase-memory-mcp` | Single-binary C + embedded SQLite indexer, Tree-sitter (66 languages) + hybrid LSP resolution + Louvain clustering, Cypher-style structural queries, dead-code & change-aware test selection over MCP |
| **GitNexus** | [abhigyanpatwari/GitNexus](https://github.com/abhigyanpatwari/GitNexus) | PolyForm Noncommercial 1.0.0 | `references/GitNexus` | Zero-server Tree-sitter + Leiden code intelligence (CLI / HTTP MCP / LadybugDB WASM), 360-degree symbol context, blast-radius & git-diff impact, route/shape checks, PDG/taint queries |
| **Gortex** | [zzet/gortex](https://github.com/zzet/gortex) | Apache-2.0 | `references/gortex` | Go background daemon combining Tree-sitter + language servers + BM25/vector hybrid search across multi-repo and multi-worktree workspaces, cross-repo API contract tracing (HTTP, gRPC, GraphQL, topics) |
| **CodeGraphContext** | [CodeGraphContext/CodeGraphContext](https://github.com/CodeGraphContext/CodeGraphContext) | MIT | `references/CodeGraphContext` | Python CLI (`cgc`) + MCP/HTTP gateway, Tree-sitter + SCIP static symbol resolution with pluggable graph backends (FalkorDB Lite, KuzuDB, LadybugDB, Neo4j) and portable `.cgc` bundles |
| **code-review-graph** | [tirth8205/code-review-graph](https://github.com/tirth8205/code-review-graph) | MIT | `references/code-review-graph` | Local-first incremental code-review graph (functions, classes, imports, calls, tests via git hooks/watch) focused on PR blast radius, reachable tests, and diff risk scoring |
| **SpannerCG** | [cloudspannerecosystem/spannercg](https://github.com/cloudspannerecosystem/spannercg) | MIT | `references/spannercg` | Team-shared SCIP-backed code graph served from Google Cloud Spanner (or locally via Spanner Omni) with zero local indexing for individual engineers and agent plugins for Claude Code, Codex, and Antigravity |

### Automated Code Review & PR Gates

| Repository | Upstream | License | Local Clone | Studied / Referenced For |
|---|---|---|---|---|
| **Open Code Review (`ocr`)** | [alibaba/open-code-review](https://github.com/alibaba/open-code-review) | Apache-2.0 | `references/open-code-review` | Go CLI review pipeline, tool loop, coverage manifest, line anchoring, review filtering, and CI posting (`docs/specs/2026-12-17-open-code-review-investigation.md`) |
| **PR-Agent** | [The-PR-Agent/pr-agent](https://github.com/The-PR-Agent/pr-agent) | MIT | `references/pr-agent` | PR review commands, diff compression, structured findings, and forge comment publishing (`docs/specs/2026-12-17-code-review-options-comparison.md`) |
| **Kodus AI** | [kodustech/kodus-ai](https://github.com/kodustech/kodus-ai) | Unlicensed (proprietary/source-available) | `references/kodus-ai` | Orchestrated PR review workflows and rule/severity comparison |
| **pr-af** | [Agent-Field/pr-af](https://github.com/Agent-Field/pr-af) | Apache-2.0 | `references/pr-af` | Multi-agent pull request review architecture on AgentField |
| **Orca Code Review** | [Continuum-AI-Corp/Orca-Code-Review](https://github.com/Continuum-AI-Corp/Orca-Code-Review) | MIT | `references/Orca-Code-Review` | Automated PR review flow and finding deduplication comparison |
| **reviewd** | [simion/reviewd](https://github.com/simion/reviewd) | MIT | `references/reviewd` | Lightweight daemon/CLI review loop comparison |

### Local Speech & Audio Engines

| Repository | Upstream | License | Local Clone | Studied / Referenced For |
|---|---|---|---|---|
| **transcribe.cpp** | [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) | MIT | `references/transcribe.cpp` | Shipped local speech-to-text FFI engine (`transcribe-cpp` + `koffi` over ggml in a supervised Bun child process) powering `local:*` dictation (`docs/DICTATION.md`) |
| **audio.cpp** | [0xShug0/audio.cpp](https://github.com/0xShug0/audio.cpp) | Apache-2.0 | `references/audio.cpp` | Local OpenAI-compatible speech-to-text and text-to-speech HTTP server (`audiocpp_server`) benchmarked as a companion local audio provider (`docs/specs/research/2026-12-16-audio-cpp-spike.md`) |

---

## 2. Audio Samples, Synthetic Clips & Speech Models

### Audio Test & Benchmark Clips

No audio recordings are committed to the repository; live tests and spikes fetch or synthesize them into temporary directories outside the working tree and verify byte size and SHA-256 where applicable.

| Audio Reference | Source | Format & Duration | License / Provenance | Where Used |
|---|---|---|---|---|
| **JFK speech clip (`jfk.wav`)** | [`ggml-org/whisper.cpp` (`samples/jfk.wav`)](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/samples/jfk.wav) | 16 kHz mono PCM16 WAV, 11.0 s (352,078 bytes, `sha256: 59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e`) | Public domain (US federal government work) | Live transcription & phrase-cutter accuracy proofs across `transcribe-cpp` and `audio.cpp` (`tests/api/SpeechLive.test.ts`, `tests/spikes/AudioCppLive.test.ts`, `scripts/CompiledDictationProof.ts`) |
| **Gettysburg Address synthetic clip** | Synthesized locally via Windows `System.Speech` ("Microsoft David Desktop") from Abraham Lincoln's Gettysburg Address | 16 kHz mono PCM16 WAV, 20.5 s | Public-domain text, locally synthesized (`System.Speech`) | Secondary multi-sentence WER proof for Parakeet, Nemotron, and Whisper (`docs/specs/reports/2026-12-16-parakeet-live-proof.md`) |
| **Dictation spike synthetic clip** | Synthesized locally via Windows `System.Speech` (*"Hello, this is a short test of dictation in the message box. Please send the report to the team tomorrow morning."*) | 16 kHz mono PCM16 WAV, 7.9 s | Locally synthesized test phrase | Step `d0` Bun engine & memory latency spike (`docs/specs/research/2026-12-16-dictation-engine-spike.md`) |
| **TTS round-trip clip** | Generated by `audio.cpp` PocketTTS Small (`alba` voice) and transcribed back by Moonshine Tiny | 24 kHz mono PCM16 WAV, ~2.4–2.7 s | Locally generated synthetic speech | Text-to-speech round-trip verification (`docs/specs/research/2026-12-16-audio-cpp-spike.md`) |
| **Deterministic VAD replay clips** | Generated in-memory by `scripts/SpeechReplay.ts` (`quiet-room`, `noisy-room`, `soft-speaker`, `hum-after-speech`, `short-pauses-in-sentence` across 20 PRNG seeds) | 16 kHz mono PCM16 frames (100 ms) | Procedural harmonic + noise waveforms (`scripts/SpeechReplay.ts`) | Energy vs. Adaptive VAD, steady-noise escape, and early-transcription benchmarks (`bun run replay:speech`) |

### Speech & Audio Models Referenced or Pinned

| Model | Upstream Artifact | Role | License | Status in `agent-harness` |
|---|---|---|---|---|
| **Parakeet TDT 0.6B v3 (`Q8_0`)** | [`handy-computer/parakeet-tdt-0.6b-v3-gguf`](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf) (from NVIDIA) | Multilingual ASR (25 European languages) | CC-BY-4.0 | Pinned & recommended in `packages/core/src/SpeechCatalogue.ts` |
| **Whisper Large v3 Turbo (`Q8_0`)** | [`handy-computer/whisper-large-v3-turbo-gguf`](https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf) (from OpenAI) | Multilingual ASR (~100 languages) | Apache-2.0 (conversion) / MIT (weights) | Pinned in `SpeechCatalogue.ts` |
| **Parakeet TDT 0.6B v2 (`Q8_0`)** | [`handy-computer/parakeet-tdt-0.6b-v2-gguf`](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v2-gguf) (from NVIDIA) | English ASR | CC-BY-4.0 | Pinned in `SpeechCatalogue.ts` |
| **Parakeet Unified EN 0.6B (`Q8_0`)** | [`handy-computer/parakeet-unified-en-0.6b-gguf`](https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf) (from NVIDIA) | Streaming-oriented English ASR | NVIDIA Open Model License | Pinned in `SpeechCatalogue.ts` |
| **Nemotron 3.5 ASR Streaming 0.6B (`Q8_0`)** | [`handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf`](https://huggingface.co/handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf) (from NVIDIA) | Multilingual ASR (~28 languages) | OpenMDW-1.1 | Pinned in `SpeechCatalogue.ts` |
| **Whisper Tiny (`Q8_0`)** | [`handy-computer/whisper-tiny-gguf`](https://huggingface.co/handy-computer/whisper-tiny-gguf) (from OpenAI) | Lightweight multilingual ASR | Apache-2.0 (conversion) / MIT (weights) | Pinned baseline/smallest model in `SpeechCatalogue.ts` |
| **Moonshine Streaming Tiny (`Q8_0`)** | [`audio-cpp/audio.cpp-gguf`](https://huggingface.co/audio-cpp/audio.cpp-gguf) | Fast English ASR | MIT | Evaluated in `audio.cpp` spike (not bundled) |
| **PocketTTS Small (`2m-refl` / `18m-refl` + `alba`)** | [`audio-cpp/audio.cpp-gguf`](https://huggingface.co/audio-cpp/audio.cpp-gguf) | Local English TTS | CC-BY-4.0 | Evaluated in `audio.cpp` spike (not bundled) |
| **Kokoro 82M (`Q8_0`)** | [`audio-cpp/audio.cpp-gguf`](https://huggingface.co/audio-cpp/audio.cpp-gguf) | Local TTS | Apache-2.0 (requires GPL-3.0 `eSpeak-ng` at runtime) | Evaluated in `audio.cpp` spike; rejected for prebuilt Windows bundle due to `eSpeak-ng` dependency |

---

## 3. Uncloned Upstream Systems, Specs & Prior Art

Referenced directly via pinned commits, public specifications, or installed packages without keeping a full clone in `references/`:

| Reference | Source | License | How It Was Used |
|---|---|---|---|
| **Cordis** | [cordiverse/cordis](https://github.com/cordiverse/cordis) / `@deepseek-ai/cordis` | MIT | Foundation of `packages/core/kernel` (`@agent-harness/kernel`) for plugin contexts, services, registries, and hot-reload fibers (`docs/CORDIS_PLUGIN_SYSTEM.md`) |
| **OpenRouter OpenAPI Spec** | [OpenRouter API](https://openrouter.ai/docs) (`packages/openrouter`) | Public API spec | Canonical wire shape for chat, responses, embeddings, rerank, decisions, and provider converters (`docs/OPENROUTER_API.md`, `docs/CONVERTERS.md`) |
| **models.dev & OpenRouter Brand Icons** | [sst/models.dev](https://github.com/sst/models.dev) & OpenRouter `/images/icons/brands/` | MIT (`models.dev`) / third-party trademarks | Synced via `bun run icons:sync` into `apps/agent-harness-app/src/assets/ai-icons/` (`docs/AI_ICONS.md`) |
| **Playwright & W3C HTML-AAM / AccName** | [microsoft/playwright](https://github.com/microsoft/playwright), W3C HTML-AAM & Accessible Name specs | Apache-2.0 / W3C | Design reference for the clean-room in-page browser snapshot/action driver (`apps/agent-harness-app/src/features/browser/script/NOTICE.md`) |
| **Mozilla Readability & Turndown** | [mozilla/readability](https://github.com/mozilla/readability), [mixmark-io/turndown](https://github.com/mixmark-io/turndown) | Apache-2.0 / MIT | Algorithmic inspiration (block scoring, link-density discounting, Markdown mapping) for clean-room `Extract.ts` (`NOTICE-extract.md`) |
| **LibreChat, Open WebUI & Cline** | [LibreChat-AI/LibreChat](https://github.com/LibreChat-AI/LibreChat), [open-webui/open-webui](https://github.com/open-webui/open-webui), [cline/cline](https://github.com/cline/cline) | MIT / BSD-3-Clause / Apache-2.0 | Pinned-commit comparison for adaptive clipboard paste thresholds, image staging, and plain-text handling (`docs/specs/2026-12-13-composer-clipboard-investigation.md`) |
| **Obsidian Plugins & Claude Code Marketplace** | Obsidian plugin architecture & Claude Code plugin/skill layout | Public docs / CLI | Reference designs for core vs. community plugin trust tiers, `SKILL.md` bundles, and marketplace manifests (`docs/MARKETPLACE.md`, `docs/specs/2026-12-18-core-community-plugins-plan.md`) |
| **Backstage, PocketBase, Supabase, Convex & OpenDAL** | Public documentation & architectures | Various OSS | Prior-art survey for plugin data collections, transactional outbox events, vector stores, and blob storage (`docs/specs/research/2026-12-17-plugin-db-*.md`) |
