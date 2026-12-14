# Automation scripts

The session-owned catalogue saves JavaScript or TypeScript source without executing it. Desktop/local and REST clients use the same SDK methods under `client.automation.scripts`: `create`, `update`, `list`, `get` and `delete`.

Create requires `sessionId`, `name`, `source` and `manifest: { apiVersion: 1, language: "typescript" }` (or `"javascript"`). The caller needs session Run access and the `automation:write` token scope. Each create makes a new script; it has no idempotency key. Source is limited to 262,144 UTF-8 bytes and preserved exactly, including whitespace. Saving does not validate syntax or execute code. Do not embed credentials in source; it is retained as source, not scrubbed or encrypted login state.

An update names `scriptId`, `expectedRevision` and the complete next name/source/manifest. A concurrent change returns a revision conflict. An identical save is a no-op after checking the expected revision. `get({ scriptId, revision })` reads a historical revision. `list({ sessionId, limit, cursor })` returns active summaries without source, up to 200 per page. Reading requires View access and `automation:read`.

Delete requires session Admin access, `automation:write` and the current expected revision. It tombstones the catalogue entry; historical source remains stored and authorized explicit historical reads remain available. Repeating the same successful delete is safe. Parent-session deletion removes catalogue access. Feature-specific retention/purge and total catalogue quotas are not implemented yet.

Catalogue changes publish a committed session-scoped event containing only script identity, revision and state. Source and credentials are not event payloads. Generic configuration history APIs cannot read automation source; the catalogue remains its access owner.

## Authoring in the app

Open a session's ellipsis menu and choose **Automation scripts**. The session catalogue opens in a feature-owned modal above the responsive shell, so resizing or reparenting a session row keeps the open editor and draft intact; it adds no shell rail button. Short windows scroll the popup when its workspace and chrome cannot fit, and narrow chrome rows scroll horizontally to keep controls reachable. Choose **New script**, enter a name/language/source, and choose **Save source**. The plain text editor preserves untouched CRLF, mixed line endings and Unicode bytes across metadata changes and source edits. It shows the UTF-8 byte limit and the saved revision's source hash. Keep credentials outside source.

Select a saved script to edit its current revision. Enter a revision number and choose **View revision** for read-only history; **Edit current** returns to the current source. Save or discard a dirty draft before switching scripts or closing. A remote edit never replaces an unsaved draft: a stale save shows a revision conflict and keeps the text visible for copying before an explicit reload discards it. Delete asks for confirmation and sends the expected revision through the same session Admin/scope checks as the API; a refusal leaves the source intact. Other clients' committed changes refresh the catalogue through the shared event/query invalidation owner. Drafts are held only while this editor is mounted.

There is no Run action. The editor explicitly reports that execution is unavailable. The demo backend supports the same authoring methods and immutable revision/history behavior, using synthetic in-memory data.

## Execution status

Managed Playwright execution is unavailable. The server-only executor package validates requests and returns an isolation-unavailable refusal; installing a test bundle cannot enable it. It is not a browser automation tool or a working run engine. The [S0 evidence](specs/reports/2026-12-13-playwright-runtime-s0.md) records why Windows sandboxed Chromium startup and the available Linux containment prerequisites did not pass. The Windows startup probe hit its bounded deadline and its owned process tree was reaped.

The immutable catalogue and its source editor are implemented independently of that gate. Agent catalogue tools, durable executions, run artifacts and reusable authentication state remain later slices. The existing [native Browser](BROWSER.md) and its app testing fixtures remain separate; no production shell CDP endpoint or personal browser profile is used for managed execution.
