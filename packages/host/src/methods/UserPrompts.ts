import { UserPromptErrorCode, USER_PROMPT_NAME } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { UserPromptOrigin } from "@agent-harness/kernel";
import type { ICommandArgument, IUserPromptEntry, RegistryKey } from "@agent-harness/kernel";
import {
  DEFAULT_USER_PROMPT_POLICY,
  UserPromptRefused,
  UserPromptStanding,
  buildUserPromptCatalogue,
  expandUserPrompt,
  parseUserPromptFile,
  parseUserPromptMarkdown,
  userPromptArgumentHint,
  userPromptDisabledReason,
  writeFileAtomic,
} from "@agent-harness/plugin-prompts";
import type { IUserPromptPolicy, IUserPromptRow, IUserPromptSource } from "@agent-harness/plugin-prompts";
import type { UserPromptsFiles } from "@agent-harness/plugin-prompts/UserDirectory";
import type { PromptRendered, Session } from "@agent-harness/sessions";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused, effectiveUserPromptSettings, loadSession } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import type { IHost } from "../Host";
import { sessionWorkspace } from "../Workspace";

export type UserPromptListed = {
  readonly id: string;
  readonly name: string;
  readonly namespace: string | null;
  readonly description: string;
  readonly arguments: readonly ICommandArgument[];
  readonly argumentHint: string;
  readonly plugin: string | null;
  readonly origin: string;
  readonly canEdit: boolean;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly override: boolean;
  readonly standing: UserPromptStanding;
};

export type UserPromptDetailed = UserPromptListed & {
  readonly template: string;
  readonly fileText: string;
};

export type ImportUserPromptOutput = {
  readonly valid: boolean;
  readonly errors: readonly { readonly path: string; readonly message: string }[];
  readonly preview: {
    readonly name: string;
    readonly description: string;
    readonly arguments: readonly ICommandArgument[];
    readonly argumentHint: string;
    readonly template: string;
    readonly fileText: string;
  } | null;
  readonly exists: boolean;
  readonly saved: UserPromptDetailed | null;
};

export type ListUserPromptsInput = { readonly caller: AiCaller; readonly sessionId?: string | null };
export type UserPromptCallerInput = { readonly caller: AiCaller };
export type SaveUserPromptInput = UserPromptCallerInput & { readonly promptId?: string; readonly text: string };

const filesOf = (host: IHost): UserPromptsFiles | undefined => host.kernel.root.get("userPromptsFiles" as never) as UserPromptsFiles | undefined;

function folderOf(host: IHost): string {
  const folder = host.userPromptsDir;
  if (folder === null) {
    throw new SessionRefused(UserPromptErrorCode.NotConfigured, "this host keeps no folder for the user's prompts: start it with a user prompts folder");
  }
  return folder;
}

export function canEditUserPrompt(host: IHost, entry: IUserPromptEntry): boolean {
  const folder = host.userPromptsDir;
  return folder !== null && entry.origin === UserPromptOrigin.User && entry.file !== undefined && resolve(dirname(entry.file)) === resolve(folder);
}

function workspaceSources(host: IHost, sessionId: string): IUserPromptSource[] {
  const root = host.kernel.root;
  const folder = root.get("userPromptsWorkspace");
  const path = folder === undefined ? null : sessionWorkspace(root, sessionId);
  if (folder === undefined || path === null || !existsSync(path)) {
    return [];
  }
  return folder.read(path).prompts.map(({ id, entry }) => ({ id, entry, plugin: null }));
}

async function stateFor(host: IHost, env: SessionEnv, session: Session | null): Promise<{ readonly catalogue: readonly IUserPromptRow[]; readonly policy: IUserPromptPolicy }> {
  const root = host.kernel.root;
  const settings = session === null ? DEFAULT_USER_PROMPT_POLICY : await effectiveUserPromptSettings(env, session);
  const registered: IUserPromptSource[] = root.userPrompts.list().map(({ id, entry, owner }) => ({ id, entry, plugin: owner ?? null }));
  const files = session !== null && settings.workspace ? workspaceSources(host, session.id) : [];
  return {
    catalogue: buildUserPromptCatalogue([...registered, ...files]),
    policy: { enabled: settings.enabled, disabled: settings.disabled, workspace: settings.workspace },
  };
}

