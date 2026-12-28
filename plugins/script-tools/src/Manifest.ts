import { createHash } from "node:crypto";
import { isAbsolute, normalize } from "node:path";

import { z } from "zod";


export const SKILL_NAME_RULE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export const TOOL_INTERPRETERS = { bash: "bash", python: "python", typescript: "typescript" } as const;
export type ToolInterpreter = (typeof TOOL_INTERPRETERS)[keyof typeof TOOL_INTERPRETERS];

export const TOOL_LIMITS = {
  entryBytes: 256 * 1024,
  manifestBytes: 64 * 1024,
  descriptionChars: 1024,
  nameChars: 64,
  defaultTimeoutSeconds: 30,
  maxTimeoutSeconds: 600,
} as const;

export const TOOL_ACCESS = { read: "read", write: "write" } as const;

export function entryRefusal(path: string): string | null {
  const clean = normalize(path).replaceAll("\\", "/");
  if (path === "" || isAbsolute(path) || path.startsWith("/") || clean === ".." || clean.startsWith("../") || clean.split("/").includes("..")) {
    return `"${path}" is not a path inside the tool's folder`;
  }
  if (clean === "tool.json") {
    return "tool.json is the manifest, not the entry";
  }
  return null;
}

export const ToolManifestSchema = z.object({
  name: z.string().max(TOOL_LIMITS.nameChars).regex(SKILL_NAME_RULE, "a name is lowercase words joined by single hyphens"),
  description: z.string().trim().min(1).max(TOOL_LIMITS.descriptionChars),
  interpreter: z.enum([TOOL_INTERPRETERS.bash, TOOL_INTERPRETERS.python, TOOL_INTERPRETERS.typescript]),
  entry: z.string().superRefine((value, ctx) => {
    const why = entryRefusal(value);
    if (why !== null) {
      ctx.addIssue({ code: "custom", message: why });
    }
  }),
  args_schema: z.looseObject({ type: z.literal("object") }),
  timeout_seconds: z.number().int().min(1).max(TOOL_LIMITS.maxTimeoutSeconds).default(TOOL_LIMITS.defaultTimeoutSeconds),
  env: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/, "an env entry is a variable name")).default([]),
  permissions: z.object({ access: z.enum([TOOL_ACCESS.read, TOOL_ACCESS.write]), network: z.boolean() }),
  version: z.number().int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "sha256 is 64 hex digits"),
  skill: z.string().regex(SKILL_NAME_RULE).optional(),
  created_by: z.string().min(1),
  created_at: z.iso.datetime(),
});

export type ToolManifest = z.infer<typeof ToolManifestSchema>;

export type ToolManifestFields = Omit<z.input<typeof ToolManifestSchema>, "sha256" | "version" | "created_at"> & { readonly created_at?: string };

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function toolHash(manifest: Omit<ToolManifest, "sha256"> | ToolManifest, entryText: string): string {
  const { sha256: _omitted, ...rest } = manifest as ToolManifest;
  return createHash("sha256").update(entryText, "utf8").update("\n").update(canonical(rest), "utf8").digest("hex");
}

export function verifyHash(manifest: ToolManifest, entryText: string): boolean {
  return manifest.sha256 === toolHash(manifest, entryText);
}

export function parseManifest(text: string): ToolManifest {
  if (Buffer.byteLength(text, "utf8") > TOOL_LIMITS.manifestBytes) {
    throw new Error(`tool.json is over ${TOOL_LIMITS.manifestBytes} bytes`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`tool.json is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const parsed = ToolManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`tool.json is not valid: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")}`);
  }
  return parsed.data;
}
