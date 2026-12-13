import { AiCallerKind, AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import type { IAuthCredential, IAuthRefusal, IAuthResult, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import { refusal } from "./Refusal";
import { LAUNCH_TOKEN_ID, constantTimeEqual, parseApiToken } from "./Token";

export type LaunchOptions = {
  /** The environment variable that holds the token (`agha_launch_<secret>`) the desktop shell made for this launch. */
  readonly tokenEnv: string;
  /** The tenant the launch token acts in. */
  readonly tenant: string;
};

/** The id of the caller of a launch token. */
export const LAUNCH_CALLER_ID = "launch";

/**
 * The `launch` authenticator: the single per-launch token of the desktop sidecar, read from the environment at each use and
 * compared in constant time. It is valid for this process only (the variable is the shell's, made at launch), carries every scope
 * (`*`) and acts as `{ id: launch, kind: user }` in the configured tenant.
 */
export class LaunchAuthenticator implements IAuthenticator {
  readonly name = "launch";

  constructor(
    private readonly options: LaunchOptions,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  /** Whether the variable holds a token (what `doctor` warns of when it does not). */
  get configured(): boolean {
    return (this.env[this.options.tokenEnv] ?? "") !== "";
  }

  recognises(credential: IAuthCredential): boolean {
    return parseApiToken(credential.token)?.id === LAUNCH_TOKEN_ID;
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const expected = this.env[this.options.tokenEnv] ?? "";
    // compared even when the variable is empty, so the time does not say whether it is set
    const same = constantTimeEqual(credential.token, expected);
    if (expected === "" || !same) {
      return refusal(AiErrorCode.AuthInvalid);
    }
    return {
      ok: true,
      caller: AiCallerSchema.parse({ id: LAUNCH_CALLER_ID, kind: AiCallerKind.User }),
      tenant: this.options.tenant,
      scopes: ["*"],
      tokenId: null,
      by: this.name,
    };
  }
}
