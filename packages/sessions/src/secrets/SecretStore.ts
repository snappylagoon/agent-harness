
export interface ISecretRef {
  readonly raw: string;
  readonly scheme: string;
  readonly path: string;
}

const REFERENCE = /^secret:([a-z][a-z0-9_-]*):(.+)$/;

export function parseSecretRef(value: string): ISecretRef | null {
  const match = REFERENCE.exec(value.trim());
  if (match === null) {
    return null;
  }
  const scheme = match[1] as string;
  const path = (match[2] as string).trim();
  return path === "" ? null : { raw: value.trim(), scheme, path };
}

export function isSecretRef(value: string): boolean {
  return parseSecretRef(value) !== null;
}

export interface ISecretScope {
  readonly tenant: string;
  readonly callerId?: string | null;
}

export interface ISecretProvider {
  readonly scheme: string;
  resolve(ref: ISecretRef, scope: ISecretScope): Promise<string | null>;
}

export interface ISecretStore {
  resolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string>;
  tryResolve(ref: string | ISecretRef, scope: ISecretScope): Promise<string | null>;
  schemes(): readonly string[];
}

export interface ISecretRedactor {
  register(name: string, value: string): boolean;
  scrub(text: string): string;
}

export type SecretErrorCode =
  | "secret_not_found"
  | "secret_store_unavailable"
  | "bad_secret_reference"
  | "plaintext_secret_refused"
  | "gateway_sign_in_required";

export class SecretError extends Error {
  constructor(
    readonly code: SecretErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SecretError";
  }
}
