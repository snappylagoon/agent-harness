Throwaway spike (plan step 4). Run: `BUN_EXE=<bun.exe path> powershell -File job.ps1 -Limit 8192 -Kill job|taskkill -Mode detached|attached|breakaway|ffi-plain|launcher`
and `bun mcp-hold.ts quick|timeout` (DOWN_MS=75000). Every process self-exits within 40 s; the harness kills only its own pids.
