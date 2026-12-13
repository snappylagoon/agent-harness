import { afterEach, expect, test } from "bun:test";
import { cleanup, render, releaseDom, waitFor, waitUntilGone, fireEvent } from "./Dom";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { MessageAttachmentCard } from "@agent-harness/app/features/attachments/MessageAttachmentCard";

releaseDom();
afterEach(cleanup);

test.each([
  ["application/octet-stream", false],
  ["application/x-unfamiliar", false],
  ["image/svg+xml", false],
  ["image/avif", true],
  ["image/bmp", true],
  [" IMAGE/AVIF; fixture=true", true],
] as const)("metadata %s renders independently of provider capabilities", async (mediaType, image) => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "MIME fixture" });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "metadata-fixture" }, "fixture", { contentType: "text/plain" });
  let reads = 0;
  const client = { ...demo.client, files: { ...demo.client.files,
    get: async (...args: Parameters<typeof demo.client.files.get>) => ({ ...await demo.client.files.get(...args), mediaType }),
    read: async (...args: Parameters<typeof demo.client.files.read>) => { reads++; return demo.client.files.read(...args); },
  } };
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:mime-fixture";
  URL.revokeObjectURL = () => {};
  try {
    const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><MessageAttachmentCard attachment={{ fileId: file.id, name: file.name, mediaType }} /></QueryClientProvider></ClientProvider>);
    await waitFor(() => expect(ui.container.textContent).toContain(mediaType));
    await waitUntilGone(() => ui.container.querySelector("[role=status]"));
    expect(ui.getByRole("link", { name: "Open file" })).toBeTruthy();
    expect(ui.container.querySelectorAll("img")).toHaveLength(image ? 1 : 0);
    expect(reads).toBe(image ? 1 : 0);
    ui.unmount();
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    await demo.client.close();
  }
});

test("attachment-only rows sit outside bubbles with square images and shadcn file cards, and release owned URLs", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Attachment fixture" });
  const image = await demo.client.files.attach({ sessionId: session.id, name: "fixture.png" }, new Uint8Array([137, 80, 78, 71]), { contentType: "image/png" });
  const text = await demo.client.files.attach({ sessionId: session.id, name: "fixture.txt" }, "<script>untrusted text</script>", { contentType: "text/plain" });
  const document = await demo.client.files.attach({ sessionId: session.id, name: "fixture.pdf" }, "disposable PDF", { contentType: "application/pdf" });
  const orphan = await demo.client.files.attach({ sessionId: session.id, name: "not-in-message.txt" }, "orphan", { contentType: "text/plain" });
  const missing = await demo.client.files.attach({ sessionId: session.id, name: "deleted.txt" }, "gone", { contentType: "text/plain" });
  await demo.client.files.delete({ fileId: missing.id });
  const live = reduceFeed(emptyLiveTurn(), { e: { kind: FeedKind.messageAppended, seq: 1, message: { role: "user", content: [image, text, document, missing].map((one) => ({ kind: "file", name: one.name, mediaType: one.mediaType, source: { kind: "stored_file", fileId: one.id } })) } } });
  const created: string[] = [];
  const revoked: string[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { const url = `blob:fixture-${created.length}`; created.push(url); return url; };
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  try {
    const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={viewOfLive(live, "turn")} /></QueryClientProvider></ClientProvider>);
    await waitFor(() => { expect(ui.container.querySelector("img")).not.toBeNull(); expect(ui.container.querySelector("pre")?.textContent).toBe("<script>untrusted text</script>"); });
    expect(ui.container.querySelectorAll("[data-slot=bubble]")).toHaveLength(0);
    const row = ui.container.querySelector('[data-slot=message-attachments]')!;
    expect(row.getAttribute('data-align')).toBe('end');
    expect(row.classList.contains('justify-end')).toBe(true);
    expect(ui.container.querySelectorAll('[data-slot=bubble] [data-slot=message-attachment]')).toHaveLength(0);
    expect(ui.container.querySelector('img')!.classList.contains('size-12')).toBe(true);
    expect(ui.container.querySelector(`[data-file-id="${document.id}"] [data-slot=attachment]`)).not.toBeNull();
    expect(ui.container.querySelectorAll("[data-slot=message-attachment]")).toHaveLength(4);
    expect(ui.container.textContent).not.toContain(orphan.name);
    expect(ui.container.querySelector("script")).toBeNull();
    await waitFor(() => expect(ui.container.textContent).toContain("File deleted or unavailable."));
    fireEvent.error(ui.container.querySelector("img")!);
    expect(ui.container.textContent).toContain("Preview unavailable.");
    ui.unmount();
    expect(revoked).toEqual(created);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    await demo.client.close();
  }
});

test("assistant file messages render their own left-aligned top row", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: 'Assistant attachment' });
  const file = await demo.client.files.attach({ sessionId: session.id, name: 'answer.pdf' }, 'fixture', { contentType: 'application/pdf' });
  const live = reduceFeed(emptyLiveTurn(), { e: { kind: FeedKind.messageAppended, seq: 1, message: { role: 'assistant', content: [{ kind: 'file', name: file.name, mediaType: file.mediaType, source: { kind: 'stored_file', fileId: file.id } }] } } });
  try {
    const ui = render(<ClientProvider value={{ client: demo.client, mode: 'demo', label: 'Fixture' }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={viewOfLive(live, 'turn')} /></QueryClientProvider></ClientProvider>);
    await waitFor(() => expect(ui.container.querySelector('[data-slot=attachment]')).not.toBeNull());
    const row = ui.container.querySelector('[data-slot=message-attachments]')!;
    expect(row.getAttribute('data-align')).toBe('start');
    expect(row.classList.contains('justify-start')).toBe(true);
    expect(ui.container.querySelectorAll('[data-slot=bubble]')).toHaveLength(0);
    ui.unmount();
  } finally { await demo.client.close(); }
});

test("an unmounted loading preview aborts its read and ignores a late completion", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Late fixture" });
  const image = await demo.client.files.attach({ sessionId: session.id, name: "late.png" }, new Uint8Array([137]), { contentType: "image/png" });
  let release: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const client = { ...demo.client, files: { ...demo.client.files, read: async (...args: Parameters<typeof demo.client.files.read>) => {
    signal = args[1]?.signal;
    await waiting;
    return demo.client.files.read(args[0]);
  } } };
  const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><MessageAttachmentCard attachment={{ fileId: image.id, name: image.name, mediaType: image.mediaType }} /></QueryClientProvider></ClientProvider>);
  await waitFor(() => expect(signal).toBeDefined());
  expect(ui.container.textContent).toContain("Loading attachment");
  ui.unmount();
  expect(signal!.aborted).toBe(true);
  let created = 0;
  const original = URL.createObjectURL;
  URL.createObjectURL = () => { created++; return "blob:late"; };
  try {
    release!();
    await waiting;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(created).toBe(0);
  } finally {
    URL.createObjectURL = original;
    await demo.client.close();
  }
});

test("the edit override still replaces the first user bubble and keeps its footer", () => {
  const ui = render(<TurnMessages view={viewOfLive(emptyLiveTurn("original"), "turn")} userContent={<textarea aria-label="Edit fixture" defaultValue="edited" />} userFooter={<span>Message actions</span>} />);
  expect(ui.getByRole("textbox").getAttribute("aria-label")).toBe("Edit fixture");
  expect(ui.container.textContent).not.toContain("original");
  expect(ui.container.textContent).toContain("Message actions");
});