export async function listUserPrompts(host: IHost, input: ListUserPromptsInput): Promise<{ readonly items: readonly UserPromptListed[] }> {
  return await host.withEnv(async (env) => {
    const session = input.sessionId === undefined || input.sessionId === null ? null : await loadSession(env, input.sessionId, input.caller);
    const state = await stateFor(host, env, session);
    return {
      items: state.catalogue.map((row) => {
        const off = userPromptDisabledReason(row, state.policy);
        return {
          id: row.id,
          name: row.name,
          namespace: row.namespace,
          description: row.entry.description,
          arguments: row.entry.arguments ?? [],
          argumentHint: userPromptArgumentHint(row.entry),
          plugin: row.plugin,
          origin: row.origin,
          canEdit: canEditUserPrompt(host, row.entry),
          enabled: off === null,
          disabledReason: off,
          override: row.entry.override === true,
          standing: row.standing,
        };
      }),
    };
  });
}

export async function resolveUserPromptForTurn(
  host: IHost,
  env: SessionEnv,
  session: Session,
  name: string,
  rawArguments: string,
): Promise<PromptRendered | null> {
  const wanted = name.startsWith("!") ? name.slice(1) : name;
  const state = await stateFor(host, env, session);
  const row = state.catalogue.find((one) => one.name === wanted && one.standing === UserPromptStanding.Active) ?? state.catalogue.find((one) => one.name === wanted);
  if (row === undefined || userPromptDisabledReason(row, state.policy) !== null) {
    return null;
  }
  host.kernel.root.provenance.record({ kind: "user_prompt", registry: "userPrompts" satisfies RegistryKey, id: row.id, ref: session.id });
  const expanded = expandUserPrompt(row.entry, rawArguments);
  return { body: expanded.text, argumentKeys: expanded.argumentKeys };
}

type Registered = { readonly id: string; readonly entry: IUserPromptEntry };

const registered = (host: IHost): Registered[] => host.kernel.root.userPrompts.list().map(({ id, entry }) => ({ id, entry }));
const nameOf = (one: Registered): string => one.entry.name ?? one.id;
const stripPrefix = (key: string): string => (key.startsWith("!") || key.startsWith("/") ? key.slice(1) : key);

function find(host: IHost, key: string): Registered {
  const all = registered(host);
  const wanted = stripPrefix(key);
  const found = all.find((one) => one.id === key) ?? all.find((one) => nameOf(one) === wanted);
  if (found === undefined) {
    throw new SessionNotFound(UserPromptErrorCode.NotFound, `no prompt '${key}'`);
  }
  return found;
}

function editable(host: IHost, found: Registered): string {
  if (!canEditUserPrompt(host, found.entry) || found.entry.file === undefined) {
    throw new SessionForbidden(
      UserPromptErrorCode.ReadOnly,
      `'${nameOf(found)}' is not a file of the user's prompts folder and cannot be changed or removed: copy its text into a new prompt to edit it`,
    );
  }
  return found.entry.file;
}

const json = (value: unknown): string => JSON.stringify(value);

export function userPromptFileText(name: string, entry: IUserPromptEntry): string {
  const lines = ["---", `name: ${json(name)}`, `description: ${json(entry.description)}`];
  if (entry.argumentHint !== undefined && entry.argumentHint !== "") {
    lines.push(`argument-hint: ${json(entry.argumentHint)}`);
  }
  if ((entry.arguments ?? []).length > 0) {
    lines.push("arguments:", ...(entry.arguments ?? []).map((one) => `  - ${json(one)}`));
  }
  lines.push("---", entry.template, "");
  return lines.join("\n");
}

const LABEL = "the prompt";

type Read = { readonly name: string; readonly entry: IUserPromptEntry };

function checked(text: string, fallback: string | null): Read {
  const invalid = (why: string): SessionRefused => new SessionRefused(UserPromptErrorCode.Invalid, why);
  let parsedData: Readonly<Record<string, unknown>> = {};
  let read: Read;
  try {
    const raw = parseUserPromptMarkdown(text, LABEL);
    parsedData = raw.data;
    if (fallback === null && parsedData["name"] === undefined) {
      throw invalid("name is needed: give the prompt a name in the front matter (name: my-prompt)");
    }
    const parsed = parseUserPromptFile(text, LABEL, [], fallback ?? "", UserPromptOrigin.User);
    read = { name: parsed.name, entry: parsed.entry };
  } catch (error) {
    if (error instanceof UserPromptRefused) {
      throw invalid(error.message.slice(`${LABEL}: `.length));
    }
    throw error;
  }
  const { name, entry } = read;
  if (!USER_PROMPT_NAME.test(name) || name.includes(":")) {
    throw invalid(`"${name}" has a namespace: a saved prompt is a flat name (lower case letters, digits, - and _)`);
  }
  if (entry.override === true) {
    throw invalid("override: true is not allowed in a saved prompt: remove it");
  }
  if (parsedData["confirm"] === true) {
    throw invalid("confirm: true is not supported in a saved prompt: remove it");
  }
  if (parsedData["model"] !== undefined) {
    throw invalid("model is not supported in a saved prompt: remove it");
  }
  if (parsedData["allowed-tools"] !== undefined) {
    throw invalid("allowed-tools is not supported in a saved prompt: remove it");
  }
  return read;
}

