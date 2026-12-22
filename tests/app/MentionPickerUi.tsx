import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { dismissToasts } from "@agent-harness/app/lib/Toast";

import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { MENTION_WAIT_MS } from "@agent-harness/app/features/chat/MentionSearchState";
import type { AgentClient } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, waitFor, within } from "./Dom";
import { body, chat, type } from "./ComposerUi";


type Find = AgentClient["files"]["find"];
type FindParams = Parameters<Find>[0];
type Hit = Awaited<ReturnType<Find>>["items"][number];

const hit = (kind: Hit["kind"], path: string): Hit => ({ name: path.split("/").pop() ?? path, path, dir: path.slice(0, path.lastIndexOf("/")), kind, root: "/w" });
const FIXTURE: readonly Hit[] = [hit("file", "/w/src/app.ts"), hit("folder", "/w/app"), hit("file", "/w/my notes.md")];
const fixture = async (params: FindParams) => ({
  items: FIXTURE.filter((item) => item.name.includes(params.query) && (params.kind === undefined || item.kind === params.kind)),
  truncated: false,
});

async function mentionChat(find: (params: FindParams) => ReturnType<Find> = fixture) {
  const demo = createDemoBackend({ validate: true });
  const calls: FindParams[] = [];
  const client = new Proxy(demo.client, {
    get: (target, key) =>
      key === "files"
        ? {
            ...target.files,
            find: async (params: FindParams) => {
              calls.push(params);
              return find(params);
            },
          }
        : Reflect.get(target, key),
  });
  const connection: Connection = { mode: "demo", client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  return { ...(await chat(false, [], { connection })), calls };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const afterWait = () => wait(MENTION_WAIT_MS + 150);
const names = (label: string) => within(body().getByRole("listbox", { name: label })).getAllByRole("option").map((option) => option.querySelector("span.font-mono, span.font-medium")?.textContent ?? "");
const files = () => names("Files and folders");
const key = (box: HTMLElement, name: string) => fireEvent.keyDown(box, { key: name });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

export function mentionPickerTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    dismissToasts();
  });

  describe("the @ picker: the search states", () => {
    test("a query waits, shows the searching row, then lists the hits", async () => {
      const held = deferred<Awaited<ReturnType<Find>>>();
      const ui = await mentionChat(() => held.promise);
      type(ui.box, "@app");
      await waitFor(() => body().getByText("Searching"));
      held.resolve(await fixture({ query: "app" }));
      await waitFor(() => expect(files()).toEqual(["app.ts", "app"]));
    });

    test("a query that matches nothing says so", async () => {
      const ui = await mentionChat();
      type(ui.box, "@zzz");
      await waitFor(() => body().getByText("No file or folder matches."));
    });

    test("a failed search shows the error with Retry, which asks again", async () => {
      let first = true;
      const ui = await mentionChat(async (params) => {
        if (first) {
          first = false;
          throw new Error("search broke");
        }
        return fixture(params);
      });
      type(ui.box, "@app");
      await waitFor(() => body().getByText("search broke"));
      fireEvent.click(body().getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(files()).toEqual(["app.ts", "app"]));
      expect(ui.calls).toHaveLength(2);
    });
  });

  describe("the @ picker: icons", () => {
    test("a file row has the icon of its extension, a folder row the folder", async () => {
      const ui = await mentionChat();
      type(ui.box, "@app");
      await waitFor(() => expect(files()).toEqual(["app.ts", "app"]));
      const [file, folder] = within(body().getByRole("listbox", { name: "Files and folders" })).getAllByRole("option");
      expect(file!.querySelector("svg.lucide-file-code")).not.toBeNull();
      expect(folder!.querySelector("svg.lucide-folder")).not.toBeNull();
    });
  });

  describe("the @ picker: requests", () => {
    test("typing fast sends one request, after the wait", async () => {
      const ui = await mentionChat();
      for (const text of ["@a", "@ap", "@app"]) {
        type(ui.box, text);
      }
      expect(ui.calls).toHaveLength(0);
      await waitFor(() => expect(ui.calls).toHaveLength(1));
      await afterWait();
      expect(ui.calls.map((call) => call.query)).toEqual(["app"]);
    });

    test("an answer of an older query is ignored", async () => {
      const slow = deferred<Awaited<ReturnType<Find>>>();
      const ui = await mentionChat((params) => (params.query === "a" ? slow.promise : fixture(params)));
      type(ui.box, "@a");
      await waitFor(() => expect(ui.calls).toHaveLength(1));
      type(ui.box, "@my");
      await waitFor(() => expect(files()).toEqual(["my notes.md"]));
      slow.resolve({ items: [hit("file", "/w/old.ts")], truncated: false });
      await wait(60);
      expect(files()).toEqual(["my notes.md"]);
    });

    test.each([
      ["Escape", (box: HTMLElement) => key(box, "Escape")],
      ["blur", (box: HTMLElement) => fireEvent.blur(box)],
    ])("%s before the wait ends sends nothing", async (_name, leave) => {
      const ui = await mentionChat();
      type(ui.box, "@app");
      leave(ui.box);
      await afterWait();
      expect(ui.calls).toHaveLength(0);
    });

    test.each<[string, FindParams["kind"], string[]]>([
      ["@a", undefined, ["app.ts", "app"]],
      ["@file:a", "file", ["app.ts"]],
      ["@folder:a", "folder", ["app"]],
    ])("%s asks for kind %s", async (text, kind, expected) => {
      const ui = await mentionChat();
      type(ui.box, text);
      await waitFor(() => expect(files()).toEqual(expected));
      expect(ui.calls[0]?.kind).toBe(kind);
    });

    test("an address in the middle of a word opens nothing", async () => {
      const ui = await mentionChat();
      type(ui.box, "a@b");
      await afterWait();
      expect(body().queryByRole("listbox")).toBeNull();
      expect(ui.calls).toHaveLength(0);
    });
  });

  describe("the @ picker: choosing", () => {
    test.each([
      ["@app.ts", "@/w/src/app.ts "],
      ["@my", '@"/w/my notes.md" '],
    ])("Enter on %s inserts the path and sends nothing", async (text, draft) => {
      const ui = await mentionChat();
      type(ui.box, text);
      await waitFor(() => expect(files().length).toBeGreaterThan(0));
      key(ui.box, "Enter");
      await waitFor(() => expect((ui.box as HTMLTextAreaElement).value).toBe(draft));
      expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(0);
    });
  });

  describe("the / picker: scopes", () => {
    test.each([
      ["/s:", (name: string) => name.startsWith("$")],
      ["/skill:", (name: string) => name.startsWith("$")],
      ["/p:", (name: string) => name.startsWith("!")],
      ["/c:", (name: string) => name.startsWith("/")],
      ["/cmd:", (name: string) => name.startsWith("/")],
    ])("%s lists only its own kind", async (text, own) => {
      const ui = await mentionChat();
      type(ui.box, text);
      await waitFor(() => expect(names("Commands").length).toBeGreaterThan(0));
      expect(names("Commands").every(own)).toBe(true);
    });

    test("/f: unifies file mentions and references under the slash menu", async () => {
      const ui = await mentionChat();
      type(ui.box, "/f:app");
      await waitFor(() => expect(files()).toEqual(["app.ts", "app"]));
    });

    test("a bare slash lists Skills, Prompts and Commands under headings in order", async () => {
      const ui = await mentionChat();
      type(ui.box, "/");
      await waitFor(() => expect(names("Commands").some((name) => name.startsWith("$"))).toBe(true));
      expect(names("Commands").some((name) => name.startsWith("!"))).toBe(true);
      expect(names("Commands").some((name) => name.startsWith("/"))).toBe(true);
      const headings = [...body().getByRole("listbox", { name: "Commands" }).querySelectorAll("[cmdk-group-heading]")].map((el) => el.textContent);
      expect(headings).toEqual(["Skills", "Prompts", "Commands"]);
    });

    test("choosing a skill from the slash list inserts $name", async () => {
      const ui = await mentionChat();
      type(ui.box, "/skill:house");
      await waitFor(() => expect(names("Commands")).toEqual(["$house-style"]));
      key(ui.box, "Enter");
      await waitFor(() => expect((ui.box as HTMLTextAreaElement).value).toBe("$house-style "));
    });
  });
}
