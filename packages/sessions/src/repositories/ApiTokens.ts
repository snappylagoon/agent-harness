import type { ApiToken, ApiTokenInfo } from "../records";

export interface IApiTokens {
  create(token: ApiToken): Promise<void>;

  getForAuth(id: string): Promise<ApiToken | null>;

  list(tenant: string, options?: { readonly callerId?: string }): Promise<ApiTokenInfo[]>;

  touch(id: string, at: Date): Promise<void>;

  revoke(id: string, at: Date): Promise<boolean>;
}
