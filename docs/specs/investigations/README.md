# Investigations (2026-12-01)

Nine read-only investigations of the code base at `d59f063`, done by separate agents as the evidence base for the consolidation
plan ([../CONSOLIDATION_PLAN.md](../CONSOLIDATION_PLAN.md)). They changed no code. Each reports findings with file and line, options and a
recommendation. Numbers are from that commit; treat line numbers as approximate after later changes.

| # | Report | Question |
|---|---|---|
| 01 | [host assembly](01-host-assembly.md) | Where is a session environment built, by whom, and what would one host assembly need? |
| 02 | [config matrix](02-config-matrix.md) ([csv](02-config-matrix.csv)) | Every setting: where it lives, who reads it, duplicates, dead keys, the settings ladder |
| 03 | [scope and consumer](03-scope-and-consumer.md) | Size, unused code, and a throwaway consumer's friction |
| 04 | [text coupling](04-text-coupling.md) | Logic that depends on parsing text the code itself produces |
| 05 | [big files](05-big-files.md) | Heavy files, hotspots, cycles, coverage, proposed splits |
| 06 | [vector scale](06-vector-scale.md) | Measured cost of the brute-force vector scan and the alternatives |
| 07 | [review readiness](07-review-readiness.md) | A skeptical read of the sessions services: reading order and 26 defects (the reading order is rebuilt for the split code in [../REVIEW_GUIDE.md](../../REVIEW_GUIDE.md)) |
| 08 | [duplication](08-duplication.md) | The same concept implemented more than once, and proven divergences |
| 09 | [public surface](09-public-surface.md) | Package boundaries, deep imports, a restricted `exports` map |
| - | [reasoning adapters](REASONING_ADAPTERS.md) | A model switch broke the session: replaying reasoning across families, the adapters, and the live matrix (2026-12-03) |
