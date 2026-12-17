import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { localCaller, localTransport } from "@agent-harness/api";
import type { ApiCaller } from "@agent-harness/api";
import { AiCallerSchema } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { LocalTranscriber } from "@agent-harness/core/LocalTranscriber";
import { ModelLibrary } from "@agent-harness/host";
import { HarnessProbe } from "@agent-harness/harnesses";
import { createClient, createLocalClient } from "@agent-harness/client-sdk/index";
import type { AgentClient } from "@agent-harness/client-sdk/index";
import { METHODS, toWire } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";
import { OwnerOnly, createVisibility } from "@agent-harness/sessions/Access";
import type { Visibility } from "@agent-harness/sessions/Access";
import { newSessionTypeSettings } from "@agent-harness/sessions/records";
import type { IAuth, IAuthCredential, IAuthRefusal, IAuthResult } from "@agent-harness/sessions/auth/Authenticator";

import { Frames, cleanup, startServer } from "../api/Support";
import type { Running } from "../api/Support";

export { cleanup };

// The world of the conformance suite: one real server (a free port, the fake provider, a libSQL temp store, a file store and a trace folder)
// and the people who call it. `root` administers the tenant; `carol` has a token of another tenant; `only(scope)` holds one scope.

export const person = (id: string): AiCaller => AiCallerSchema.parse({ id });
export const PEOPLE = { ann: person("ann"), root: person("root"), bob: person("bob"), carol: person("carol") } as const;
export type Who = keyof typeof PEOPLE;

const TENANT_OF: Record<Who, string> = { ann: "default", root: "default", bob: "default", carol: "other" };
const ONLY = /^agha_only_([a-z_:]+)_secret$/;

/** The token of a person (every scope), or of ann holding one scope. */
export const tokenOf = (who: Who): string => `agha_${who}_secret`;
export const onlyToken = (scope: string): string => `agha_only_${scope}_secret`;

const auth: IAuth = {
  authenticators: () => ["conformance"],
  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const only = ONLY.exec(credential.token);
    const who = (Object.keys(PEOPLE) as Who[]).find((name) => credential.token === tokenOf(name));
    if (only === null && who === undefined) {
      return { ok: false, code: "auth_invalid", message: "unknown token" };
    }
    const caller = who === undefined ? PEOPLE.ann : PEOPLE[who];
    return { ok: true, caller, tenant: who === undefined ? "default" : TENANT_OF[who], scopes: only === null ? ["*"] : [only[1]!], tokenId: credential.token, by: "conformance" };
  },
};

/** The default policy, with `root` seeing every session of the tenant (a tenant administrator). */
class WithAdmin extends OwnerOnly {
  constructor() {
    super("default");
  }

  override visibility(caller: AiCaller): Visibility {
    return caller.id === PEOPLE.root.id ? createVisibility({ everything: true, tenant: "default" }) : super.visibility(caller);
  }
}

/** The ids the cases use, made once by `seed`. */
export type Ids = { session: string; turn: string; userMessage: string; assistantMessage: string; file: string; fact: string; seqs: number[] };

export type World = {
  readonly running: Running;
  readonly url: string;
  readonly ids: Ids;
  /** An SDK client over REST as `who` (or with a token of its own). */
  rest(who: Who | { readonly token: string }): AgentClient;
  /** The in-process client over the server's dispatcher, as `who`. */
  local(who: Who): AgentClient;
  /** A raw socket, authenticated. */
  socket(who: Who | { readonly token: string }): Promise<Frames>;
};

const tokenFor = (who: Who | { readonly token: string }): string => (typeof who === "string" ? tokenOf(who) : who.token);
const apiCaller = (who: Who): ApiCaller => ({ ...localCaller(PEOPLE[who], TENANT_OF[who]), tokenId: null });

/** Read a turn's feed to its end (the turn is over when `feed.end` comes). */
export async function settle(client: AgentClient, sessionId: string, turnId: string): Promise<number[]> {
  const seqs: number[] = [];
  for await (const event of client.turns.follow({ sessionId, turnId })) {
    const { kind, seq } = (event as { e: { kind: string; seq?: unknown } }).e;
    if (kind !== "feed.end" && typeof seq === "number") {
      seqs.push(seq);
    }
  }
  return seqs;
}

/** `fake` is laid over the options of the scripted fake provider (for example `embedModel`). */
export async function startWorld(fake: Record<string, unknown> = {}): Promise<World> {
  // dictation: a fake engine port, and a model manager on a temp folder whose fetch never reaches the network (the model is not downloaded)
  const dataDir = mkdtempSync(join(tmpdir(), "conf-speech-"));
  const noFetch = (async () => {
    throw new Error("no network in the conformance world");
  }) as unknown as typeof fetch;
  const localTranscriber: LocalTranscriber = { availability: () => ({ available: false, reason: "the model is not downloaded" }), transcribe: async () => "" };
  const speech = { models: new ModelLibrary({ dataDir, fetch: noFetch }), dataDir };
  // no vendor CLI is found: the probe never runs a real executable of the machine
  const harnesses = { probe: new HarnessProbe({ resolve: () => null }) };
  const running = await startServer({ auth, access: new WithAdmin(), localTranscriber, speech, harnesses }, {}, fake);
  // the chat type keeps facts for their owner, so a fact can be added by hand
  const latest = await running.host.withEnv((env) => env.uow.sessionTypes.latestSettings("chat"));
  await running.host.withEnv((env) =>
    env.uow.sessionTypes.addSettings(newSessionTypeSettings({
        sessionType: "chat",
        version: (latest?.version ?? 0) + 1,
        config: { ...latest?.config, operations: { ...latest?.config.operations, memory: { options: { visibility: "owner" } } } } as never,
        runtime: latest?.runtime ?? null,
      })),
  );
  const rest = (who: Who | { readonly token: string }): AgentClient => createClient({ baseUrl: running.url, token: tokenFor(who) });
  const world: World = {
    running,
    url: running.url,
    ids: {} as Ids,
    rest,
    local(who) {
      const transport = localTransport(running.server.dispatch, apiCaller(who));
      return createLocalClient(transport.dispatch as never, { subscribe: transport.subscribe as never });
    },
    async socket(who) {
      const frames = await Frames.open(running.url);
      const ok = await frames.hello(tokenFor(who));
      if (ok.ctl !== "auth.ok") {
        throw new Error(`the socket was refused: ${JSON.stringify(ok)}`);
      }
      return frames;
    },
  };
  const ann = rest("ann");
  const { session } = await ann.sessions.create({ title: "conformance" });
  const started = await ann.turns.start({ sessionId: session.id, message: "Hello there" });
  const turnId = started.turn!.id;
  const seqs = await settle(ann, session.id, turnId);
  const got = await ann.turns.get({ sessionId: session.id, turnId });
  const file = await ann.files.attach({ sessionId: session.id, name: "note.txt" }, new TextEncoder().encode("one two three"), { contentType: "text/plain" });
  const { memory } = await ann.memory.facts.add({ sessionId: session.id, kind: "preference", statement: "Ann keeps pelicans" });
  Object.assign(world.ids, {
    session: session.id,
    turn: turnId,
    userMessage: got.messages.find((entry) => entry.message.role === "user")!.message.id!,
    assistantMessage: got.messages.find((entry) => entry.message.role === "assistant")!.message.id!,
    file: file.id,
    fact: memory.id,
    seqs,
  });
  return world;
}

/** Params in the SDK's spelling as the wire's, for a raw socket. */
export const wireParams = (method: string, params: Record<string, unknown>): unknown => toWire((METHODS as unknown as Record<string, MethodDef>)[method]!.params, params);
