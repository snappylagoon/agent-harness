
import { z } from "zod";

import type { AiCallError } from "@agent-harness/core/Authoring";
import type { IAiGenerator } from "@agent-harness/core/Authoring";
import type { AiResolvedModel } from "@agent-harness/core/Authoring";

export const AiHarnessProfileSchema = z
  .strictObject({
    name: z.string().min(1),
    harness: z.string().min(1),
    model: z.string().superRefine((value, ctx) => {
      const index = value.indexOf(":");
      if (index <= 0 || index === value.length - 1) {
        ctx.addIssue({ code: "custom", message: `${JSON.stringify(value)} is not a <provider>:<model> address` });
      }
    }),
  })
  .readonly();
export type AiHarnessProfile = z.infer<typeof AiHarnessProfileSchema>;

export const AiCliLaunchSchema = z
  .strictObject({
    env: z.record(z.string(), z.string()).default({}),
    argv: z.array(z.string()).readonly().default([]),
    files: z.record(z.string(), z.string()).default({}),
    description: z.string(),
    modelEndpoint: z.boolean().default(false),
    contextTokens: z.number().int().positive().optional(),
    maxPromptTokens: z.number().int().positive().optional(),
  })
  .readonly();
export type AiCliLaunch = z.infer<typeof AiCliLaunchSchema>;
export type AiCliLaunchInput = z.input<typeof AiCliLaunchSchema>;

export const AiCliRefusalSchema = z.strictObject({ code: z.string(), message: z.string() }).readonly();
export type AiCliRefusal = z.infer<typeof AiCliRefusalSchema>;

export function isAiCliRefusal(value: AiCliLaunch | AiCliRefusal): value is AiCliRefusal {
  return "code" in value;
}

export interface IAiCliModelEndpoint {
  readonly env: Readonly<Record<string, string>>;
  stop(): Promise<void>;
}

export interface IAiCliModelEndpointBinding {
  startModelEndpoint(generator: IAiGenerator, address: string, stateDir?: string | null): Promise<IAiCliModelEndpoint>;
}

export function isAiCliModelEndpointBinding(value: unknown): value is IAiCliModelEndpointBinding {
  return (
    typeof value === "object" && value !== null && typeof (value as IAiCliModelEndpointBinding).startModelEndpoint === "function"
  );
}

export interface IAiRouteResolver {
  resolve(address: string): Promise<AiResolvedModel | AiCallError>;
}

export function isAiRouteResolver(value: unknown): value is IAiRouteResolver {
  return typeof value === "object" && value !== null && typeof (value as IAiRouteResolver).resolve === "function";
}
