Status: verified and activated locally on main.

# Chrome sizing and desktop shell evidence

Against integrated commit `72aa79e73bf8afbf104bb54f9f2a79289cf21587`, before adding the repository sizing instruction.

## Benchmark and result

The three chrome slices and subsequent desktop composition were measured in the actual App with Orca browser probes. These are geometry and interaction regression benchmarks, not a claim that instruction wording improves model performance.

| Case | Expected | Observed |
| --- | --- | --- |
| Headers, footers, project selector row, chat toolbar, dock/fallback tabs | 40px rows; 32px controls | Passed in light/dark; the rail's two footer rows total 80px |
| Shared token override | 48px rows; 36px controls | Passed, then restored to 40/32 |
| Real parent/child opened-agent Back header | 40px row; 32px Back control | Passed; Back returned to parent |
| Desktop 1024/1137/1280 | Existing tab headers above rounded bordered bodies; quiet outer seams | Passed; source border is 1px, theme radius-xl; no new sidebar toggles |
| Deferred widths 800/390 | Existing layout and sheet/inline sidebar behavior | Settled rectangles and borders equal the exact combined pre-surface base |
| Rail, pane resize and interaction | 40/160 rail, working resizing, drag, maximize, scrolling and overflow focus | Passed |
| Chat icons | Circle-family chat icons; FolderClosed for Projects | No remaining square-family app UI usages in the worker's repository scan |

Coordinator reviewed the real light desktop screenshot and source owners: shared tokens, chrome row classes, actual inset pane containers and CSS-only desktop breakpoint. Headers belong to their existing route or pane; landing content has no artificial empty header. Dialog bodies, transcript actions and content headings are outside the chrome sizing contract.

## Verification

Worker's final combined checks passed root/app typechecks, production build, 213 focused pure tests, 3 dock redraw tests, 45 focused UI tests, 44 guards and the 58-file docs check. The desktop implementation was verified on top of all three chrome slices, not isolated CSS copies. Its ignored detailed report and screenshots remain at `C:/Users/PC/orca/workspaces/agent-harness/desktop-shell-surfaces/.tmp/desktop-shell/`.

Earlier slices separately passed 61 sidebar UI tests, 136 dock tests and 34 panel UI tests, with actual 40/32 geometry and token overrides. A broad panel UI run was stopped by its stale-output watchdog; focused checks completed. The final desktop worker had no stale step. Known unrelated Webhooks tab-list and landing high-versus-xhigh expectations reproduced on their bases; no full-suite pass is claimed. Native activation is a separate coordinator step.

## Instruction decision

Record the verified common token contract in AGENTS.md so future chrome changes use one size owner. Keep content and popup bodies outside the rule, retain existing navigation controls, and defer tablet/mobile redesign. Update the existing instructions evidence row to this report with the new normalized text hash. No prompt, provider, dependency or runtime protocol changes are needed.

## Coordinator instruction checks

After the instruction and hash update, frozen-lockfile installation, all 44 guards and docs checks passed. The first guard attempt was stopped after a missing workspace dependency error; installing dependencies in the new integration worktree resolved it. A PowerShell hash API unavailable in this shell was replaced with its supported SHA256 implementation before verification. Neither was a stale step. Final source and whitespace review passed; the reviewed code is unchanged from the worker's tested combined head apart from this instruction/evidence documentation.

## Activation

Main fast-forwarded to `c42776b`, then dependencies, copied desktop resources and the backend sidecar rebuilt successfully. Native Tauri development startup completed in about a minute. The Agent Harness window opened (PID 40804); the checkout-owned backend `/healthz` on port 54020 and frontend port 1420 both returned HTTP 200. Existing badge-count permission and Vite file-watcher/config warnings remain. The startup watchdog was released after these health checks; development processes intentionally remain running for user testing. No coordinator command went stale. Nothing was pushed and existing worktrees were retained.
