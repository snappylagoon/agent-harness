Status: Native handles-mode differential completed on 2026-12-14; no browser startup success.

# Task 339414578e92 native Chromium bootstrap controls

This task builds on runtime-owner commit `596d5fd` without editing its files. The fixed `Station.cjs` native control follows that owner's copied-DACL operation. Its NULL-name station call can reopen a logon-session object; it does not attest creation of a fresh empty station. It closes returned handles immediately and never selects that station, opens its desktops/windows, changes an existing ACL, launches a browser, runs input source, reads credentials or uses CDP.

Reproduce serially from the checkout root:

```powershell
python scripts/spikes/playwright-native-startup-339414578e92/Bootstrap.py
python scripts/spikes/playwright-native-startup-339414578e92/BootstrapMxc.py
python scripts/spikes/playwright-native-startup-339414578e92/Run.py
python scripts/spikes/playwright-native-startup-339414578e92/Sources.py
```

Bootstrap files preserve the existing explicit hashed fixture installation checks while selecting this task's unique `.tmp/playwright-native-startup-339414578e92/{runtime,sdk}` destinations. They install no lifecycle scripts or global dependency. SDK DLL hash and Microsoft Authenticode must pass. `Run.py` first proves the native calls succeed on the host. It then tests only `handles` UI isolation, twice, with desktop-system-control false/true; no input is admitted under these diagnostic policies. Public SDK probe must select `base-container` without warning, error or DACL augmentation; filesystem/runtime grants, default-deny network, external UI-handle block, clipboard/input/settings denies and environment allowlist remain explicit.

The SDK retains the native children, waits their actual exit and disposes each owner. They create no descendant processes. A process deadline of 10 seconds, outer runner deadline of 30 seconds, five-second outer stop wait, two-second heartbeat and 32 KiB stream ceiling bound the fixed native experiment. The observed complete run took 3.0 seconds; it did not go stale. All returned station handles on the host were closed; failed native calls inside MXC returned no handle. Closing a returned handle does not prove destruction of a newly created station. Both isolated children exited zero with no SDK warnings and denied the outside synthetic read.

`DifferentialEvidence.json`, `PackageEvidence.json` and `SourceEvidence.json` contain sanitized measurements and provenance. Downloaded code/binaries and logs are ignored under the task root. After evidence collection the runtime, SDK and scratch directories were deleted, after verifying the exact resolved target root and zero task-owned `node.exe`/`wxc-exec.exe` processes. Sources and receipts stay local; no AppContainer profile, service, VM, listener, global ACL or firewall change was created. Root coordinator owns report indexing and whole-feature integration.
