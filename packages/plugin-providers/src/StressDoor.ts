// The stress door (docs/specs/investigations/2026-12-23-stress-test-design.md, section 1.5).
// A managed engine scrubs its env and has no pepper, so a stress driver has no token. This plugin mints one at start,
// adds an authenticator for it to the auth chain and writes <dataDir>/stress/driver.json. Only the stress profiles mount it.
// Bundle-safe: node:fs and node:crypto only.
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { AiCallerKind, AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import { definePlugin } from "@agent-harness/kernel";
import { constantTimeEqual, parseApiToken, refusal } from "@agent-harness/plugin-auth";
import type { AuthService } from "@agent-harness/plugin-auth";
import type { IAuthCredential, IAuthRefusal, IAuthResult, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";

/** The fixed 12-character id of the door token. */
export const STRESS_DOOR_TOKEN_ID = "StressDoor01";
export const STRESS_DOOR_NAME = "stress-door";
export const STRESS_DRIVER_ID = "stress-driver";
export const STRESS_DRIVER_FILE = "driver.json";
export const STRESS_PORT_ENV = "AGENT_HARNESS_PORT";
const SECRET_BYTES = 32;

export const StressDoorOptionsSchema = z.strictObject({
  dataDir: z.string().min(1).optional(),
  tenant: z.string().min(1).default("default"),
  port: z.number().int().positive().optional(),
});
export type StressDoorOptions = z.input<typeof StressDoorOptionsSchema>;

/** Recognises the tokens with the fixed door id. Accepts only the token minted at this start. */
export class StressDoorAuthenticator implements IAuthenticator {
  readonly name = STRESS_DOOR_NAME;

  constructor(
    private readonly token: string,
    private readonly tenant: string,
  ) {}

  recognises(credential: IAuthCredential): boolean {
    return parseApiToken(credential.token)?.id === STRESS_DOOR_TOKEN_ID;
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    if (!constantTimeEqual(credential.token, this.token)) {
      return refusal(AiErrorCode.AuthInvalid);
    }
    return {
      ok: true,
      caller: AiCallerSchema.parse({ id: STRESS_DRIVER_ID, kind: AiCallerKind.Service }),
      tenant: this.tenant,
      scopes: ["*"],
      tokenId: null,
      by: STRESS_DOOR_NAME,
    };
  }
}

export function newDoorToken(): string {
  return `agha_${STRESS_DOOR_TOKEN_ID}_${randomBytes(SECRET_BYTES).toString("base64url")}`;
}

function writeDriverFile(path: string, body: unknown): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(body)}\n`, { mode: 0o600 });
  try {
    chmodSync(temp, 0o600);
  } catch {
  }
  renameSync(temp, path);
}

export default definePlugin<StressDoorOptions>({
  name: "stress-door",
  inject: ["auth"],
  capabilities: [],
  apply(ctx, raw) {
    const options = StressDoorOptionsSchema.parse(raw);
    const dataDir = options.dataDir;
    if (dataDir === undefined) {
      throw new Error('stress-door: set options.dataDir (a profile row uses "${data}")');
    }
    const service = ctx.get("auth") as AuthService | undefined;
    if (service === undefined) {
      throw new Error("stress-door: the auth seam is not mounted");
    }
    const token = newDoorToken();
    const removeAuthenticator = service.addAuthenticator(new StressDoorAuthenticator(token, options.tenant));
    const envPort = Number(process.env[STRESS_PORT_ENV]);
    const port = options.port ?? (Number.isInteger(envPort) && envPort > 0 ? envPort : undefined);
    const dir = join(dataDir, "stress");
    const file = join(dir, STRESS_DRIVER_FILE);
    mkdirSync(dir, { recursive: true });
    writeDriverFile(file, { token, pid: process.pid, startedAt: new Date().toISOString(), ...(port === undefined ? {} : { port }) });
    ctx.effect(() => () => {
      removeAuthenticator();
      rmSync(file, { force: true });
    });
  },
});
