# Files on a phone or tablet (not supported yet)

Context: the app does not run on iOS or Android. The `bash` tool never reports a mobile system today. This page holds the rules for when it does.

- The shell is a sandbox (an app container), not a login shell. Expect few commands: a busybox-like set on Android, none on stock iOS. There is no `node` and no `bun`.
- Do not use the exact-once replace script. Rewrite the whole file with the heredoc. Keep files small. Print the file before and after.
- Paths are inside the app's own container. A path outside it is refused. It is not a missing file.
- Until this page has real commands, stop. Tell the person that file work needs a file tool on this device. Do not copy commands from `linux.md`.

To fill in: the shell and command set of the first mobile build, the container folders, a small-file strategy, and a test on a device.
