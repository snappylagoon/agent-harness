import { z } from "zod";

import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IExtractorsService } from "@agent-harness/kernel";

import { defaultExtractors } from "@agent-harness/plugin-extractors";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";

/**
 * What an `extractors` row says: which extractors turn attached documents into text units (docs/EXTRACTION.md). The row names the
 * shipped set; a program that wants its own registry gives the host a `FileExtractors` instead (`createHost({ extractors })`).
 *
 *     - id: extractors
 *       module: "@agent-harness/plugin-seams/Extractors"
 *       options: { defaults: true, limits: { timeoutMs: 20000 } }
 *
 * `defaults: true` registers `defaultExtractors()` (text, Word, PowerPoint, Excel, PDF). `limits` narrows or widens the safety limits
 * of every extraction (`IFileLimits`).
 */
export const ExtractorsOptionsSchema = z.strictObject({
  defaults: z.boolean().optional(),
  /** Where the extraction Worker's entry is (a compiled binary names where it landed; docs/COMPILED_BUILD.md). */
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

/**
 * What the plugin takes: a row's options, or (from the host's `extractors` option) a registry that is already built, bare or as
 * `{ registry }`: an instance of a class cannot travel as a row's options (the kernel takes plain records).
 */
export type ExtractorsPluginOptions = ExtractorsOptions | FileExtractors | { readonly registry: FileExtractors } | { readonly source: () => FileExtractors };

/** A function that returns the registry: the form that survives the plugin loader of the compiled app (it copies option values, so an instance loses its prototype). */
function isSourced(options: ExtractorsPluginOptions): options is { readonly source: () => FileExtractors } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isRegistry(options: ExtractorsPluginOptions): options is FileExtractors {
  return options instanceof FileExtractors;
}

function isWrapped(options: ExtractorsPluginOptions): options is { readonly registry: FileExtractors } {
  return !isRegistry(options) && "registry" in options && (options as { registry: unknown }).registry instanceof FileExtractors;
}

/** The registry `options` describe, and whether it is the shipped set. */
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

/** The `extractors` seam: the registry that turns attached documents into text units. */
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

/** The extractors as they are now, or null (nothing is ingested) while no `extractors` plugin is mounted. */
export function liveExtractors(ctx: Context): FileExtractors | null {
  return (ctx.get("extractors") as ExtractorsService | undefined)?.registry ?? null;
}

/** Plugin `extractors`: provides the `extractors` seam from the shipped set, or from a registry the program built. */
export default definePlugin<ExtractorsPluginOptions>({
  name: "extractors",
  capabilities: [],
  apply(ctx, options) {
    new ExtractorsService(ctx, options);
  },
});
