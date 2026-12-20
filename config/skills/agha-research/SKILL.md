---
name: agha-research
description: Answers questions from cited workspace and public sources.
when_to_use: Use for source-backed questions, document comparisons, ownership lookups, and fact checks.
loading: on_demand
allowed-tools: [bash, file_read]
---
Start with the question and its scope. Find the smallest set of sources that can answer it. Read the relevant passages before drawing conclusions.

| Need | Reference |
| --- | --- |
| Evidence, inference, or conflict between sources | `references/glossary.md` |
| Find sources, compare claims, and cite the answer | `references/workflow.md` |

Read the relevant reference with `skills` op `file`. Use workspace reads first when the question concerns the repository. Load `browser-requests` for public web research and follow its consent rules. Cite file locations or URLs, separate evidence from inference, and say what remains uncertain. Keep a research-only task read-only.
