import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IExtractorsService } from "@agent-harness/kernel";

import { defaultExtractors } from "@agent-harness/plugin-extractors";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";

export const ExtractorsOptionsSchema = z.strictObject({
  defaults: z.boolean().optional(),
  workerUrl: z.string().min(1).optional(),
  limits: z
    .strictObject({
      maxBytes: z.number().int().min(1).optional(),
      maxUnits: z.number().int().min(1).optional(),
      maxChars: z.number().int().min(1).optional(),
      maxUnitChars: z.number().int().min(1).optional(),
      maxUnzippedBytes: z.number().int().min(1).optional(),
      maxCompressionRatio: z.number().min(1).optional(),
      timeoutMs: z.number().int().min(1).optional(),
    })
    .optional(),
});
export type ExtractorsOptions = z.input<typeof ExtractorsOptionsSchema>;

export type ExtractorsPluginOptions = ExtractorsOptions | FileExtractors | { readonly registry: FileExtractors } | { readonly source: () => FileExtractors };

function isSourced(options: ExtractorsPluginOptions): options is { readonly source: () => FileExtractors } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isRegistry(options: ExtractorsPluginOptions): options is FileExtractors {
  return options instanceof FileExtractors;
}

function isWrapped(options: ExtractorsPluginOptions): options is { readonly registry: FileExtractors } {
  return !isRegistry(options) && "registry" in options && (options as { registry: unknown }).registry instanceof FileExtractors;
}

export function buildExtractors(options: ExtractorsPluginOptions): { readonly registry: FileExtractors; readonly kind: string } {
  if (isSourced(options)) {
    return { registry: options.source(), kind: "custom" };
  }
  if (isRegistry(options)) {
    return { registry: options, kind: "custom" };
  }
  if (isWrapped(options)) {
    return { registry: options.registry, kind: "custom" };
  }
  const given = ExtractorsOptionsSchema.parse(options);
  const registry = new FileExtractors({
    ...(given.limits === undefined ? {} : { limits: given.limits }),
    ...(given.workerUrl === undefined ? {} : { workerUrl: given.workerUrl }),
  });
  if (given.defaults !== false) {
    for (const extractor of defaultExtractors()) {
      registry.register(extractor);
    }
  }
  return { registry, kind: given.defaults === false ? "empty" : "default" };
}

export class ExtractorsService extends Service implements IExtractorsService {
  readonly registry: FileExtractors;

  readonly kind: string;

  constructor(ctx: Context, options: ExtractorsPluginOptions) {
    super(ctx, "extractors");
    const built = buildExtractors(options);
    this.registry = built.registry;
    this.kind = built.kind;
  }
}

export function liveExtractors(ctx: Context): FileExtractors | null {
  return (ctx.get("extractors") as ExtractorsService | undefined)?.registry ?? null;
}

export default definePlugin<ExtractorsPluginOptions>({
  name: "extractors",
  capabilities: [],
  apply(ctx, options) {
    new ExtractorsService(ctx, options);
  },
});
