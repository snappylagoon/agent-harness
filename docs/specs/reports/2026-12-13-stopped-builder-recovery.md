Status: Built and verified at 9c7aefc; local main integration completed, final normal desktop restart follows.

# Stopped builder recovery

Recovered the original issue 2 brief from the local desktop's stored builder messages read-only. It requested attachment rows outside bubbles, right-aligned user and left-aligned assistant files, 48×48 raster thumbnails, existing shadcn Attachment components for documents/unavailable images, and initially collapsed tool errors. Three partially edited files were preserved and completed in an isolated worktree. The original partial patch remains in the coordinator's ignored temporary directory; no user changes were stashed or discarded.

The first violated invariant was an incomplete assistant attachment projection: TurnMessages required `view.attachments`, but transcript conversion and the live reducer did not supply it. The owning reducer now initializes an empty collection, extracts assistant stored-file parts on message append and preserves the existing sequence replay guard. Stored history and live projections agree. Attachment-only user messages omit an empty bubble. The existing preview state machine, authenticated file API, bounded text reads and object URL abort/revoke lifecycle remain owners of loading/image/text/file/unavailable states; row presentation reuses that state and the existing shadcn components and Lucide icons.

All tool rows now start closed, including failed/denied results and later streaming failures. Danger summaries and destructive expanded output remain. Explicit disclosure choices still survive streaming updates. No prompt, provider, agent definition or host behavior changed. Visible file-status strings follow the existing component's English boundary; this is not a new localization migration.

## Verification

Each command ran in the isolated worktree under a progress/deadline runner:

| Command | Result |
| --- | --- |
| `bun install --frozen-lockfile` | Passed, lockfile unchanged |
| `bun test tests/app/MessageAttachments.test.ts` | 5 passed: ordered user references and assistant live/history/replay |
| `bun test tests/app/MessageAttachmentsUi.test.tsx` | 10 passed: outside-bubble rows, alignment, thumbnail class, shadcn documents, missing/unsupported previews, cleanup and edit override |
| `bun test tests/app/ToolPresentationDom.test.tsx` | 8 passed: closed failures, danger output, streaming/user disclosure, independent long output |
| `bun test tests/app/WorkspaceNavigation.test.ts` | 40 passed |
| `bun run --cwd apps/agent-harness-app typecheck` | Passed app/scripts/tests types; one directly constructed TurnView test fixture updated |
| `bun run test:guards` | 45 passed, 51 seconds |
| `bun run app:build` | Passed |
| `bun run docs:check` | Passed before adding this indexed report; rerun below |
| `git diff --check` | Passed |

The requested multi-file DOM invocation encountered the existing shared `releaseDom()` lifecycle: one file unregisters the DOM before the next file runs. Each DOM file passed in its own bounded process. The initial incomplete fixture typecheck was corrected before the final pass. No recovery verification step went stale and no full application suite was run.

Actual desktop validation used a temporary loopback CDP endpoint without exposing credentials. The original stored user image decoded with measured width/height 48.000004 CSS pixels, aligned end and outside the bubble. A historical danger tool row began closed and opened on click. No new model turn, session binding, attachment upload or user-file mutation was made. Advanced preview interactions and native clipboard behavior were outside this recovery.

The reviewed Windows native Browser also opened through the existing dock command owner, navigated to `https://example.com/`, reported native phase `live`, title `Example Domain` and the HTTPS address, with no iframe. Frontend and backend health both returned 200. Native packaged/multi-monitor/OAuth limitations remain as documented in BROWSER.md.

Earlier Browser activation attempts used a background shortcut and then ran into the partial attachment render crash; an owned startup watchdog stopped its first quiet launch. After completing the attachment owner and using bounded target readiness, the actual native navigation and transcript checks passed. Temporary diagnostics are removed on the final normal restart; no push is performed.
