# Workspaces tab: external worktree rows, geometry proof

Status: built and run (2026-12-16). Step ws3 of `docs/specs/2026-12-16-workspaces-naming-and-detection.md`. The external-row checks pass at 280, 360 and 720 px. The script exits 1 on this run because of five older composer-chip checks at 280 px (see "Other failures"); they do not concern the external rows.

## What was run

The app ran on the demo backend, seeded by `?demo&seed=task-folders`. The seed makes the external worktree `external-hotfix` (`src/demo/TaskFolderSeed.ts`); the demo backend returns it under `external` and not as a managed workspace. The browser was headless Microsoft Edge, driven by playwright-core. The window was 1400 x 900.

```
AGENT_HARNESS_DEV_PORT=14893 bun run --cwd apps/agent-harness-app dev      (background, with a log)
bun scripts/TaskFolderGeometry.ts --url http://localhost:14893 --shots <folder>
bun test tests/scripts/TaskFolderGeometry.test.ts
```

The new step sets the width of the Workspaces tab panel (the right sidebar width) to 280, 360 and 720 px. It then measures each row of `ul[aria-label='Other worktrees']`. A row passes when its height equals `--chrome-height`, `scrollWidth - clientWidth` is at most 1, it holds no button, and the `external` badge is a child of the row. The script also had stale selectors from before the rename (`Task folders`, `New task folder`, `Remove task folder ...`, `Task folder name`); they now use the Workspaces names.

## Numbers (tokens: `--chrome-height` 40, `--chrome-control-height` 32)

Copied from the output of the run:

```
external rows w=280: panel=280 rows=1
external row web-repo w=280   h=40 (want 40) overflow=0 buttons=0 badge-inside=true OK
external rows w=360: panel=360 rows=1
external row web-repo w=360   h=40 (want 40) overflow=0 buttons=0 badge-inside=true OK
external rows w=720: panel=720 rows=1
external row web-repo w=720   h=40 (want 40) overflow=0 buttons=0 badge-inside=true OK
```

The managed rows of the same tab also kept their sizes (row 40, remove button 32, toolbar 40, New workspace button 32).

## Screenshots

- `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/shots/a2-external-280.png`
- `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/shots/a2-external-360.png`
- `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/shots/a2-external-720.png`

## Other failures in the same run (not external rows)

The composer chip footer row overflows at a chat column width of 280 px: draft 10 px, project_root, folder, read_only and missing 38 px each. The script prints `task folder geometry: 5 failing`. These checks are older than this step. This step did not look into the cause.

## Not covered

One external row only (the seed makes one). Detached, locked and prunable badges are not measured here.
