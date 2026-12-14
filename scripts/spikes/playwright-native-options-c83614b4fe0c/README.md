Status: Negative token controls and upstream compatibility investigation completed on 2026-12-14; no successful isolated browser claim.

# Native Windows alternative controls (task c83614b4fe0c)

Run from the checkout root on Windows, serially:

```powershell
python scripts/spikes/playwright-native-options-c83614b4fe0c/Run.py
python scripts/spikes/playwright-native-options-c83614b4fe0c/EnvironmentProbe.py
python scripts/spikes/playwright-native-options-c83614b4fe0c/Sources.py
```

These commands have internal deadlines: 20 seconds for the token control child, two seconds for listener cleanup, one second per native nonblocking socket readiness wait, 15 seconds per source request, and 120 seconds for source collection. The measured commands finish in under six seconds. Source collection prints per-file progress; all receipts and downloaded source stay under the single ignored `.tmp/playwright-native-options-c83614b4fe0c` root. No browser, AppContainer profile, ACL, firewall rule, service or VM is created.

`Run.py` creates one unique synthetic fixture folder and one loopback listener. It starts an exact owned PowerShell child with an environment allowlist and no profile; `subprocess.run` retains its native process handle, waits for exit and uses that handle on timeout. No PID-based process lookup or tree kill occurs. `TokenControls.cs` creates restricted tokens, verifies their integrity SID and AppContainer flag, impersonates only the synchronous probe thread, and always restores that thread before releasing its token handles. It does not execute attacker code or start children while impersonating. The file write check only opens the existing canary for write and never changes its contents. The returned receipt and listener markers must agree; the fixture folder and listener are removed before success. There is no process-launch, descendant-token or Chromium proof in this control.

All three modes deliberately lack a strong read-and-write restricting SID. They demonstrate that stripping privileges, lowering integrity, or using `WRITE_RESTRICTED` cannot be advertised as the planned OS boundary. The runtime owner's separate strict restricting-SID/private-desktop candidate is a different experiment.

`EnvironmentProbe.py` loads only the system `processmodel.dll`, resolves two documented experimental exports and releases its reference. It never invokes either launch API. Availability does not imply compatibility or production support.

`Sources.py` downloads bounded upstream files from the exact Chromium tag `160.0.8195.19`, including its vendored Crashpad source, and records hashes. It does not fetch/build Chromium, Node, browser binaries, user state or credentials. The report is `docs/specs/reports/2026-12-14-playwright-native-options-c83614b4fe0c.md`; the root coordinator owns shared documentation indexes and feature integration.
