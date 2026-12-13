import {
  defaultClient,
  providerModelAddress,
  enabledProviderModels,
  loadModelFiles,
  isAiCallError,
  aiMessageText,
} from "@agent-harness/core";

// Call every enabled chat model of the catalogue files (config/model_labs.yaml and config/model_providers.yaml, or the files
// AGENT_HARNESS_MODEL_LABS and AGENT_HARNESS_MODEL_PROVIDERS name) once, and say which this account can use. An embedding model
// is embedded once instead (the model's output modality decides).
//   AWS_PROFILE=root-dev bun examples/ProbeModels.ts
if (import.meta.main) {
  process.env["AWS_REGION"] ??= "eu-west-1";
  const files = loadModelFiles();
  const offerings = enabledProviderModels(files).filter((model) => model.key !== undefined);
  console.log(`catalogue: ${files.labsPath ?? "none"} + ${files.providersPath ?? "none"} (${offerings.length} keyed models)`);
  const client = defaultClient();
  const rows = await Promise.all(
    offerings.map(async (model) => {
      const row = { key: model.key as string };
      const address = providerModelAddress(model);
      const started = Date.now();
      try {
        const resolved = await client.resolve(address);
        if (isAiCallError(resolved)) {
          return `✘ ${row.key.padEnd(11)} ${address}
    ${resolved.kind}/${resolved.code}: ${resolved.message.slice(0, 170)}`;
        }
        if (resolved.capabilities.output.modalities.has("embeddings")) {
          const embedded = await client.embed(address, "pong");
          const ms = Date.now() - started;
          return isAiCallError(embedded)
            ? `✘ ${row.key.padEnd(11)} ${address}
    ${embedded.kind}/${embedded.code}: ${embedded.message.slice(0, 170)}`
            : `✔ ${row.key.padEnd(11)} ${address}  ${ms} ms  embedding`;
        }
        const result = await client.text(address, "Reply with exactly the word: pong", { maxOutputTokens: 200, stream: false });
        const ms = Date.now() - started;
        if (isAiCallError(result)) {
          return `✘ ${row.key.padEnd(11)} ${address}\n    ${result.kind}/${result.code}: ${result.message.slice(0, 170)}`;
        }
        return `✔ ${row.key.padEnd(11)} ${address}  ${ms} ms  "${aiMessageText(result.message).trim().slice(0, 30)}"  tokens in/out ${result.usage.inputTokens}/${result.usage.outputTokens}`;
      } catch (error) {
        return `✘ ${row.key.padEnd(11)} ${address}\n    threw: ${error instanceof Error ? error.message.slice(0, 170) : String(error)}`;
      }
    }),
  );
  console.log(rows.join("\n"));
}
