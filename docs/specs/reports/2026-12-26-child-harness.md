Status: Built. Baseline measured on d469fb5b0 before changing delegate parameter descriptions.

# Per-child harness selection

The scripted delegate benchmark in tests/agent/DelegateReasoning.test.ts sends one grouped entry with an unknown harness through runtime invocation. The original implementation completed 1 of 1 invalid launches and refused 0. The acceptance target is 1 refusal before launch. The existing reasoning matrix passed 31 of 31 cases. Run with bun test --conditions=repo tests/agent/DelegateReasoning.test.ts. This measures tool behavior with fixed inputs and does not measure live model preferences.

After the change, the same invalid launch was refused 1 of 1 times. All 31 prior cases passed. The seven cases in tests/host/DelegateSchema.test.ts also passed with a scripted Codex model list, including rejection of DeepSeek on Codex and acceptance of the same model on the internal harness.
