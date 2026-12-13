// The steps of the live (agentic) WebView2 specs: a real model in the real app is asked in plain language, a person approves through the approval card,
// and the result is read from places the agent does not write: the live DOM, `ui.plugins.list`, the files on disk and the tool-call records of the sessions.
// The agent's own final text is never an assertion. Without `AGH_E2E_MODEL` a live spec prints PENDING and exits 0: it never falls back to the scripted model.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "playwright-core";

import { connectClient } from "./Client";
import type { AppClient } from "./Client";
import { assert, Checks, liveModel, MODEL_ENV, modelChanges, runSpec, sessionIdOf, setPermission } from "./Steps";
import type { Run } from "./Steps";
import { cleanupAll, makeRepo, sendMessage } from "./support/Index";

export { MODEL_ENV };
/** The most one live spec may run (cost control); a wait that is still going at the end prints `STALE:` and the spec fails. */
export const SPEC_LIMIT_MS = 10 * 60_000;

export type Live = { readonly model: string; readonly started: number; /** A folder the spec sets: the session records are written there as records.json when a wait goes stale. */ dumpTo?: string };
export type ToolRecord = { readonly session: string; readonly agent: string; readonly name: string; readonly state: string; readonly input: unknown };

/** The body of a live spec: PENDING (exit 0) without the model variable, then the same rules as `runSpec`, with the 10 minute limit and checks that keep going. */
export async function runLiveSpec(name: string, body: (checks: Checks, live: Live) => Promise<void>): Promise<never> {
  const model = liveModel();
  if (model === "") {
    console.log(`PENDING ${name}: ${MODEL_ENV} is not set to a <provider>:<offering> model other than the scripted one (for example bedrock-eu:eu.anthropic.claude-haiku-5-5); a live spec never uses the scripted model`);
    process.exit(0);
  }
  const live: Live = { model, started: Date.now() };
  const limit = setTimeout(() => {
    console.error(`STALE: spec ${name} ran over ${SPEC_LIMIT_MS / 60_000} minutes`);
    cleanupAll();
    process.exit(1);
  }, SPEC_LIMIT_MS);
  limit.unref();
  console.log(`live[${name}]: model ${model}; AWS credentials from the ambient environment (${process.env["AWS_PROFILE"] === undefined ? "no AWS_PROFILE" : "AWS_PROFILE set"})`);
  return await runSpec(
    name,
    async (checks) => {
      try {
        await body(checks, live);
      } finally {
        await checks.check("no \"Model changed\" notice in any chat (the host default is the model under test)", async () => assertNoModelChange(live));
      }
    },
    { keepGoing: true },
  );
}

/** Milliseconds left of the spec's limit, less a margin so a wait can print its STALE line and the spec can clean up. */
const remaining = (live: Live): number => Math.max(5_000, live.started + SPEC_LIMIT_MS - 20_000 - Date.now());

