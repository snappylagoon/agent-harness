import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { ISecretRedactor } from "../secrets/SecretStore";
import type { SelfEditPreparationReceipt } from "./Prepare";
import { noLinks, trustedSecretFiles } from "./SecretFiles";

/** Values stay in the trusted owner; only an explicitly named operation receives its permitted subset. */
export class SelfEditCredentials {
  private constructor(private readonly permitted: ReadonlyMap<string, string>, private readonly redactor: ISecretRedactor) {}
  static screenOnly(redactor: ISecretRedactor): SelfEditCredentials { return new SelfEditCredentials(new Map(), redactor); }

  static async open(receipt: SelfEditPreparationReceipt, redactor: ISecretRedactor): Promise<SelfEditCredentials> {
    const path = receipt.env.destinationPath;
    await trustedSecretFiles.verify(path, path);
    noLinks(path);
    const before = lstatSync(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const actual = fstatSync(fd);
      if (!actual.isFile() || actual.dev !== before.dev || actual.ino !== before.ino || actual.size > 1024 * 1024) throw new Error("Unsafe credential input");
      const values = parseEnv(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd)));
      const permitted = new Map<string, string>();
      for (const [name, value] of Object.entries(values)) if (value) redactor.register(name, value);
      for (const name of receipt.env.credentialNames) {
        const value = values[name];
        if (!value || !redactor.register(name, value) || /^(?:PATH|HOME|USERPROFILE|SystemRoot|TEMP|TMP|NODE_OPTIONS|BUN_OPTIONS|AGENT_HARNESS_.*|DATABASE_URL|LIBSQL_URL)$/i.test(name)) throw new Error("Unresolved permitted credential");
        permitted.set(name, value);
      }
      return new SelfEditCredentials(permitted, redactor);
    } catch { throw new Error("Trusted credential materialization refused"); }
    finally { closeSync(fd); }
  }

  async use<T>(names: readonly string[], action: (environment: Readonly<Record<string, string>>) => Promise<T>): Promise<T> {
    const environment: Record<string, string> = {};
    for (const name of names) {
      const value = this.permitted.get(name);
      if (value === undefined) throw new Error("Credential is outside the authorized manifest");
      environment[name] = value;
    }
    try { return await action(environment); }
    finally { for (const name of Object.keys(environment)) delete environment[name]; }
  }

  safe(text: string): boolean { return this.redactor.scrub(text) === text; }
}
