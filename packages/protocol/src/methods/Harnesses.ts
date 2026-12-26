import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id, IsoInstant } from "../wire/Primitives";
import { HARNESS_AVAILABILITIES, HARNESS_IDS, HARNESS_MODEL_SOURCES } from "../wire/Harnesses";


const str = z.string();

export const HarnessStatus = z.object({
  harness_id: z.enum(HARNESS_IDS),
  name: str.meta({ description: "The display name, for example Claude Code" }),
  state: z.enum(HARNESS_AVAILABILITIES).meta({ description: "missing, outdated, signed_out, ready or unsupported_version" }),
  version: str.nullable().meta({ description: "The version the probe found; null when none ran (missing)" }),
  minimum_version: str.meta({ description: "The oldest version the binding works with" }),
  recorded_version: str.meta({ description: "The newest version known to work (a placeholder for a harness never run against a real login)" }),
  install_hint: str.meta({ description: "How to install the CLI, for display" }),
  install_command: str.meta({ description: "The CLI install command as one line, or empty when installed via a web guide (the Install button runs it in a terminal)" }),
  login_command: str.meta({ description: "The sign-in command as one line, for display (the Sign in button runs it in a terminal)" }),
  docs_url: str,
  can_start: z.boolean().meta({ description: "True when `state` is ready" }),
  can_sign_in: z.boolean().meta({ description: "True when `state` is signed_out" }),
  can_install: z.boolean().meta({ description: "True when `state` is missing or outdated" }),
  probe_id: z.number().int().min(0).meta({ description: "The id of the newest probe applied to this harness; it grows on every probe (0 before any)" }),
  probed_at: str.nullable().meta({ description: "When the newest probe ran (ISO 8601); null before any probe" }),
});

export const HarnessesStatusResult = z.object({ harnesses: z.array(HarnessStatus) });

export const HarnessSignInResult = z.object({
  harness_id: z.enum(HARNESS_IDS),
  terminal_id: Id.meta({ description: "The terminal that runs the login (the app shows it with `terminals.attach`)" }),
  command: str.meta({ description: "The login command line the terminal runs, for display" }),
});

const HarnessTokenLimit = z.object({
  value: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  source: z.object({
    kind: z.enum(HARNESS_MODEL_SOURCES),
    field: str.min(1),
    model_id: str.min(1),
    retrieved_at: IsoInstant,
    scope: z.literal("installed_model"),
    harness_version: str.min(1).optional(),
  }),
});

export const HarnessModel = z.object({
  id: str.meta({ description: "The name the CLI takes, for example sonnet" }),
  name: str.meta({ description: "The display name" }),
  is_default: z.boolean().meta({ description: "True for the model the CLI picks when none is named" }),
  reasoning: z.object({ supported_efforts: z.array(str), default_effort: str.optional() }).optional(),
  limits: z.object({
    context_tokens: HarnessTokenLimit.optional(),
    max_prompt_tokens: HarnessTokenLimit.optional(),
    max_output_tokens: HarnessTokenLimit.optional(),
  }).optional(),
});

export const HarnessModels = z.object({
  harness_id: z.enum(HARNESS_IDS),
  state: z.enum(HARNESS_AVAILABILITIES).meta({ description: "The availability the list was answered for; only a ready harness lists models" }),
  source: z.enum(HARNESS_MODEL_SOURCES).meta({ description: "descriptor (the fixed list), acp (agent discovery) app_server (Codex account discovery) or claude_cli (Claude Code initialization)" }),
  probe_id: z.number().int().min(0).meta({ description: "The probe the list belongs to; a new probe drops the cached list" }),
  models: z.array(HarnessModel),
});

export const HarnessesModelsResult = z.object({ harnesses: z.array(HarnessModels) });

export const harnesses = methodsOf([
  defineMethod({
    method: "harnesses.status",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/harnesses`, status: 200 },
    summary: "The subscription harnesses of this host (claude_code, codex, grok, antigravity), each with its availability state, version, install hint, sign-in command and what the person can do. The first call probes; a later call answers the cached state unless `refresh` is true",
    params: z.strictObject({
      refresh: z.boolean().optional().meta({ description: "True: probe again now. Default false: answer the cached state (probing on the first call)" }),
      harness_id: z.enum(HARNESS_IDS).optional().meta({ description: "Only this harness; default all four" }),
    }),
    result: HarnessesStatusResult,
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "harnesses.sign_in",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/harnesses/{harness_id}/sign_in`, status: 200 },
    summary: "Sign in to a subscription harness: open a terminal that runs its login command. When that terminal ends the host probes again and publishes harness.availability_changed if the state changed. Only for a harness whose state is signed_out; a second call while the login terminal is open answers the same terminal",
    params: z.strictObject({
      harness_id: z.enum(HARNESS_IDS),
    }),
    result: HarnessSignInResult,
    errors: ["terminals_not_configured", "harness_not_signed_out", "harness_no_login_command", "terminal_limit_reached", "terminal_shell_not_found", "session_forbidden"],
    scope: Scope.TerminalsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "harnesses.install",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/harnesses/{harness_id}/install`, status: 200 },
    summary: "Install or update a subscription harness: open a terminal that runs its CLI install command. When that terminal ends the host probes again and publishes harness.availability_changed if the state changed. Only for a harness whose state is missing or outdated; a second call while the install terminal is open answers the same terminal",
    params: z.strictObject({
      harness_id: z.enum(HARNESS_IDS),
    }),
    result: HarnessSignInResult,
    errors: ["terminals_not_configured", "harness_not_installable", "harness_no_install_command", "terminal_limit_reached", "terminal_shell_not_found", "session_forbidden"],
    scope: Scope.TerminalsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "harnesses.models",
    transport: "rest+ws",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/harnesses/models`, status: 200 },
    summary: "The models each subscription harness offers (the names its CLI takes), so a composer can group them under the harness. Only a ready harness lists models; another state answers an empty list with its state. The list is cached per probe",
    params: z.strictObject({
      refresh: z.boolean().optional().meta({ description: "True: probe again now. Default false: answer the cached state (probing on the first call)" }),
      harness_id: z.enum(HARNESS_IDS).optional().meta({ description: "Only this harness; default all four" }),
    }),
    result: HarnessesModelsResult,
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
