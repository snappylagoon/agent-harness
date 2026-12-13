import { goldenLabel } from "../support/Titles";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { V1Path } from "@agent-harness/api/v1/Paths";
import { EXIT } from "@agent-harness/cli";
import { createAiClient } from "@agent-harness/client-sdk";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ChatErrorType } from "@agent-harness/core/converters/Converter";
import { hashStaticToken, newApiToken } from "@agent-harness/plugin-auth";

import { LIVE_ENV, LiveHost, PROCESS_PREFIX } from "../../../scripts/Golden";
import { spawnSidecar } from "../../../scripts/golden/SpawnSidecar";
import type { SpawnedSidecar } from "../../../scripts/golden/SpawnSidecar";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { BATCH_TEXTS, SAME_VECTOR_TOLERANCE, TITAN_V2_DEFAULT_DIMENSIONS, withinTolerance } from "./Vectors";

/**
 * G09b (tier live, cost cents): the embedder of G09a reached through the harness surfaces, against an isolated real host (the sidecar
 * program from `spawnSidecar`: its own data dir, `--port 0`, a launch token): the CLI (`agha ai embed --json`, a child process with
 * a token file) and the API (`POST /api/v1/ai/embeddings`). The count and the size of the vectors are G09a's (`BATCH_TEXTS`,
 * `TITAN_V2_DEFAULT_DIMENSIONS`); `--json` is the SDK result unchanged. The scope part runs offline: a token without `ai:retrieval`
 * is refused before any model is reached, and one with it is served by the scripted `fake:embed` model.
 * Structure only: counts, sizes, status codes, error codes; never a vector value (beyond "the same call twice").
 */
export const manifest = defineManifest({ id: "G09b", tier: "live", cost: "cents", lane: "parallel" });

const ROOT = join(import.meta.dir, "..", "..", "..");
const BIN = join(ROOT, "apps", `${HARNESS_NAME}-cli`, "src", "bin.ts");
const CLI_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 110_000;
const PEPPER = "golden-g09b-pepper-0123456789";
const FAKE_EMBED = "fake:embed";
const RETRIEVAL_SCOPE = "ai:retrieval";
const OTHER_SCOPE = "sessions:read";
const FORBIDDEN_STATUS = 403;

const live = new LiveHost(process.env).enabled();
const liveDescribe = live ? describe : describe.skip;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), `${PROCESS_PREFIX}g09b-`));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

type Ran = { readonly code: number; readonly out: string; readonly err: string };
type EmbeddingsBody = {
  readonly data: readonly { readonly index?: number; readonly embedding: readonly number[] }[];
  readonly usage?: { readonly prompt_tokens?: number };
};

