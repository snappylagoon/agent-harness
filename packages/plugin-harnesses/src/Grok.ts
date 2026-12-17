import { AcpHarness, GROK_DIALECT } from "@agent-harness/harnesses";
import type { AcpHarnessOptions } from "@agent-harness/harnesses";
import { envSecretResolver } from "@agent-harness/core/bindings/index";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { failedEnd } from "@agent-harness/agent/harness/Host";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";
import { harnessPlugin } from "./Support";
import type { IHarnessPluginOptions } from "./Support";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Resolve = (reference: string) => Promise<string>;

/**
 * `AcpHarness` for Grok. On the API-key route the key is resolved when a turn starts (never when the harness is built, so it is not
 * held while idle), given to the child's environment as `XAI_API_KEY`, and forgotten when the turn ends. A reference that names nothing
 * ends the turn failed (`secret_not_found`); the message names the reference, never a value.
 */
class GrokHarness extends AcpHarness {
  constructor(
    private readonly keyed: Mutable<AcpHarnessOptions>,
    private readonly resolveKey: (() => Promise<string>) | null,
  ) {
    super(keyed);
  }

  override async *signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined> {
    if (this.resolveKey !== null) {
      try {
        this.keyed.apiKey = await this.resolveKey();
      } catch (error) {
        yield failedEnd(AiErrorCode.SecretNotFound, error instanceof Error ? error.message : "the API key secret could not be resolved");
        return;
      }
    }
    try {
      yield* super.signals(context, step);
    } finally {
      this.keyed.apiKey = null;
    }
  }
}

/** The resolver for a plugin row: the `secrets` service when it is mounted, else `secret:env:NAME` from the process environment. */
function resolverOf(services: Readonly<Record<string, unknown>>): Resolve {
  const store = (services.secrets as { store?: { resolve(ref: string, scope: { tenant: string; callerId: null }): Promise<string> } } | undefined)?.store;
  if (store === undefined) {
    return envSecretResolver;
  }
  const tenant = typeof services.tenant === "string" ? services.tenant : "default";
  return (reference) => store.resolve(reference, { tenant, callerId: null });
}

/**
 * The Grok harness from a turn's options. Routes:
 * - the person's own login (`grok login`, cached by the CLI): the ambient route, so it needs `allowAmbientLogin: true` on the row;
 * - an API key: `apiKeySecret` names a `secret:` reference; no flag needed.
 * With neither the harness refuses to be built. The agent's model is not forwarded (the CLI picks its own).
 */
export function grokHarness(options: Readonly<Record<string, unknown>>, plugin: IHarnessPluginOptions): AcpHarness {
  if (plugin.allowAmbientLogin !== true && plugin.apiKeySecret === undefined) {
    throw new HarnessRouteError(
      GROK_DIALECT.harness,
      `the harness "${GROK_DIALECT.harness}" would use the grok CLI's own login: set allowAmbientLogin: true on its plugin row, or name an API key with apiKeySecret (a secret: reference)`,
    );
  }
  const config: Mutable<AcpHarnessOptions> = {
    dialect: GROK_DIALECT,
    cwd: String(options.cwd ?? "."),
    ...(plugin.command === undefined ? {} : { command: plugin.command }),
    ...(options.resume ? { options: { resume: options.resume } } : {}),
  };
  const reference = plugin.apiKeySecret;
  const services = (options.services ?? {}) as Readonly<Record<string, unknown>>;
  return new GrokHarness(config, reference === undefined ? null : () => resolverOf(services)(reference));
}

/** The grok CLI as the loop over ACP (`grok agent stdio`), registered as `grok`. Needs the person's own `grok` install and login. */
export default harnessPlugin({
  name: GROK_DIALECT.harness,
  description: "the grok CLI as the loop, over ACP, on the person's own login",
  capabilities: new AcpHarness({ dialect: GROK_DIALECT, cwd: "." }).capabilities,
  build: (options, plugin) => grokHarness(options, plugin),
});
