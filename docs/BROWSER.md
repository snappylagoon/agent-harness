# Browser panes

The Windows desktop app opens ordinary HTTP and HTTPS websites in a native Wry/WebView2 child surface. Rendering uses Microsoft's Chromium-based WebView2 runtime. Brave Search is the default search service; the app does not embed Brave's executable, profile, extensions or Shields.

## Open and navigate

Choose **Open browser pane** in the command palette, use Ctrl+Alt+B, or choose Browser from the workspace's pane menu. Browser panes belong to the current Chats or project workspace and save their current address in the layout.

The address field accepts full HTTP(S) addresses, bare domains, local development ports and search text. Bare domains use HTTPS; `localhost:3000`, `3000` and `:3000` use local HTTP. Browser settings switches between Brave Search and Google for the current workspace.

Back, Forward, Reload and Stop use the native page history and loading state, including page-driven navigation. The toolbar follows the native title and favicon. Ordinary user-initiated links that request another window open a scoped browser tab. Scripted popup/OAuth windows and external application protocols are blocked. **Open externally** remains available.

Ctrl+L selects the address field. Ctrl+B and Ctrl+K reach the existing sidebar and palette owners when native content has focus; configured dock shortcuts retain their existing routing. Chrome uses the shared 40px row and 32px control tokens. App overlays hide intersecting native surfaces after acknowledgement and restore them when the overlay ends; the web page keeps running while hidden.

Native content and its scrollbar are clipped to the owning main surface's inner border curve, including its rounded bottom corners. The measured border/radius tokens, resize and pixel ratio drive the Windows child-window region; CSS overflow alone cannot clip a native window. Pointer focus waits for the current visible allocation to be acknowledged and all covering overlays to release. Clicking an occluded placeholder therefore does not produce a hidden-browser focus error; genuine current focus failures remain visible.

## Storage, files and permissions

Cookies, login state, local storage and IndexedDB persist in an app-owned profile for each workspace scope. Browser panes in one scope share that profile; other scopes and the main app remain separate. Profiles live under the app data directory in `browser-profiles/v1/`, with an encoded scope directory. Existing Brave or other browser profiles are not reused. Profile management and private mode are not built.

Website uploads use the native file chooser. Downloads require the trusted app's **Save download?** confirmation and Save As picker. Each pane permits one pending permission/download decision and one active transfer, with status and cancellation. Decisions expire after 60 seconds and are rejected after a navigation or instance change. Supported website permissions use **Allow once**; permissions are not saved as permanent grants.

Browser uploads and downloads are website operations. They do not automatically become harness session attachments or model input. Attach a file in the composer to include it in a message; see [FILES.md](FILES.md).

## Runtime and isolation

The native adapter is available only in the trusted Windows Tauri shell. Plain web clients, unsupported platforms and sidecar-served self-edit UI use the existing local-preview capability. **Use local preview** is also available after a native failure. The fallback retains its loopback-only iframe and framing checks; `LocalUrl` and `candidate_view` are unchanged.

Remote content has no Tauri bridge, initialization script, host object, app token, shell storage or command bus. Native controls use one private trusted-shell channel. Protected app/API pages and scripts are excluded, TLS errors fail closed, and the API's existing Origin/authentication checks remain authoritative. Unauthenticated local-network reachability remains possible; the boundary protects app authority rather than providing a complete network sandbox. See the [authority evidence](specs/reports/2026-12-13-full-browser-g1b-authority.md).

A renderer failure disposes its surface and offers **Retry browser**. Scope changes, hidden panes, layout changes, shell teardown and backend endpoint changes reconcile native ownership; stale instance/navigation/geometry events cannot restore a retired surface.

## Verification and limits

### Agent control of a visible page

The typed browser automation slice lets an authorized session agent open a fresh visible automation-owned pane, navigate, read bounded role/name snapshots, use fresh element references for basic text insertion/clicks, capture a viewport PNG and close the page. It uses a fresh profile instead of attaching to your ordinary workspace browser or login state. A person-issued session origin/capture grant and a live retained native controller are required. The model cannot select controller identities, profiles, native endpoints, arbitrary selectors or JavaScript. Page text is untrusted data; uncertain input is not automatically replayed.

