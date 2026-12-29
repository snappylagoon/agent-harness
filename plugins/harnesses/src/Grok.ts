import { AcpHarness, CliName, GROK_DIALECT, cliRuntime } from "@agent-harness/plugin-sdk";
import type { AcpHarnessOptions } from "@agent-harness/plugin-sdk";
import { envSecretResolver } from "@agent-harness/plugin-sdk";
import { AiErrorCode } from "@agent-harness/plugin-sdk";
import { failedEnd, type IAiHarnessServices, type AiHarnessSignal, type AiAgentContext } from "@agent-harness/plugin-sdk";
import { HarnessRouteError } from "./Errors";
import { harnessPlugin, nativeHarnessStateDir } from "./Support";
import type { IHarnessPluginOptions } from "./Support";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Resolve = (reference: string) => Promise<string>;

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

function resolverOf(services: Readonly<Record<string, unknown>>): Resolve {
  const store = (services.secrets as { store?: { resolve(ref: string, scope: { tenant: string; callerId: null }): Promise<string> } } | undefined)?.store;
  if (store === undefined) {
    return envSecretResolver;
  }
  const tenant = typeof services.tenant === "string" ? services.tenant : "default";
  return (reference) => store.resolve(reference, { tenant, callerId: null });
}

export function grokHarness(options: Readonly<Record<string, unknown>>, plugin: IHarnessPluginOptions): AcpHarness {
  if (plugin.allowAmbientLogin !== true && plugin.apiKeySecret === undefined) {
    throw new HarnessRouteError(
      GROK_DIALECT.harness,
      `the harness "${GROK_DIALECT.harness}" would use the grok CLI's own login: set allowAmbientLogin: true on its plugin row, or name an API key with apiKeySecret (a secret: reference)`,
    );
  }
  // The desktop engine has no PATH: find grok at run time and give it a PATH (the dialect still filters the environment).
  const runtime = cliRuntime(CliName.Grok);
  const command = plugin.command ?? runtime.command;
  const config: Mutable<AcpHarnessOptions> = {
    dialect: GROK_DIALECT,
    cwd: String(options.cwd ?? "."),
    ...(command === null ? {} : { command }),
    processEnv: { ...process.env, ...runtime.env },
    stateDir: nativeHarnessStateDir(options, plugin, GROK_DIALECT.harness),
    options: {
      resume: options.resume,
      resumeCwd: options.resumeCwd ?? options.resume_cwd,
      replayHistory: options.replayHistory,
      replayFromMessageId: options.replayFromMessageId,
    },
  };
  const reference = plugin.apiKeySecret;
  const services = (options.services ?? {}) as Readonly<Record<string, unknown>>;
  return new GrokHarness(config, reference === undefined ? null : () => resolverOf(services)(reference));
}

export default harnessPlugin({
  name: GROK_DIALECT.harness,
  description: "the grok CLI as the loop, over ACP, on the person's own login",
  capabilities: new AcpHarness({ dialect: GROK_DIALECT, cwd: "." }).capabilities,
  build: (options, plugin) => grokHarness(options, plugin),
});
