import { z } from "zod";

import { AiCallerKind, AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import type { IClock } from "@agent-harness/core";
import type { IAuthCredential, IAuthRefusal, IAuthResult, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import { requirePeppers } from "./Pepper";
import type { PepperSource } from "./Pepper";
import { refusal } from "./Refusal";
import { LAUNCH_TOKEN_ID, STATIC_HASH_PREFIX, TOKEN_PREFIX, parseApiToken, parseStaticHash, verifyTokenSecret } from "./Token";

/**
 * A token listed in a plugins file, as its hash, never plaintext:
 *
 *     - id: auth
 *       module: "@agent-harness/plugin-auth/Auth"
 *       options:
 *         static:
 *           - { id: Ab12Cd34Ef56, hash: "hmac:v1:<hex>", caller: { id: ci, kind: service }, tenant: acme, scopes: ["sessions:read"] }
 *
 * `id` is the token's public id, `hash` the line `hashStaticToken` prints. A row whose `hash` is not that line is refused when the
 * options are parsed, with a plain token above all.
 */
export const StaticRowSchema = z.strictObject({
  id: z
    .string()
    .regex(/^[A-Za-z0-9]{12}$/, "the id of a token is its 12 letters and digits")
    .refine((id) => id !== LAUNCH_TOKEN_ID, "the id launch is reserved"),
  hash: z.string().superRefine((value, ctx) => {
    if (parseStaticHash(value) !== null) {
      return;
    }
    ctx.addIssue({
      code: "custom",
      message: value.startsWith(`${TOKEN_PREFIX}_`)
        ? "this is a plain token: a static row holds its hash (hmac:v1:<hex>, from hashStaticToken), never the token"
        : `a static row's hash is ${STATIC_HASH_PREFIX}<64 hex digits>`,
    });
  }),
  caller: z.strictObject({
    id: z.string().min(1),
    name: z.string().optional(),
    kind: z.enum([AiCallerKind.User, AiCallerKind.Service]).default(AiCallerKind.Service),
  }),
  tenant: z.string().min(1),
  scopes: z.array(z.string().min(1)).min(1),
  expires_at: z.iso.datetime({ offset: true }).optional(),
});
export type StaticRow = z.output<typeof StaticRowSchema>;
export type StaticRowInput = z.input<typeof StaticRowSchema>;

export type StaticAuthenticatorInit = {
  readonly rows: readonly StaticRow[];
  readonly peppers: PepperSource;
  readonly clock: Pick<IClock, "now">;
};

/** The `static` authenticator: tokens from a plugins file, held as hashes. */
export class StaticAuthenticator implements IAuthenticator {
  readonly name = "static";

  private readonly byId: ReadonlyMap<string, StaticRow>;

  constructor(private readonly init: StaticAuthenticatorInit) {
    this.byId = new Map(init.rows.map((row) => [row.id, row]));
  }

  /** The ids of the rows whose `expires_at` has passed (what `doctor` warns of). */
  expiredIds(): string[] {
    const now = this.init.clock.now().getTime();
    return this.init.rows.filter((row) => row.expires_at !== undefined && Date.parse(row.expires_at) <= now).map((row) => row.id);
  }

  recognises(credential: IAuthCredential): boolean {
    const parsed = parseApiToken(credential.token);
    return parsed !== null && this.byId.has(parsed.id);
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const parsed = parseApiToken(credential.token);
    const row = parsed === null ? undefined : this.byId.get(parsed.id);
    if (parsed === null || row === undefined) {
      return refusal(AiErrorCode.AuthInvalid);
    }
    const hex = parseStaticHash(row.hash) ?? "";
    let matched = false;
    for (const pepper of await requirePeppers(this.init.peppers)) {
      matched = verifyTokenSecret(parsed.secret, pepper.value, hex) || matched;
    }
    if (!matched) {
      return refusal(AiErrorCode.AuthInvalid);
    }
    if (row.expires_at !== undefined && Date.parse(row.expires_at) <= this.init.clock.now().getTime()) {
      return refusal(AiErrorCode.TokenExpired);
    }
    return {
      ok: true,
      caller: AiCallerSchema.parse({ id: row.caller.id, name: row.caller.name ?? null, kind: row.caller.kind }),
      tenant: row.tenant,
      scopes: [...row.scopes],
      tokenId: row.id,
      by: this.name,
    };
  }
}
