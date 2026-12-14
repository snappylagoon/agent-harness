Status: Read-only architecture capability inspection completed on 2026-12-14; no browser/backend instantiated.

# Native architecture inspection

Run `python scripts/spikes/playwright-native-architecture-e6dcc44835d0/Inspect.py` from the checkout root. The exact owned PowerShell child has a 20-second outer deadline; CIM queries have five-second operation timeouts, and progress prints per step. The script reads only OS edition/build, selected virtualization indicators, exact system binary presence and the two named system service states. It deliberately omits host identifiers, user files/accounts, environment dumps and credentials.

It does not elevate, query DISM feature state, enable features, install packages/services, launch browsers/VMs, restart anything or exercise existing application sessions. Presence of an executable/service/hypervisor does not establish a runnable backend. Processor indicators read under a running hypervisor do not establish lack of virtualization hardware. Sanitized `CapabilityEvidence.json` is the measured receipt; temporary output stays under `.tmp/playwright-native-architecture-e6dcc44835d0`. No persistent process or isolation resource is created. The report is `docs/specs/reports/2026-12-14-playwright-native-architecture-e6dcc44835d0.md`; shared index/integration belong to the coordinator.
