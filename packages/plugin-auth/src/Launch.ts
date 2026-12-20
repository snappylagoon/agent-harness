import { AiCallerKind, AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import type { IAuthCredential, IAuthRefusal, IAuthResult, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import { refusal } from "./Refusal";
import { LAUNCH_TOKEN_ID, constantTimeEqual, parseApiToken } from "./Token";

export type LaunchOptions = {
  readonly tokenEnv: string;
  readonly tenant: string;
};

export const LAUNCH_CALLER_ID = "launch";

export class LaunchAuthenticator implements IAuthenticator {
  readonly name = "launch";

  constructor(
    private readonly options: LaunchOptions,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  get configured(): boolean {
    return (this.env[this.options.tokenEnv] ?? "") !== "";
  }

  recognises(credential: IAuthCredential): boolean {
    return parseApiToken(credential.token)?.id === LAUNCH_TOKEN_ID;
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const expected = this.env[this.options.tokenEnv] ?? "";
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
