import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { offered } from "@agent-harness/app/features/settings/SettingsNav";


afterEach(cleanup);

const PAGE = "#/settings?tab=embeddings";

function world(options: { setFails?: boolean; getFails?: boolean } = {}) {
  const demo = createDemoBackend({ validate: true });
  const calls: Record<string, unknown>[] = [];
  const embedding = demo.client.embedding;
  const get = embedding.get.bind(embedding);
  const set = embedding.set.bind(embedding);
  embedding.get = ((input: never) => (options.getFails === true ? Promise.reject(new Error("This needs the config:admin scope")) : get(input))) as never;
  embedding.set = ((input: Record<string, unknown>) => {
    calls.push(input);
    return options.setFails === true ? Promise.reject(new Error("embedding_probe_failed: the model is down")) : set(input as never);
  }) as never;
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = PAGE;
  render(<App connection={connection} />);
  const body = within(document.body);
  const pick = async (name: RegExp | string) => {
    fireEvent.click(await waitFor(() => body.getByRole("button", { name: "Embedding model" })));
    fireEvent.click(await waitFor(() => body.getByRole("button", { name })));
  };
  const save = () => fireEvent.click(body.getByRole("button", { name: "Save" }));
  return { body, calls, pick, save };
}

describe("the Embeddings page", () => {
  test("it shows none in use, nothing to save and no progress", async () => {
    const { body } = world();
    await waitFor(() => body.getByText("None. Search uses words only."));
    expect((body.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector("[data-slot=embedding-progress]")).toBeNull();
  });

  test("a model is only offered from the embeddings catalogue", async () => {
    const { body } = world();
    fireEvent.click(await waitFor(() => body.getByRole("button", { name: "Embedding model" })));
    await waitFor(() => body.getByRole("button", { name: /^Demo Embed/ }));
    expect(body.queryByRole("button", { name: /Demo Fast/ })).toBeNull();
  });

  test("Save asks first, and nothing is sent until Confirm", async () => {
    const { body, calls, pick, save } = world();
    await pick(/^Demo Embed/);
    save();
    const dialog = await waitFor(() => body.getByRole("alertdialog"));
    expect(dialog.textContent).toContain("words only");
    expect(dialog.textContent).toContain("model tokens");
    expect(calls).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Change and re-embed" }));
    await waitFor(() => expect(calls).toEqual([{ model: "demo:embed", confirm: true }]));
    await waitFor(() => body.getByText("demo:embed, 1024 values per vector"));
    await waitFor(() => expect(document.querySelector("[data-slot=embedding-progress]")?.textContent).toContain("Re-embedding"));
  });

  test("Cancel sends nothing and keeps the pick", async () => {
    const { body, calls, pick, save } = world();
    await pick(/^Demo Embed/);
    save();
    const dialog = await waitFor(() => body.getByRole("alertdialog"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitUntilGone(() => body.queryByRole("alertdialog"));
    expect(calls).toEqual([]);
    expect((body.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("None is a choice that needs no dialog", async () => {
    const { body, calls, pick, save } = world();
    await pick(/^Demo Embed/);
    save();
    fireEvent.click(within(await waitFor(() => body.getByRole("alertdialog"))).getByRole("button", { name: "Change and re-embed" }));
    await waitFor(() => body.getByText("demo:embed, 1024 values per vector"));
    await pick(/^None \(search by words only\)/);
    save();
    await waitFor(() => body.getByText("None. Search uses words only."));
    expect(body.queryByRole("alertdialog")).toBeNull();
    expect(calls.at(-1)).toEqual({ model: "none", confirm: true });
  });

  test("a refusal of the host is shown and the pick stays", async () => {
    const { body, pick, save } = world({ setFails: true });
    await pick(/^Demo Embed/);
    save();
    fireEvent.click(within(await waitFor(() => body.getByRole("alertdialog"))).getByRole("button", { name: "Change and re-embed" }));
    await waitFor(() => body.getByText(/the model is down/));
    expect((body.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("a caller without the admin scope sees the problem, not a form", async () => {
    const { body } = world({ getFails: true });
    await waitFor(() => body.getByText(/config:admin/));
    expect(body.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("only an operator is offered the page", () => {
    const ids = (operator: boolean) => offered(operator).flatMap((group) => group.options.map((option) => option.id));
    expect([ids(true).includes("embeddings"), ids(false).includes("embeddings")]).toEqual([true, false]);
  });
});
