/**
 * The route of a CLI: which `provider:model` it runs on, and what that makes of its launch.
 *
 * A `CliHarness` given a `provider:model` address (or a profile that names one) asks the client what the address means *now*,
 * and the binding renders that into a launch: the environment, the arguments, and the scratch directory the CLI keeps its
 * own state in. Nothing is copied from the catalogue ahead of time, and on a route the CLI never reads the person's own login
 * or config. (The *ambient* route, with no address, is the exception: the CLI runs as the person has it, signed in with its own login, started with `AMBIENT_LOGIN` names only so no API key of the host leaks in, so their own settings
 * still apply, including any tool they pre-allowed there; a run that must ask before every write needs a route.) A provider
 * or model the CLI cannot speak is a refusal, never a run on something else.
 */

import { z } from "zod";

import type { AiCallError } from "@agent-harness/core/Errors";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import type { AiResolvedModel } from "@agent-harness/core/models/index";

/** A named choice of CLI and model: `{ name: "claude-eu", harness: "claude_code", model: "bedrock-eu:..." }`. */
export const AiHarnessProfileSchema = z
  .strictObject({
    name: z.string().min(1),
    /** A binding's `name`. */
    harness: z.string().min(1),
    /** A `<provider>:<model>` address, resolved by the client at every turn. */
    model: z.string().superRefine((value, ctx) => {
      const index = value.indexOf(":");
      if (index <= 0 || index === value.length - 1) {
        ctx.addIssue({ code: "custom", message: `${JSON.stringify(value)} is not a <provider>:<model> address` });
      }
    }),
  })
  .readonly();
export type AiHarnessProfile = z.infer<typeof AiHarnessProfileSchema>;

/** What a CLI is started with for one route, on top of its own headless arguments. */
export const AiCliLaunchSchema = z
  .strictObject({
    env: z.record(z.string(), z.string()).default({}),
    argv: z.array(z.string()).readonly().default([]),
    /** Relative path to content, written into the scratch dir first. */
    files: z.record(z.string(), z.string()).default({}),
    /** For a person: "bedrock-eu (eu-west-1) eu.anthropic.claude-sonnet-4-6". */
    description: z.string(),
    /**
     * The CLI reaches the model through a local endpoint its binding serves (`IAiCliModelEndpointBinding`), for a model the
     * CLI's own API cannot reach: the endpoint's environment is added when it starts, and it stops with the process.
     */
    modelEndpoint: z.boolean().default(false),
  })
  .readonly();
export type AiCliLaunch = z.infer<typeof AiCliLaunchSchema>;
export type AiCliLaunchInput = z.input<typeof AiCliLaunchSchema>;

/** Why a CLI cannot run on a route: its code names the reason, its message says it in words. */
export const AiCliRefusalSchema = z.strictObject({ code: z.string(), message: z.string() }).readonly();
export type AiCliRefusal = z.infer<typeof AiCliRefusalSchema>;

/** Whether a route's answer is a refusal (the Python code asks `isinstance(routed, AiCliRefusal)`). */
export function isAiCliRefusal(value: AiCliLaunch | AiCliRefusal): value is AiCliRefusal {
  return "code" in value;
}

/** A running endpoint a CLI calls its model through: what its environment adds to reach it, and how it stops. */
export interface IAiCliModelEndpoint {
  readonly env: Readonly<Record<string, string>>;
  stop(): Promise<void>;
}

/** A binding that can serve its CLI a model the CLI's API cannot reach, through the agent's client. */
export interface IAiCliModelEndpointBinding {
  startModelEndpoint(generator: IAiGenerator, address: string): Promise<IAiCliModelEndpoint>;
}

/** Whether a binding serves a modelEndpoint (`isinstance(binding, AiCliModelEndpointBinding)`). */
export function isAiCliModelEndpointBinding(value: unknown): value is IAiCliModelEndpointBinding {
  return (
    typeof value === "object" && value !== null && typeof (value as IAiCliModelEndpointBinding).startModelEndpoint === "function"
  );
}

/** What turns an address into what it means; `AiClient` is one. */
export interface IAiRouteResolver {
  resolve(address: string): Promise<AiResolvedModel | AiCallError>;
}

/** Whether a generator can say what an address means (`isinstance(generator, AiRouteResolver)`). */
export function isAiRouteResolver(value: unknown): value is IAiRouteResolver {
  return typeof value === "object" && value !== null && typeof (value as IAiRouteResolver).resolve === "function";
}
