
import { isDeepStrictEqual } from "node:util";

import type { AiCaller } from "@agent-harness/core/Authoring";
import type { SessionTypeSettings } from "../records";
import { SESSION_TYPES } from "../Seed";
import type { SessionTypeDefinition } from "../Seed";
import { applySessionTypeSettings } from "./SessionTypeSettings";
import { createSessionType } from "./SessionTypes";
import { sameSets } from "./Support";
import type { SessionEnv } from "./Support";

export type SeedSessionTypesInput = {
  readonly caller: AiCaller;
  readonly definitions?: readonly SessionTypeDefinition[];
  readonly overwrite?: boolean;
};

export type SeedSessionTypesOutput = {
  readonly created: readonly string[];
  readonly seeded: readonly string[];
  readonly updated: readonly string[];
  readonly unchanged: readonly string[];
  readonly drifted: readonly string[];
};

function isSeed(latest: SessionTypeSettings, definition: SessionTypeDefinition): boolean {
  return sameSets(latest.config, definition.config) && isDeepStrictEqual(latest.runtime, definition.runtime);
}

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
