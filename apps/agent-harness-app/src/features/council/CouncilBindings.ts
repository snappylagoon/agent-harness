import { BuiltinTool, SKILLS_TOOL } from "@agent-harness/agent/tools/BuiltinNames";
import { canonicalAgentId } from "@agent-harness/client-sdk";
import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { HARNESS_IDS } from "@agent-harness/core/Harnesses";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ISSUE_READ } from "@agent-harness/core/Issues";
import { AI_REASONING_EFFORTS, aiReasoningEffortOf } from "@agent-harness/core/ModelSelection";
import { configureCouncilUiBindings } from "@agent-harness/plugin-council/Ui";

configureCouncilUiBindings({
  BuiltinTool, SKILLS_TOOL, canonicalAgentId, ContextReferenceKind, HARNESS_IDS,
  HARNESS_NAME, ISSUE_READ, AI_REASONING_EFFORTS, aiReasoningEffortOf,
});

export * from "@agent-harness/plugin-council/Ui";
