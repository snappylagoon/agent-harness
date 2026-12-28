# Account usage and balances

The compact row above the sidebar navigation shows account icons, limits and balances,
without a leading label. Overflow scrolls horizontally with a trackpad, touch or
mouse wheel; vertical wheel input moves the row sideways while it can scroll in
that direction. Horizontal trackpad input stays native, and Ctrl+wheel keeps zoom.
Feathered edges indicate more accounts without adding a scrollbar.
Click it for the **Usage · all accounts** panel. The same panel is on **Models and
usage**, alongside the existing session usage history. Refresh reads the accounts
again; a failed refresh leaves the previous snapshot visible.

The popup has a fixed 40px header using `--chrome-height`, a separately scrolling
account list, and a fixed footer. Footer actions share one row; below 380px of
panel width they stack. Each account has a grip handle: drag it with mouse or touch,
or focus it and use Up/Down, Home or End. The preference is saved locally through
the existing app-state store (`app`, `usage.account-order`) and reused when the
panel opens again. New accounts append; removed accounts and duplicate saved IDs
are discarded. The compact trigger uses the same order, omitting unavailable
accounts. Antigravity shows the Gemini 5-hour limit by default; if it is absent,
it falls back to Gemini 7-day, then the first reported window. Drag previews update both surfaces; cancellation restores both. Changes
made in the standalone Models and usage panel also update the trigger immediately.
One feature-owned reducer lives in the existing query cache, while only settled
orders reach local storage. Reordering does not change provider usage data.

| State | Input | Result |
|---|---|---|
| Idle | Handle pointer down | Dragging, owned by that pointer |
| Dragging | Owning pointer crosses a row | Preview the new order |
| Dragging | Owning pointer released | Save the order and return to idle |
| Dragging | Escape, pointer cancellation or lost capture | Restore the previous order |
| Dragging | Stale pointer input | Ignore |
| Dragging | Refresh removes the dragged account | Cancel and reconcile accounts |
| Idle | Handle arrow/Home/End key | Move within the list and save |

Closing the popup during a drag discards its preview. Refresh failures retain both
the previous snapshot and the saved order; no provider request is made by reordering.

| Account | Source | Display |
|---|---|---|
| Codex | The selected CLI account's `account/rateLimits/read` | Plan, each reported rolling window's percent used and reset time |
| DeepSeek | `DEEPSEEK_API_KEY`, `GET /user/balance` | Remaining balance in every currency returned |
| OpenRouter | `OPENROUTER_API_KEY`, `GET /api/v1/credits` and `/api/v1/key` | Account balance and key spend; if account credits are restricted, key allowance remaining when reported |
| Claude Code | The CLI's claude.ai sign-in, `GET /api/oauth/usage` | Percent used of each reported 5h and 7d window; for a plan with a spend limit, the amount spent of the monthly limit (no reset time is read) |
| Antigravity | The Antigravity account quota | Percent used and reset time of each reported window |
| Grok | No account-usage adapter yet | An explicit unavailable message |

The Codex probe reuses the executable and profile selection used for model
discovery. It starts no thread or model turn and does not read authentication
files itself. API keys stay in the host environment and authorization headers;
the UI receives only the usage snapshot. Set the environment variables before
starting the desktop app. Restart the app after changing them. After updating
this feature, restart `bun run app:desktop` to rebuild the host sidecar too.

Balances are remaining funds; key spend is cumulative spending for that key.
Subscription percentages describe the account's reported rolling windows. These
are distinct from the tokens and cost recorded by this app's session history.
An unavailable source is never represented as a zero balance or zero usage.

`usage.accounts` is a read-only REST method under the existing `usage:read` scope.
The host caches settled snapshots for 60 seconds and joins concurrent requests.
Explicit refresh bypasses a settled cache; it joins an already running probe.
Provider HTTP requests have a 10-second timeout and refuse redirects; the Codex
account process has the existing 20-second discovery timeout and is reaped.
There is no background polling loop. Each row says when its snapshot was checked.

The cache transitions are `empty → loading → ready`; a failed aggregate read
returns to `empty`. Each account independently returns limits, balances, or an
unavailable reason. Missing credentials, unsupported adapters, malformed data and
request failures do not hide other accounts. Raw provider errors and account
identifiers are not sent to the UI.

The implementation lives in `packages/host/src/methods/AccountUsage.ts`,
`packages/harnesses/src/codex/Account.ts` and
`apps/agent-harness-app/src/features/cost/AccountUsage.tsx`. Focused tests cover
parsing, missing versus zero data, restricted OpenRouter keys, cache refresh,
concurrent reads, secret redaction, CLI account modes and UI refresh behavior.
A read-only live check on 2026-12-19 returned valid Codex, DeepSeek and OpenRouter
snapshots; no model turns were started. The demo panel was checked in Orca's
browser at 1097 × 826: the popup fits the viewport and both sidebar footer rows
measure the shared 40px chrome height; the usage button measures 32px.

Provider references: [DeepSeek balance](https://api-docs.deepseek.com/api/get-user-balance/),
[OpenRouter credits](https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits),
[OpenRouter key usage](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key),
[Codex account API](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md).
