import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { defaultClient } from "@agent-harness/core";
import type { AiClient } from "@agent-harness/core";

/** Keys in the environment would win over the profile: drop them, so only `profile` can sign a call. */
export function isolateCredentials(profile: string): void {
  for (const name of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK"]) {
    delete process.env[name];
  }
  process.env["AWS_PROFILE"] = profile;
}

/** A catalogue of this run only: one Bedrock provider on one AWS profile. The shipped profile names another one. */
export function bedrockClient(options: { readonly folder: string; readonly profile: string; readonly region: string; readonly offering: string }): AiClient {
  const providers = join(options.folder, "model_providers.yaml");
  writeFileSync(
    providers,
    [
      "providers:",
      "  - id: bedrock-eu",
      "    protocol: bedrock_converse",
      `    connection: { region: ${options.region}, profile: ${options.profile}, attempts: 2, read_timeout: 90 }`,
      "    models:",
      `      - { id: ${options.offering}, lab_model: anthropic/claude-haiku-5-5, key: haiku55, context_length: 1000000, max_prompt_tokens: 1000000, max_completion_tokens: 128000 }`,
      "",
    ].join("\n"),
  );
  return defaultClient({
    AGENT_HARNESS_MODEL_PROVIDERS: providers,
    AGENT_HARNESS_MODEL_LABS: resolve(import.meta.dir, "../..", "config/profiles/pc-aws-sso/model_labs.yaml"),
  });
}
