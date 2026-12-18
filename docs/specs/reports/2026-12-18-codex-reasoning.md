Status: Built directly on dev, 18 December 2026. Focused offline regressions and installed CLI metadata/schema inspection passed; no new native-window or paid-turn proof was run.

# Codex reasoning: root cause and patch

The screenshot's “Reasoning levels unknown” came from three incomplete integration boundaries:

1. `codex/Account.ts` discarded `supportedReasoningEfforts` and `defaultReasoningEffort` from `model/list`. The harness model view and wire schema also lacked those fields.
2. `chat/Models.ts` hard-coded every harness model to unknown reasoning, and switching harnesses cleared the saved reasoning label.
3. `CodexAppServerHarness` sent no `effort` in `turn/start`, so merely exposing a slider would still leave the CLI default active.

Discovery now retains optional reasoning metadata, normalizes `none` to the shared `off` vocabulary, and preserves missing/malformed metadata as unknown. The model cache, REST schema and generated contracts carry it to the picker. Codex's native list and default are used directly; existing default-loop local reasoning presentation is preserved. Native Max is retained as Max rather than normalized to xHigh. Choosing a harness/model retains a compatible effort or selects the advertised default. The existing session label and turn-settings path persists and sends that choice.

For an explicit account reasoning request, the harness checks the selected model's current advertised capabilities using the same bounded discovery process and existing effort adapter. The accepted native value is sent as `turn/start.effort`; `off` maps to `none`. An unset effort omits the field. A choice that cannot be adapted to advertised capabilities is refused; unsupported Off never silently enables reasoning. Existing gateway routing remains separate.

The installed CLI 0.177.4 advertised nine models, with per-model defaults. Its current catalogue includes Max, Ultra and Persistent on some models. Its generated `ReasoningEffort` schema is a string. The shared engine vocabulary now accepts the observed Ultra/Persistent values, and the native UI preserves them. Future unknown values remain in discovery metadata but are not claimed selectable by this engine version.

The [official app-server contract](https://learn.chatgpt.com/docs/app-server) documents reasoning metadata on `model/list` and the `effort` override on `turn/start`.

Regression coverage includes discovery normalization, missing/malformed metadata, cache/view and REST serialization, native defaults and exact levels, rejection of unadvertised choices, effort forwarding (including off, Max, Ultra, Persistent and legacy adaptation), omission when unset, and a composer slider change persisted to session labels. The focused selector UI run passed eight cases; the final core/harness/host/selector regression run passed 88 cases. Harness package typechecking passed. The app typecheck remains blocked by the unchanged readonly receipt-array mismatch in `features/computer/Automation.ts:74`. No command went stale.
