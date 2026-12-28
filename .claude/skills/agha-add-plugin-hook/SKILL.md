---
name: agha-add-plugin-hook
description: Checklist for a plugin that uses hooks, turn tools, plugin events and data through declared capabilities. Use when a plugin registers a hook (observe or gate), contributes per-turn tools, publishes or subscribes to plugin events, or declares `capabilities`, and when you copy the capability sample.
---

# Add a plugin that uses capabilities

Read `docs/PLUGIN_CAPABILITIES.md` and `docs/HOOKS.md` ("Plugin hooks") first. The models to copy are `packages/plugin-capability-sample` (hook, turn tool, events and data together) and `packages/plugin-issue-gate` (a gate that reads `call.lookups`).

## Checklist

1. Capabilities: declare them explicitly. A bundled plugin with a `capabilities` field has exactly that list and nothing implicit (f2). A missing capability gives `capability_denied` and nothing is registered.
2. Observe or gate: use `hooks_observe` for a hook that only watches (it never blocks). Use `hooks_gate` only when the hook must change or block a result (`hooks_gate` also covers observe).
3. Decision: put the decision in a pure function (see `packages/plugin-capability-sample/src/Scrub.ts`). The handler calls it and never throws: catch, return a safe verdict.
4. Hook limits (`docs/HOOKS.md`, "Plugin hooks"): 2 s timeout by default, 5 s at most; 50 matched calls per turn (`maxPluginInvocationsPerTurn`); a breaker after 5 failures in a row; a gate fails closed (an open breaker blocks). Give the gate a narrow matcher (the sample uses `sample_*`) so the budget does not starve it.
5. Secrets: never put a secret, a token or the matched text in `reason`. Say what happened, not what was seen.
6. Lookups: `call.lookups` (`getIssue`, `listIssues`, `getSession`, `getProject`) is read only and needs `hooks_observe` or `hooks_gate`. Do not look for a write path.
7. Turn tools: register with `registerTurnTools` and the `turn_tools` capability. The grant is checked at each call, so a revoke acts in the same turn. A factory that throws or exceeds 2 s offers nothing. Cleanup is bounded at 5 s and runs once.
8. Evidence gate: a change to a tool description or other guarded text needs a benchmark report in `docs/specs/reports/` and a row in `tests/guards/evidence-gate.json` (AGENTS.md, "Evidence gate"). A plugin cannot add the row: a person does.
9. Events: publish only `plugin.<own id>.**` (needs `events_publish`); subscribe with `events_subscribe:<topic>` equal or narrower. Never use the shape of a plugin data wake. Publish after the commit (the transactional bus path). Use `plugin.<id>.changed` for "my state changed".
10. Data: for durable state load the `agha-add-plugin-data` skill.
11. Constants: keep every name, id, event type and capability in one `Names.ts` (`packages/plugin-capability-sample/src/Names.ts`). Never write a wire literal elsewhere.
12. Never-list: a plugin never reaches the never-list in `docs/PLUGIN_CAPABILITIES.md` ("The never-list"): dispatcher internals, approval answers, the permission core, secrets internals, trust and grant stores, `tests/guards/`, terminals, the supervisor. `.claude/skills` is not in `PROTECTED_PATHS` (`docs/HOOKS.md`), so this folder is yours to edit.
13. Register: add the module to `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts`), a row to `apps/agent-harness-api/resources/plugins.desktop.yaml` (a proof row is `enabled: false`) and the workspace dependency and exports to the root `package.json` and the package `package.json` (`./Sample`-style entries). Load the `bundle-safety` skill.
14. Tests: one short table test per rule, in `tests/host/` or `tests/<plugin>/` (see `tests/host/CapabilitySampleHook.test.ts`, `tests/plugin-capability-sample/Pure.test.ts`).
15. Checks: run `bun run test:guards` and `bun run docs:check`. Update the plugin page in `docs/` and `CHANGELOG.md`.