/** The CLI as a child process with a token file and a clean environment (no token or url of the person, config folders in a temp dir). */
async function agha(args: readonly string[], sidecar: SpawnedSidecar): Promise<Ran> {
  const home = tempDir();
  const tokenPath = join(tempDir(), "token.txt");
  writeFileSync(tokenPath, `${sidecar.token}\n`);
  const clean = { ...process.env } as Record<string, string | undefined>;
  delete clean["AGENT_HARNESS_TOKEN"];
  delete clean["AGENT_HARNESS_URL"];
  const proc = Bun.spawn([process.execPath, BIN, ...args, "--url", sidecar.url, "--token-file", tokenPath], {
    cwd: ROOT,
    env: { ...clean, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home } as Record<string, string>,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: CLI_TIMEOUT_MS,
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err };
}

async function postEmbeddings(sidecar: SpawnedSidecar, token: string, body: unknown): Promise<{ status: number; json: any }> {
  const response = await fetch(`${sidecar.url}${V1Path.Embeddings}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

const sizes = (body: EmbeddingsBody): number[] => body.data.map((row) => row.embedding.length);

liveDescribe(`${goldenLabel("G09b")}: the embedder through the CLI and the API (LIVE=1)`, () => {
  let sidecar: SpawnedSidecar;
  let sdk: EmbeddingsBody;

  beforeAll(async () => {
    sidecar = await spawnSidecar({ id: "G09b", agentModel: BEDROCK_MODELS.Haiku45, bedrock: true, env: { ...LIVE_ENV } });
    const ai = createAiClient({ baseUrl: sidecar.url, token: sidecar.token });
    sdk = (await ai.embeddings.create({ model: BEDROCK_MODELS.TitanV2, input: [...BATCH_TEXTS] })).data as unknown as EmbeddingsBody;
  }, 90_000);

  afterAll(async () => {
    await sidecar?.stop();
  }, 30_000);

  test("the SDK result has the count and the size of G09a", () => {
    expect(sdk.data).toHaveLength(BATCH_TEXTS.length);
    expect(sizes(sdk)).toEqual(BATCH_TEXTS.map(() => TITAN_V2_DEFAULT_DIMENSIONS));
  });

  test(
    "POST /api/v1/ai/embeddings answers 200 with the same count and size, and reports the tokens",
    async () => {
      const { status, json } = await postEmbeddings(sidecar, sidecar.token, { model: BEDROCK_MODELS.TitanV2, input: [...BATCH_TEXTS] });
      expect(status).toBe(200);
      expect(json.data).toHaveLength(BATCH_TEXTS.length);
      expect(sizes(json)).toEqual(sizes(sdk));
      expect(json.usage.prompt_tokens).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "agha ai embed --json exits 0 and prints the SDK result unchanged (same shape, same vectors within the tolerance)",
    async () => {
      const input = join(tempDir(), "lines.txt");
      writeFileSync(input, `${BATCH_TEXTS.join("\n")}\n`);
      const ran = await agha(["ai", "embed", "--model", BEDROCK_MODELS.TitanV2, "--in", input, "--json"], sidecar);
      expect(ran.code).toBe(EXIT.ok);
      const printed = JSON.parse(ran.out) as EmbeddingsBody;
      expect(printed.data).toHaveLength(sdk.data.length);
      expect(sizes(printed)).toEqual(sizes(sdk));
      expect(Object.keys(printed).sort()).toEqual(Object.keys(sdk).sort());
      printed.data.forEach((row, position) => {
        expect(withinTolerance(row.embedding, (sdk.data[position] as EmbeddingsBody["data"][number]).embedding, SAME_VECTOR_TOLERANCE)).toBe(true);
      });
    },
    TEST_TIMEOUT_MS,
  );
});

describe(`${goldenLabel("G09b")}: the scope ai:retrieval (offline: the refusal comes before any model)`, () => {
  let sidecar: SpawnedSidecar;
  const wrongScope = newApiToken();
  const retrieval = newApiToken();

  /** The consumer rows plus an `auth` row of two static tokens by their hashes (no launch token: the host takes its auth from this one place). */
  function pluginsFile(): string {
    const data = tempDir();
    const row = (made: ReturnType<typeof newApiToken>, name: string, scopes: readonly string[]) => ({
      id: made.id,
      hash: hashStaticToken(made.token, PEPPER),
      caller: { id: name, kind: "service" },
      tenant: "default",
      scopes,
    });
    const auth = {
      id: "auth",
      module: "@agent-harness/plugin-auth/Auth",
      options: {
        static: [row(wrongScope, "g09b-wrong", [OTHER_SCOPE]), row(retrieval, "g09b-retrieval", [RETRIEVAL_SCOPE])],
      },
    };
    const path = join(tempDir(), "plugins.yaml");
    writeFileSync(path, JSON.stringify({ plugins: [...consumerRows(data), auth] }));
    return path;
  }

  beforeAll(async () => {
    // an empty launch token: the sidecar then sets no auth of its own and the plugins file is the one place
    sidecar = await spawnSidecar({ id: "G09b", plugins: pluginsFile(), token: "", env: { AGENT_HARNESS_TOKEN_PEPPER: PEPPER } });
  }, 90_000);

  afterAll(async () => {
    await sidecar?.stop();
  }, 30_000);

  test("a token without ai:retrieval is refused with 403 permission_denied, and the message names the scope", async () => {
    const { status, json } = await postEmbeddings(sidecar, wrongScope.token, { model: FAKE_EMBED, input: [...BATCH_TEXTS] });
    expect(status).toBe(FORBIDDEN_STATUS);
    expect(json.error.metadata.error_type).toBe(ChatErrorType.PermissionDenied);
    expect(json.error.code).toBe(FORBIDDEN_STATUS);
    expect(json.error.message).toContain(RETRIEVAL_SCOPE);
  });

  test("a token holding ai:retrieval gets the vectors of the scripted embedder", async () => {
    const { status, json } = await postEmbeddings(sidecar, retrieval.token, { model: FAKE_EMBED, input: [...BATCH_TEXTS] });
    expect(status).toBe(200);
    expect(json.data).toHaveLength(BATCH_TEXTS.length);
  });
});