Session Admins can issue and revoke that consent in the session's **Automation scripts → Browser consent** tab. Review exact public origins and expiry; viewport screenshots need their own unchecked-by-default permission. Revocation blocks new admission, while work already in progress may still take effect and cleanup may remain pending. A changed native controller requires fresh consent. Unavailable native control keeps approval disabled; the consent dialog does not install or activate a runtime. See [the consent API and UI contract](AUTOMATION.md#person-issued-consent).

**Skill for agents.** The built-in skill `browser-requests` (`config/skills/browser-requests/SKILL.md`, embedded by `skills-internal`, so every engine that mounts it lists it) teaches the loop: consent first (exact public origins; screenshots need their own permission; a missing consent or a login wall means stop and ask the person, never guess credentials), bounded snapshots, fresh element references after each navigation, a research workflow (search, open two or three results, read, cite URLs) and a posting workflow that asks the person before any irreversible submit. The shipped agent `web-researcher` (`config/agents/web-researcher.agent.yaml`) names the skill and sets no tool list, so it is offered the `browser_*` tools; the shipped orchestrator's fixed tool list names none of them. The same skill text serves both screens: in **/chat** pick `web-researcher` for the session in the composer's agent selector, in **/projects** start the session with it the same way (a session made with `project` and `agent: web-researcher`); the skill is a registry skill, never copied per screen. `tests/host/BrowserSkill.test.ts` checks the skill loads, is in the registry and is offered to a bound chat session and a bound project session. The text is model-facing but not one of the guarded rows of `tests/guards/evidence-gate.json` (system prompt, orchestrator and repository instructions, tool descriptions, notes); changing a tool description or the orchestrator still needs a benchmark report first.

The [actual DeepSeek v2 verification](specs/reports/2026-12-14-visible-deepseek-v2-verification.md) records 19 configured model calls and 20 tool calls through the same served Host and actual selected Chat. Fifteen native actions include a distinct same-URL navigation from page epoch 1 to 2, actual FAIL-to-PASS correction, a real PNG and close. The Host's final post-drain evidence has all four custody counts zero; the retained parent confirms exact browser collection/profile cleanup and both stopped jobs. The earlier v1 failed the separate-navigation criterion and stays failed.

That genuine model run used the Windows debug selector. The fixed ordinary Windows local build now loads its reviewed bundled bootstrap-only controller/engine without a selector; the [normal local release report](specs/reports/2026-12-14-normal-browser-release.md) separately records production startup/quit/reopen and an ordinary person consent/native capture journey driven by a synthetic test adapter. Missing or changed artifacts still refuse startup. These controls use synthetic DOM events, do not provide trusted user activation, refuse password/file input, and insert text at the field's selection instead of clearing it. The model inspected the capture manifest; no model pixel-vision claim is made. Managed arbitrary Playwright source execution remains unavailable. See [AUTOMATION.md](AUTOMATION.md) for SDK/capture access, authority and cleanup contracts. The local build/run commands are in [Compiled build](COMPILED_BUILD.md#windows-local-managed-resources). Installer/signing and deployment into the running user app are separate coordinator gates; the acceptance fixture is not a production entry.

Native fixtures verified authority isolation, real geometry and occlusion, scope persistence, basic navigation/transfers/permissions, TLS/crash/expiry handling and real App/dock/fallback integration. The [implementation report](specs/reports/2026-12-13-full-browser-native-implementation.md) records commands, artifacts and boundaries.

Packaged clean install/update and missing-runtime bootstrap, physical multi-monitor/tray testing, real-account/opener-preserving OAuth, advanced media/DRM, extensions, release devtools UI and cross-platform parity remain unverified or deferred. Downloads have no background/resume/history manager. No full-browser parity claim is made.
