# Code review workflow

1. Establish the base and review scope. Read the diff and relevant surrounding files.
2. Trace the normal entry point through changed behavior. Check compatibility, error handling, state transitions, and regression coverage where they apply.
3. Report discrete findings in severity order. Give a file path and line, the condition that triggers the problem, its effect, and the smallest correction.
4. When you find no issues, state the reviewed scope and any verification gaps. Report test results only when you saw them.
