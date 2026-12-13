Status: Built, reviewed, merged locally and verified against the original native desktop transcript; normal-mode restart confirmed in the activation receipt.

# Transcript attachments, tool outcomes and orchestrator integration

Original evidence came from a read-only inspection of the supplied turn: its PNG reference was stored, ten nonzero shell exits had successful execution state, and the orchestrator made 51 shell calls without delegation despite available delegate tools. The investigated padding was subsequently corrected separately in main4a90877.

Integrated attachment head2ff814a, tool headsfd4c7b7/87432c6 and orchestrator head89ac618 on main4a90877. TurnMessages merged without conflict: ordered message attachment rendering and tool outcome/disclosure ownership both remain. Review found an unsupported-MIME exception in preview classification; the attachment worker corrected it and added unknown-format, SVG, AVIF/BMP and ordinary preview regressions before acceptance. No dependencies or lockfile changed.

Verification on the combined source: 230 focused logic cases, nine attachment DOM cases, eight tool DOM cases and75 orchestrator/catalog/binding cases passed, alongside root/app/scripts/test TypeScript checks, production build,45 guards, docs59 and whitespace checks. The DOM-owning files ran in separate Bun invocations. No full-suite pass is claimed. Four actual browser fixture cases at390/1137px in light/dark showed a decoded480x240 PNG, responsive image sizing without page overflow, successful transport with a failed display outcome, danger summary and initially expanded output. Explicit collapse remained functional; the screenshot was visually inspected.

The orchestrator-only prompt is198 words, down from526; builder/reviewer/system/skill prompts and the delegation allowlist are unchanged. Its model benchmark is separately indexed: DeepSeek Flash scored7/8 before and8/8 after across eight disposable fake-tool cases. This single-sample comparison demonstrated bounded completion, not reproduction or guaranteed repair of the original Luna behavior. Existing bindings retain snapshots and need an explicit supported rebind after the winning catalog loads; project/user overrides retain precedence. No new runtime orchestration framework was added.

One worker's aggregate typecheck hit its120s internal deadline, was stopped and replaced with passing affected direct checks. Combined root checks used appropriate300s deadlines and none went stale. Existing React act and large Vite chunk warnings remain. Task fixture servers/pages are cleaned after evidence capture; worktrees are retained. Nothing is pushed.

Native integration review found that both desktop CSP variants allowed only self/data images. The preview owner uses authenticated bytes and mount-owned blob URLs, so img-src now additionally permits blob in production and development. Script/connect policies and preview format restrictions remain unchanged. The first verification startup was stopped to rebuild with this policy correction; this was a deliberate superseding build, not a stale command.


## Native activation

At source main89043a5, the actual Tauri/WebView2 desktop loaded the reviewed shipped orchestrator catalog. The supported sessions.agent.bind operation refreshed only the original chat from revision6a234cbb4008 to8392278b834a. A subsequent get/history read confirmed the new active snapshot and retained ended prior binding. The first verification assertion incorrectly expected the returned previous snapshot to include its ended timestamp; the persisted history API confirmed it instead, and the retry guard skipped a second bind because the reviewed revision was already active.

The actual original PNG decoded in the chat, and12 historical shell-failure entries were expanded. No model turn was started. The temporary loopback diagnostic port is removed by the final normal-mode restart; frontend/backend health and window readiness are recorded by the local activation log. Existing watcher/badge permission warnings remain. Main has no configured origin; these were local merges only, with no push.
