import { Service } from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";
import type { CouncilRunner } from "./Runner";

declare module "@deepseek-ai/cordis" {
  interface Context {
    councilConversation: CouncilConversation;
  }
}

export class CouncilConversation extends Service {
  constructor(ctx: Context, readonly runner: CouncilRunner) {
    super(ctx, "councilConversation");
  }
}
