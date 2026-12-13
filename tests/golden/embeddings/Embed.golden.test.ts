import { goldenLabel } from "../support/Titles";
import { describe, expect, test } from "bun:test";

import { buildClient } from "@agent-harness/core/bindings/index";
import { EmbeddingSkipReason } from "@agent-harness/core/EmbeddingInputs";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import type { AiCallError } from "@agent-harness/core/Errors";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiTurn } from "@agent-harness/core/generation/Result";
import { addressOfKey, loadModelFiles } from "@agent-harness/core/models/File";

import { LIVE_ENV, LiveHost } from "../../../scripts/Golden";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { BATCH_TEXTS, SAME_INPUT_COSINE, TITAN_V2_DEFAULT_DIMENSIONS, cosine, norm } from "./Vectors";

/**
 * G09a (tier live, cost cents): the embeddings route on a real embedder, with no session and no host: `AiClient.embed` over the model
 * files, Bedrock Titan v2 (and Cohere multilingual where the catalogue lists it). The credential is the AWS profile chain (LIVE_ENV).
 * It asserts on structure only: counts, dimensions, norms, the order of two cosines, the error codes and that usage is reported,
 * never an exact number. The oversize and the medium cases are refused by the client before any call to the service.
 * The test touches no database and no workspace: nothing is written, so there is no folder of its own to isolate.
 */
export const manifest = defineManifest({ id: "G09a", tier: "live", cost: "cents", lane: "parallel" });

const live = new LiveHost(process.env).enabled();
const liveDescribe = live ? describe : describe.skip;
const CALL_TIMEOUT_MS = 90_000;
const SMALL_DIMENSIONS = 256;
const NOT_OFFERED_DIMENSIONS = 300;
const COHERE_KEY = "cohere3";

const QUERY = "How do I reset a forgotten password?";
const PARAPHRASE = "I cannot remember my login secret and need to change it.";
const UNRELATED = "Giraffes migrate across the savanna during the dry season.";
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

type Model = { readonly name: string; readonly address: string; readonly normalised: boolean };
type Answer = AiTurn | AiCallError;

const files = loadModelFiles();
const client = buildClient({ providers: files.providers, providerModels: files.providerModels, labs: files.labs, labModels: files.labModels });

/** Titan v2, and Cohere multilingual v3 where the catalogue lists it (both return unit vectors). */
function models(): readonly Model[] {
  const rows: Model[] = [{ name: "Titan text v2", address: BEDROCK_MODELS.TitanV2, normalised: true }];
  if (files.providerModels.some((one) => one.key === COHERE_KEY)) {
    rows.push({ name: "Cohere multilingual v3", address: addressOfKey(files, COHERE_KEY), normalised: true });
  }
  return rows;
}

function embed(address: string, inputs: Parameters<typeof client.embed>[1], settings: Parameters<typeof client.embed>[2] = {}): Promise<Answer> {
  return Promise.resolve(client.embed(address, inputs, settings));
}

/** The vectors of an answer, in input order; an error answer fails the test with its code. */
function vectorsOf(result: Answer): number[][] {
  if (isAiCallError(result)) {
    throw new Error(`the embedding call failed: ${result.code}: ${result.message}`);
  }
  return result.message.content.flatMap((part) => (part.kind === "embedding" ? [[...part.vector]] : []));
}

function refusal(result: Answer): AiCallError {
  if (!isAiCallError(result)) {
    throw new Error("the call was expected to be refused");
  }
  return result;
}

async function capabilitiesOf(address: string) {
  const resolved = await client.resolve(address);
  if (isAiCallError(resolved)) {
    throw new Error(`the card did not resolve: ${resolved.code}: ${resolved.message}`);
  }
  return resolved.capabilities;
}

describe(`${goldenLabel("G09a")}: the manifest`, () => {
  test("is a live, parallel, cents test that makes no session (no journal to verify)", () => {
    expect(manifest).toMatchObject({ id: "G09a", tier: "live", lane: "parallel", cost: "cents", events: [], runs: [] });
  });

  test("the live environment names an AWS profile and no key", () => {
    expect(Object.keys(LIVE_ENV)).toEqual(["LIVE", "AWS_PROFILE", "AWS_REGION"]);
  });
});

