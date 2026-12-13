/**
 * Seeding the session types: `seedSessionTypes`.
 *
 * Writes the definitions in `Seed.ts` through the same services a controller uses (`createSessionType`,
 * `updateSessionTypeSettings`), so a seeded type passes every check a hand-made one does. It is idempotent, and it does
 * not clobber: a type that already has the seed settings is left as it is, a type with none gets the seed as its first
 * version, and a type still at settings an earlier seed wrote (`SessionTypeDefinition.supersedes`) gets the seed as a new
 * version, and a type whose latest settings differ otherwise (someone changed them) is reported as drifted and left alone,
 * unless `overwrite` is set, which writes the seed as a new version (the old one is kept: layers are append-only).
 */

import { isDeepStrictEqual } from "node:util";

import type { AiCaller } from "@agent-harness/core/Caller";
import type { SessionTypeSettings } from "../records";
import { SESSION_TYPES } from "../Seed";
import type { SessionTypeDefinition } from "../Seed";
import { applySessionTypeSettings } from "./SessionTypeSettings";
import { createSessionType } from "./SessionTypes";
import { sameSets } from "./Support";
import type { SessionEnv } from "./Support";

export type SeedSessionTypesInput = {
  readonly caller: AiCaller;
  /** `SESSION_TYPES` when left out. */
  readonly definitions?: readonly SessionTypeDefinition[];
  /** Write the seed as a new version over settings that have drifted from it. */
  readonly overwrite?: boolean;
};

export type SeedSessionTypesOutput = {
  /** The type did not exist: it is made, with the seed as its first settings. */
  readonly created: readonly string[];
  /** The type existed with no settings: the seed is its first version. */
  readonly seeded: readonly string[];
  /** An earlier seed's, or drifted and overwritten: the seed as a new version. */
  readonly updated: readonly string[];
  /** The latest settings already are the seed. */
  readonly unchanged: readonly string[];
  /** The latest settings differ from the seed and were left alone. */
  readonly drifted: readonly string[];
};

/** Whether the type's latest settings are what the definition says, compared as what each sets (defaults do not count). */
function isSeed(latest: SessionTypeSettings, definition: SessionTypeDefinition): boolean {
  return sameSets(latest.config, definition.config) && isDeepStrictEqual(latest.runtime, definition.runtime);
}

/** Whether the type's latest settings are what an earlier seed of it wrote: nobody changed them since. */
function isEarlierSeed(latest: SessionTypeSettings, definition: SessionTypeDefinition): boolean {
  return (
    isDeepStrictEqual(latest.runtime, definition.runtime) &&
    definition.supersedes.some((earlier) => sameSets(latest.config, earlier))
  );
}

export async function seedSessionTypes(env: SessionEnv, input: SeedSessionTypesInput): Promise<SeedSessionTypesOutput> {
  const created: string[] = [];
  const seeded: string[] = [];
  const updated: string[] = [];
  const unchanged: string[] = [];
  const drifted: string[] = [];
  for (const definition of input.definitions ?? SESSION_TYPES) {
    const code = definition.code;
    const isNew = (await env.uow.sessionTypes.get(code)) === null;
    if (isNew) {
      await createSessionType(env, {
        caller: input.caller,
        code,
        name: definition.name,
        description: definition.description,
      });
    }
    const latest = await env.uow.sessionTypes.latestSettings(code);
    if (
      latest !== null &&
      !isSeed(latest, definition) &&
      !isEarlierSeed(latest, definition) &&
      !(input.overwrite ?? false)
    ) {
      drifted.push(code);
      continue;
    }
    const written = await applySessionTypeSettings(env, {
      caller: input.caller,
      code,
      config: definition.config,
      runtime: definition.runtime,
      replace: true,
    });
    if (isNew) {
      created.push(code);
    } else if (latest === null) {
      seeded.push(code);
    } else if (written.changed) {
      updated.push(code);
    } else {
      unchanged.push(code);
    }
  }
  return { created, seeded, updated, unchanged, drifted };
}