function fileTextOf(host: IHost, found: Registered): string {
  const path = canEditUserPrompt(host, found.entry) ? found.entry.file : undefined;
  return path !== undefined && existsSync(path) ? readFileSync(path, "utf8") : userPromptFileText(nameOf(found), found.entry);
}

async function detailOf(host: IHost, input: UserPromptCallerInput, found: Registered): Promise<UserPromptDetailed> {
  const listed = (await listUserPrompts(host, { caller: input.caller })).items.find((one) => one.id === found.id);
  if (listed === undefined) {
    throw new SessionNotFound(UserPromptErrorCode.NotFound, `no prompt '${found.id}'`);
  }
  return { ...listed, template: found.entry.template, fileText: fileTextOf(host, found) };
}

export async function getUserPrompt(host: IHost, input: UserPromptCallerInput & { readonly promptId: string }): Promise<UserPromptDetailed> {
  return await detailOf(host, input, find(host, input.promptId));
}

export async function saveUserPrompt(host: IHost, input: SaveUserPromptInput): Promise<UserPromptDetailed> {
  const folder = folderOf(host);
  const replacing = input.promptId === undefined ? undefined : find(host, input.promptId);
  const replacingPath = replacing === undefined ? undefined : editable(host, replacing);
  const { name } = checked(input.text, replacingPath === undefined ? null : basename(replacingPath, ".md"));
  const target = resolve(join(folder, `${name}.md`));
  const taken = registered(host).some((one) => nameOf(one) === name && one.id !== replacing?.id) || (existsSync(target) && target !== resolve(replacingPath ?? ""));
  if (taken) {
    throw new SessionConflict(UserPromptErrorCode.Exists, `a prompt named '${name}' already exists`);
  }
  writeFileAtomic(target, input.text);
  if (replacingPath !== undefined && resolve(replacingPath) !== target) {
    rmSync(replacingPath, { force: true });
  }
  filesOf(host)?.refresh();
  const written = registered(host).find((one) => one.entry.file !== undefined && resolve(one.entry.file) === target);
  if (written === undefined) {
    throw new SessionNotFound(UserPromptErrorCode.NotFound, `the prompt '${name}' was written but is not listed: see the console for the file's refusal`);
  }
  return await detailOf(host, input, written);
}

export function deleteUserPrompt(host: IHost, promptId: string): Record<string, never> {
  folderOf(host);
  rmSync(editable(host, find(host, promptId)), { force: true });
  filesOf(host)?.refresh();
  return {};
}

export async function importUserPrompt(host: IHost, input: UserPromptCallerInput & { readonly text: string; readonly save?: boolean }): Promise<ImportUserPromptOutput> {
  let read: Read;
  try {
    read = checked(input.text, null);
  } catch (error) {
    if (error instanceof SessionRefused) {
      return { valid: false, errors: [{ path: "", message: error.message }], preview: null, exists: false, saved: null };
    }
    throw error;
  }
  const { name, entry } = read;
  const exists = registered(host).some((one) => nameOf(one) === name);
  const saved = input.save === true ? await saveUserPrompt(host, { caller: input.caller, text: input.text }) : null;
  const preview = { name, description: entry.description, arguments: entry.arguments ?? [], argumentHint: entry.argumentHint ?? "", template: entry.template, fileText: input.text };
  return { valid: true, errors: [], preview, exists, saved };
}

export function exportUserPrompt(host: IHost, promptId: string): { readonly text: string; readonly fileName: string } {
  const found = find(host, promptId);
  const name = nameOf(found);
  const written = fileTextOf(host, found);
  const named = written !== "" && parseUserPromptMarkdown(written, LABEL).data["name"] !== undefined;
  return { text: named ? written : userPromptFileText(name, found.entry), fileName: `${name.replaceAll(":", "-")}.md` };
}