liveDescribe.each(models().map((row) => [row.name, row] as const))("G09a %s through AiClient.embed", (_name, model) => {
  test(
    "one input gives one vector of a size the card offers; a batch of N gives N of that size, normalised, with usage",
    async () => {
      const offered = (await capabilitiesOf(model.address)).output.dimensions;
      const one = vectorsOf(await embed(model.address, QUERY));
      expect(one).toHaveLength(1);
      const size = (one[0] as number[]).length;
      expect(offered.has(size)).toBe(true);

      const batch = await embed(model.address, [...BATCH_TEXTS]);
      const vectors = vectorsOf(batch);
      expect(vectors).toHaveLength(BATCH_TEXTS.length);
      for (const vector of vectors) {
        expect(vector).toHaveLength(size);
        if (model.normalised) {
          expect(norm(vector)).toBeCloseTo(1, 2);
        }
      }
      expect(isAiCallError(batch) ? 0 : batch.usage.inputTokens).toBeGreaterThan(0);
    },
    CALL_TIMEOUT_MS,
  );

  test(
    "a paraphrase is closer by cosine than an unrelated text, and the same input twice gives the same vector",
    async () => {
      const [query, paraphrase, unrelated, again] = vectorsOf(await embed(model.address, [QUERY, PARAPHRASE, UNRELATED, QUERY])) as [number[], number[], number[], number[]];
      expect(cosine(query, paraphrase)).toBeGreaterThan(cosine(query, unrelated));
      expect(cosine(query, again)).toBeGreaterThan(SAME_INPUT_COSINE); // some embedders are not bit-stable across calls: same direction is the contract
    },
    CALL_TIMEOUT_MS,
  );

  test(
    "an oversize input is refused with an error that names the limit",
    async () => {
      const maxChars = (await capabilitiesOf(model.address)).input.limits.text?.maxChars;
      if (maxChars === undefined) {
        return; // the card declares no character limit: there is none to cross
      }
      const refused = refusal(await embed(model.address, "x".repeat(maxChars + 1)));
      expect(refused.code).toBe(AiErrorCode.UnsupportedSetting);
      expect(refused.message).toContain(String(maxChars));
    },
    CALL_TIMEOUT_MS,
  );

  test(
    "an image sent to a text embedder is refused as an unsupported medium",
    async () => {
      const image = { kind: "file" as const, mediaType: "image/png", name: null, source: { kind: "bytes" as const, data: PNG_SIGNATURE } };
      expect(refusal(await embed(model.address, [image])).code).toBe(EmbeddingSkipReason.UnsupportedMedia);
    },
    CALL_TIMEOUT_MS,
  );
});

liveDescribe(`${goldenLabel("G09a")}: Titan v2 sizes`, () => {
  test(
    "the default size is the one the CLI and API test (G09b) expect, and the card offers it",
    async () => {
      const [vector] = vectorsOf(await embed(BEDROCK_MODELS.TitanV2, QUERY));
      expect(vector).toHaveLength(TITAN_V2_DEFAULT_DIMENSIONS);
      expect((await capabilitiesOf(BEDROCK_MODELS.TitanV2)).output.dimensions.has(TITAN_V2_DEFAULT_DIMENSIONS)).toBe(true);
    },
    CALL_TIMEOUT_MS,
  );

  test(
    "an offered smaller size is honoured, and a size the card does not offer is refused",
    async () => {
      const [small] = vectorsOf(await embed(BEDROCK_MODELS.TitanV2, QUERY, { dimensions: SMALL_DIMENSIONS }));
      expect(small).toHaveLength(SMALL_DIMENSIONS);
      const refused = refusal(await embed(BEDROCK_MODELS.TitanV2, QUERY, { dimensions: NOT_OFFERED_DIMENSIONS }));
      expect(refused.code).toBe(AiErrorCode.UnsupportedSetting);
      expect(refused.message).toContain(String(SMALL_DIMENSIONS));
    },
    CALL_TIMEOUT_MS,
  );
});
