### loop_lag (base3, host log lines)

174 lines in total; 0 carry syncRunning or syncRecent; 144 have inFlight = 0.

| step | lines | max driftMs | p50 driftMs | lines with syncRunning/syncRecent | max inFlight |
| --- | --- | --- | --- | --- | --- |
| R1 N=1 (#0) | 1 | 235 | 235 | 0 | 0 |
| R1 N=2 (#1) | 1 | 261 | 261 | 0 | 0 |
| R1 N=4 (#2) | 1 | 218 | 218 | 0 | 0 |
| R1 N=8 (#3) | 4 | 885 | 276.5 | 0 | 0 |
| R1 N=16 (#4) | 8 | 1693 | 290.5 | 0 | 0 |
| R1 N=12 (#5) | 9 | 778 | 230 | 0 | 0 |
| R1 N=14 (#6) | 3 | 1413 | 510 | 0 | 0 |
| R1 N=13 (#7) | 7 | 1126 | 283 | 0 | 0 |
| R1 N=13 (#8) | 7 | 1262 | 283 | 0 | 0 |
| R1 N=13 (#9) | 3 | 1206 | 579 | 0 | 0 |
| R2 N=4 (#1) | 1 | 250 | 250 | 0 | 0 |
| R2 N=16 (#2) | 7 | 2089 | 263 | 0 | 14 |
| R3 N=4 (#1) | 2 | 434 | 317.5 | 0 | 0 |
| R3 N=16 (#2) | 17 | 2119 | 438 | 0 | 16 |
| R3 N=10 (#3) | 11 | 1466 | 407 | 0 | 10 |
| R3 N=7 (#4) | 9 | 957 | 306 | 0 | 7 |
| R3 N=8 (#5) | 7 | 928 | 348 | 0 | 1 |
| R3 N=10 (#6) | 10 | 1377 | 402.5 | 0 | 10 |
| R3 N=10 (#7) | 11 | 1491 | 399 | 0 | 10 |
| R4 N=1 (#0) | 1 | 450 | 450 | 0 | 0 |
| R4 N=2 (#1) | 3 | 494 | 326 | 0 | 1 |
| R4 N=4 (#2) | 1 | 295 | 295 | 0 | 0 |
| R4 N=8 (#3) | 6 | 635 | 322 | 0 | 1 |
| R4 N=16 (#4) | 6 | 1799 | 254.5 | 0 | 1 |
| R4 N=12 (#5) | 7 | 836 | 345 | 0 | 1 |
| R4 N=14 (#6) | 7 | 1418 | 231 | 0 | 1 |
| R4 N=13 (#7) | 8 | 1515 | 275.5 | 0 | 1 |
| R4 N=13 (#8) | 10 | 1466 | 325 | 0 | 1 |
| R4 N=13 (#9) | 6 | 1050 | 450 | 0 | 1 |

Top 5 lines by drift:

- R3 N=16: driftMs=2119 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R2 N=16: driftMs=2089 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R4 N=16: driftMs=1799 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R1 N=16: driftMs=1693 inFlight=0 ops=[] syncRunning=null syncRecent=null
- R4 N=13: driftMs=1515 inFlight=0 ops=[] syncRunning=null syncRecent=null

### lease_wait grouped by holder (base3)

| holder | waiter label (most common) | lines | p50 waitedMs | p95 waitedMs | max waitedMs | max holderHeldMs | outcomes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| host.withEnv | host.withEnv | 342 | 5659.5 | 14998.5 | 15012 | 15077 | {"granted":324,"timeout":18} |
| turn.execute | host.withEnv | 35 | 727 | 758.6 | 762 | 849 | {"granted":35} |
| bus (event log) | turn.execute | 1 | 536 | 536 | 536 | 536 | {"granted":1} |

lease_wait per scenario:

| scenario | lines | max waitedMs | p95 waitedMs |
| --- | --- | --- | --- |
| R3 | 37 | 762 | 758.4 |
| R5 | 293 | 15012 | 14943.4 |
| R10 | 48 | 15001 | 15000.6 |

### lease_held (sqlMs vs awaitMs: where the holder spent its time)

- R10 N=20000: label=host.withEnv phase=still_held heldMs=5001 sqlMs=10 awaitMs=4991 waiters=4

### slow_request by op (base3)

| op | lines | p50 ms | max ms | sqlMs max | awaitMs max |
| --- | --- | --- | --- | --- | --- |
| projects.create | 182 | 6159.5 | 15553 | - | - |
| projects.workspaces.create | 44 | 6067 | 15015 | - | - |
| turns.queue.list | 16 | 746.5 | 767 | - | - |
| sessions.delete | 3 | 10143 | 11712 | - | - |

### slow_transaction by label (base3)

| label | lines | p50 ms | max ms | max statements |
| --- | --- | --- | --- | --- |
| host.withEnv | 259 | 586 | 4217 | 8 |

### git_queue (base3)

| step scenario | lane | lines | p50 waitMs | max waitMs | max queued | timedOut |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | snapshot | 11 | 1332 | 2771 | 1 | 0 |
| R3 | snapshot | 3 | 1601 | 1636 | 0 | 0 |
| R4 | snapshot | 11 | 2002 | 3138 | 2 | 0 |

### sql_busy (base3)

0 lines in all steps (SQLite never reported a busy retry).
