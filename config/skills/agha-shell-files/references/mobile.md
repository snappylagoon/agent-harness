# Files on a phone or tablet (not supported yet)

The app does not run on iOS or Android, so the `bash` tool never reports a mobile system today. This page is the place the mobile rules go when it does, and it says what is expected so the rest of the skill does not guess.

- The shell there is a sandbox (an app container), not a login shell: expect a small set of commands (a busybox-like set on Android, none on stock iOS), no `node` and no `bun`.
- With no `node` or `bun`, use no exact-once replace script: rewrite the whole file with the heredoc, keep files small, and print the file before and after.
- Paths are inside the app's own container; a path outside it is refused, not a missing file.
- Until this page has real commands, stop and tell the person that file work needs a file tool on this device. Do not copy commands from `linux.md`.

To fill in: the shell and the command set of the first mobile build, the container folders, a small-file strategy, and a test on a device.