/** A new chat on the live model (and in `project` when given), opened in the window, with Full access so that only the install gate asks. */
export async function openLiveChat(page: Page, app: AppClient, live: Live, options: { project?: string; title?: string } = {}): Promise<string> {
  const made = await app.client.sessions.create({ labels: { model: live.model }, ...(options.project === undefined ? {} : { project: options.project }), ...(options.title === undefined ? {} : { title: options.title }) });
  const id = made.session.id;
  await page.evaluate(`location.hash = ${JSON.stringify(`#/sessions/${id}`)}`);
  await page.getByRole("textbox", { name: "Message", exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await sessionIdOf(page), id);
  await setPermission(page, "Full access");
  return id;
}

/**
 * A project chat, the real flow (a chat of the Projects segment, so the orchestrator files an issue first and delegates to the builder): makes a project of one
 * git repo under the run's seed folder and opens a chat in it on the live model. Returns the project and the chat.
 */
export async function openProjectChat(page: Page, app: AppClient, live: Live, run: Run, name: string): Promise<{ project: string; chat: string }> {
  const repo = makeRepo(run.seed, name);
  const project = await app.client.projects.create({ name, repos: [repo] });
  const chat = await openLiveChat(page, app, live, { project: project.id, title: `${name} chat` });
  return { project: project.id, chat };
}

/** Connect the client of the app (and remember it: the end of the spec asks every session of it for a model change). */
export async function connect(page: Page): Promise<AppClient> {
  const app = await connectClient(page);
  connected.push(app);
  return app;
}

const connected: AppClient[] = [];

/** Fails when any turn of any session of the connected apps carries a "Model changed" separator: the model flipped between turns (a session or delegate fell back to the host default). */
async function assertNoModelChange(live: Live): Promise<void> {
  const found: string[] = [];
  for (const app of connected) {
    try {
      const listed = (await app.client.sessions.list({})) as unknown as { items: Loose[] };
      for (const session of listed.items) {
        const transcript = (await app.client.sessions.transcript({ sessionId: String(session["id"]) })) as unknown as { items: Parameters<typeof modelChanges>[0] };
        found.push(...modelChanges(transcript.items).map((change) => `${String(session["id"]).slice(0, 8)}: ${change}`));
      }
    } catch (error) {
      console.log(`live: could not read the sessions of an app that is gone (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  assert.equal(found.length, 0, `the model changed between turns (live model ${live.model}): ${found.join("; ")}`);
}

type Loose = Record<string, unknown>;

/** Every tool call of every session of the app (the chat and the sessions of its delegates), from the session records. */
export async function toolRecords(app: AppClient): Promise<ToolRecord[]> {
  const listed = (await app.client.sessions.list({})) as unknown as { items: Loose[] };
  const records: ToolRecord[] = [];
  for (const session of listed.items) {
    const id = String(session["id"]);
    const transcript = (await app.client.sessions.transcript({ sessionId: id })) as unknown as { items: { toolCalls: { state: string; call: { name: string; input: unknown } }[] }[] };
    for (const turn of transcript.items) {
      for (const one of turn.toolCalls) {
        records.push({ session: id.slice(0, 8), agent: session["parentSessionId"] === null || session["parentSessionId"] === undefined ? "chat" : "delegate", name: one.call.name, state: String(one.state), input: one.call.input });
      }
    }
  }
  return records;
}

const summary = (records: readonly ToolRecord[]): string => records.map((one) => `${one.agent}:${one.name}(${one.state})`).join(", ") || "no tool calls yet";

/** Write every session's transcript to <live.dumpTo>/records.json for the report on a failure. */
export async function dumpRecords(app: AppClient, live: Live): Promise<void> {
  if (live.dumpTo === undefined) {
    return;
  }
  try {
    const listed = (await app.client.sessions.list({})) as unknown as { items: Loose[] };
    const all: unknown[] = [];
    for (const session of listed.items) {
      all.push({ session, transcript: await app.client.sessions.transcript({ sessionId: String(session["id"]) }) });
    }
    writeFileSync(join(live.dumpTo, "records.json"), JSON.stringify(all, null, 2));
    console.error("records of " + listed.items.length + " session(s) written to " + join(live.dumpTo, "records.json"));
  } catch (error) {
    console.error("could not write the records: " + (error instanceof Error ? error.message : String(error)));
  }
}

/** What the agent actually did, for a failure report and the progress lines. */
export async function trail(app: AppClient): Promise<string> {
  return summary(await toolRecords(app).catch(() => []));
}

/** The id of a delegate chat that has a tool call still waiting (not succeeded, failed or denied), or null. */
async function delegateWaiting(app: AppClient): Promise<string | null> {
  const listed = (await app.client.sessions.list({}).catch(() => ({ items: [] }))) as unknown as { items: Loose[] };
  for (const session of listed.items) {
    if (session["parentSessionId"] === null || session["parentSessionId"] === undefined) continue;
    const id = String(session["id"]);
    const transcript = (await app.client.sessions.transcript({ sessionId: id }).catch(() => ({ items: [] }))) as unknown as { items: { toolCalls: { state: string }[] }[] };
    if (transcript.items.some((turn) => turn.toolCalls.some((one) => one.state !== "succeeded" && one.state !== "failed" && one.state !== "denied"))) return id;
  }
  return null;
}

export type Driven<T> = { readonly result: T; readonly asks: string[] };

/**
 * Wait for `done` to give a value, approving every approval card on the way (as the person would) and printing a progress line every 30 seconds with
 * what the agent has done. `nudge` is a message sent when nothing changed for `nudgeAfterMs` (a person answering "yes, keep it").
 * Prints `STALE: <label>` and the agent's trail before it throws.
 */
export async function driveUntil<T>(
  page: Page,
  app: AppClient,
  live: Live,
  label: string,
  done: () => Promise<T | false | null | undefined>,
  options: { timeoutMs?: number; nudge?: { text: string; afterMs: number; times: number; when: () => Promise<boolean> } } = {},
): Promise<Driven<T>> {
  const asks: string[] = [];
  const begin = Date.now();
  let lastProgress = begin;
  let lastChange = begin;
  let nudges = 0;
  let waitingSince: number | null = null;
  let lastAway = 0;
  const rootUrl = page.url();
  const timeout = Math.min(options.timeoutMs ?? 8 * 60_000, remaining(live));
  while (Date.now() - begin < timeout) {
    const card = page.locator('[data-ask="approval"]').first();
    if (await card.isVisible().catch(() => false)) {
      const approve = card.getByRole("button", { name: "Approve", exact: true });
      if (await approve.isEnabled().catch(() => false)) {
        const seen = (await card.innerText()).trim();
        await approve.click({ timeout: 5_000 }).then(
          () => asks.push(seen),
          () => undefined,
        );
        lastChange = Date.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    const value = await done().catch(() => false);
    if (value) {
      return { result: value as T, asks };
    }
    const now = Date.now();
    // A delegate's approval card shows in the delegate's own chat, not in an idle root chat (a gap of the app, reported in docs/WEBVIEW2_TESTS.md):
    // when a delegate's tool call has waited 15 s with no card, the person opens the delegate's chat (the sub-agent chip) and answers there.
    const waiting = await delegateWaiting(app);
    waitingSince = waiting === null ? null : (waitingSince ?? now);
    if (waiting !== null && now - waitingSince! >= 15_000 && !page.url().includes(waiting)) {
      console.log(`  [${label}] a delegate waits for an answer and the root chat shows no card: opening the delegate's chat`);
      await page.goto(`${rootUrl.split("#")[0]}#/sessions/${waiting}`).catch(() => undefined);
    } else if (waiting === null && page.url() !== rootUrl && now - (waitingSince ?? now) >= 0 && lastAway !== 0 && now - lastAway >= 5_000) {
      await page.goto(rootUrl).catch(() => undefined);
      lastAway = 0;
    }
    if (waiting !== null) lastAway = now;
    if (now - lastProgress >= 30_000) {
      lastProgress = now;
      console.log(`  [${label}] ${Math.round((now - begin) / 1000)}s, ${asks.length} approval(s); ${await trail(app)}`);
    }
    const nudge = options.nudge;
    if (nudge !== undefined && nudges < nudge.times && now - lastChange >= nudge.afterMs && (await page.getByRole("button", { name: "Send", exact: true }).isVisible().catch(() => false)) && (await nudge.when().catch(() => false))) {
      nudges++;
      lastChange = now;
      console.log(`  [${label}] nothing happened for ${Math.round(nudge.afterMs / 1000)}s: the person says "${nudge.text}"`);
      await sendMessage(page, nudge.text);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  const message = `STALE: ${label}`;
  console.error(`screen: ${(await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(-700)}`);
  if (live.dumpTo !== undefined) await page.screenshot({ path: join(live.dumpTo, "stale.png") }).catch(() => undefined);
  console.error(`${message}. The agent did: ${await trail(app)}`);
  await dumpRecords(app, live);
  throw new Error(message);
}

/** The installed plugins of `ui.plugins.list` (the host's own answer), simplified. */
export async function installed(app: AppClient): Promise<{ id: string; status: string; version: string; entries: { id: string; slot: string }[] }[]> {
  const list = (await app.client.ui.plugins.list()) as unknown as { items: { id: string; status: string; version: string; entries: { id: string; slot: string }[] }[] };
  return list.items;
}

/** The first plugin of `ui.plugins.list` that is active, or false. */
export async function activePlugin(app: AppClient): Promise<{ id: string; version: string; entries: { id: string; slot: string }[] } | false> {
  return (await installed(app)).find((one) => one.status === "active") ?? false;
}

/** The plugin's folder on disk has a manifest (the host wrote it at install, not the agent's say-so). */
export const manifestOnDisk = (run: Run, id: string): boolean => existsSync(join(run.dataDir, "ui-plugins", id, "ui.plugin.json"));

/** Poll until the host serves the plugin's entry in a slot and the person-facing preview is no longer pending: used after an install turn. */
export const waitActive = async (page: Page, app: AppClient, live: Live, label: string, nudgeText: string): Promise<Driven<{ id: string; version: string; entries: { id: string; slot: string }[] }>> =>
  await driveUntil(page, app, live, label, () => activePlugin(app), { nudge: { text: nudgeText, afterMs: 45_000, times: 2, when: async () => (await installed(app)).some((one) => one.status === "preview") } });

/** Assert the agent went through the loop for real: the records show an install and the person was asked for it. */
export async function assertLoop(app: AppClient, asks: readonly string[]): Promise<void> {
  const records = await toolRecords(app);
  const names = records.map((one) => one.name);
  for (const required of ["ui_plugin_scaffold", "ui_plugin_validate", "ui_plugin_install"]) {
    assert(names.includes(required), `the session records have no ${required} call. The agent did: ${summary(records)}`);
  }
  assert(asks.some((text) => text.includes("ui_plugin_install")), `no approval card asked for ui_plugin_install; the cards were: ${asks.join(" | ").slice(0, 400)}`);
}

