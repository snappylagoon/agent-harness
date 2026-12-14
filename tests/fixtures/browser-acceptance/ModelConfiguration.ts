import { z } from "zod";
import { constants } from "node:fs";
import { lstat, open, realpath, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve as pathResolve } from "node:path";
import { createHash } from "node:crypto";
import { AiReasoningEffort, parseModelFiles, resolve } from "@agent-harness/core";
import { ACCEPTANCE_PROFILE as P } from "./Profile";
import { AcceptanceFailure, AcceptanceFailureCode } from "./Setup";

export const AcceptanceConfigurationSchema = z.strictObject({
  version: z.literal(1), model: z.literal(P.model), provider_id: z.literal(P.providerId), credential_ref: z.literal(P.reference),
  context_length: z.number().int().positive().max(P.contextCeiling), max_completion_tokens: z.number().int().positive().max(P.completionCeiling), max_output_tokens: z.number().int().positive().max(P.outputCeiling),
}).refine(value => value.max_output_tokens <= value.max_completion_tokens && value.max_completion_tokens <= value.context_length);
export type AcceptanceConfiguration = z.infer<typeof AcceptanceConfigurationSchema>;
const invalid = (): never => { throw new AcceptanceFailure(AcceptanceFailureCode.ConfigurationRefused); };
const connection = z.strictObject({ base_url: z.literal(P.connection.base_url), dialect: z.literal(P.connection.dialect), max_tokens_field: z.literal(P.connection.max_tokens_field), attempts: z.literal(1), read_timeout: z.literal(60) });
/** Projects the configured offering only. No secret resolution, provider discovery, I/O or retained raw YAML. */
export function captureAcceptanceConfiguration(labs: string, providers: string): AcceptanceConfiguration {
  try {
    if (Buffer.byteLength(labs) > 65536 || Buffer.byteLength(providers) > 65536) return invalid();
    const files = parseModelFiles({ text: labs, source: "acceptance_reference_labs" }, { text: providers, source: "acceptance_reference_providers" });
    const provider = files.providers.find(value => value.id === P.providerId);
    const offering = files.providerModels.find(value => value.providerId === P.providerId && value.id === P.wireId);
    const card = files.labModels.find(value => value.id === P.labModelId);
    if (!provider?.enabled || provider.protocol !== P.protocol || provider.credentialRef !== P.reference || !offering?.enabled || offering.labModelId !== P.labModelId || !card || !connection.safeParse(provider.connection).success) return invalid();
    const selected = resolve(provider, offering, card);
    if (!selected.capabilities.input.parameters.has("tools") || !selected.capabilities.input.parameters.has("tool_choice") || !selected.capabilities.input.modalities.has("text") || !selected.capabilities.input.modalities.has("image") || !selected.capabilities.output.modalities.has("text") || selected.defaults.reasoning !== AiReasoningEffort.Off) return invalid();
    return AcceptanceConfigurationSchema.parse({ version: 1, model: P.model, provider_id: P.providerId, credential_ref: P.reference, context_length: selected.capabilities.input.maxTokens, max_completion_tokens: selected.capabilities.output.maxTokens, max_output_tokens: selected.defaults.maxOutputTokens });
  } catch { return invalid(); }
}
/** Canonical JSON also refuses duplicate keys/hidden discarded literals, not just parsed unknown fields. */
export function parseAcceptanceConfiguration(text: string): AcceptanceConfiguration {
  try { if (Buffer.byteLength(text) > 4096) return invalid(); const result = AcceptanceConfigurationSchema.parse(JSON.parse(text)); if (JSON.stringify(result) !== text.trim()) return invalid(); return result; } catch { return invalid(); }
}
const samePath = (a: string, b: string) => process.platform === "win32" ? pathResolve(a).toLowerCase() === pathResolve(b).toLowerCase() : pathResolve(a) === pathResolve(b);
type Identity = { dev: bigint; ino: bigint; birthtimeNs: bigint };
const sameIdentity = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
async function ancestors(directory: string) {
  const result: { path: string; identity: Identity }[] = [];
  for (let path = pathResolve(directory);;) { const value = await lstat(path, { bigint: true }); if (!value.isDirectory() || value.isSymbolicLink() || !samePath(await realpath(path), path)) return invalid(); result.push({ path, identity: value }); const parent = dirname(path); if (parent === path) return result; path = parent; }
}
/** Native parent additionally retains all Windows file/reparse identities and pins the exact artifact digest. */
export async function readAcceptanceConfiguration(path: string, directory: string) {
  if (!samePath(path, pathResolve(directory, "configuration.json"))) return invalid();
  try {
    const parents = await ancestors(directory), before = await lstat(path, { bigint: true });
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size < 1n || before.size > 4096n || !samePath(await realpath(path), path)) return invalid();
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await file.stat({ bigint: true }); if (!sameIdentity(before, opened)) return invalid();
      const bytes = Buffer.alloc(4096); let length = 0;
      while (length < bytes.length) { const result = await file.read(bytes, length, bytes.length - length, length); if (result.bytesRead === 0) break; length += result.bytesRead; }
      const after = await file.stat({ bigint: true }), named = await lstat(path, { bigint: true });
      if (length !== Number(before.size) || !sameIdentity(opened, after) || !sameIdentity(after, named) || named.isSymbolicLink() || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) return invalid();
      const currentParents = await ancestors(directory); if (parents.length !== currentParents.length || parents.some((value, index) => !sameIdentity(value.identity, currentParents[index]!.identity))) return invalid();
      const data = bytes.subarray(0, length), configuration = parseAcceptanceConfiguration(new TextDecoder("utf-8", { fatal: true }).decode(data));
      return { configuration, sha256: createHash("sha256").update(data).digest("hex") };
    } finally { await file.close(); }
  } catch { return invalid(); }
}
/** Fixed files feed the existing Catalogue/Openai owners; no caller module, endpoint or user layer is installed. */
export async function materializeAcceptanceConfiguration(directory: string, capture: AcceptanceConfiguration) {
  const value = AcceptanceConfigurationSchema.parse(capture), root = pathResolve(directory, "captured_model_catalogue"); await mkdir(root, { mode: 0o700 });
  const labs = { labs: [{ id: P.providerId, name: "DeepSeek", models: [{ id: P.wireId, name: P.wireId, context_length: value.context_length, architecture: { input_modalities: ["text", "image"], output_modalities: ["text"], tokenizer: "DeepSeek" }, top_provider: { max_completion_tokens: value.max_completion_tokens }, supported_parameters: ["max_tokens", "stop", "tools", "tool_choice", "response_format", "reasoning"], reasoning: { mandatory: false, default_enabled: true, default_effort: "high", supported_efforts: ["none", "low", "high", "max"] } }] }] };
  const providers = { providers: [{ id: P.providerId, protocol: P.protocol, connection: P.connection, credential_ref: P.reference, model_defaults: { overrides: { defaults: { max_output_tokens: value.max_output_tokens, reasoning: "none" } } }, models: [{ id: P.wireId, lab_model: P.labModelId, key: P.key }] }] };
  const paths = { labs: pathResolve(root, "model_labs.yaml"), providers: pathResolve(root, "model_providers.yaml"), user: pathResolve(root, "absent-models.user.yaml") };
  await writeFile(paths.labs, JSON.stringify(labs), { flag: "wx", mode: 0o600 }); await writeFile(paths.providers, JSON.stringify(providers), { flag: "wx", mode: 0o600 });
  return paths;
}
