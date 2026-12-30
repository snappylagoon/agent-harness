import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, render, releaseDom, waitFor, waitUntilGone, fireEvent } from "./Dom";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { MessageAttachmentCard } from "@agent-harness/app/features/attachments/MessageAttachmentCard";
import { UserText } from "@agent-harness/app/features/chat/UserMessageBubble";
import { VIEW_LIMIT_BYTES } from "@agent-harness/app/features/attachments/AttachmentViewer";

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
    expect(ui.queryByText("Open file")).toBeNull();
    expect(ui.getByRole("button", { name: "View metadata-fixture" })).toBeTruthy();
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

async function viewerFixture(name: string, bytes: Uint8Array, contentType: string) {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Viewer fixture" });
  const file = await demo.client.files.attach({ sessionId: session.id, name }, bytes, { contentType });
  const live = reduceFeed(emptyLiveTurn(), { e: { kind: FeedKind.messageAppended, seq: 1, message: { role: "user", content: [{ kind: "file", name: file.name, mediaType: file.mediaType, source: { kind: "stored_file", fileId: file.id } }] } } });
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:viewer-fixture";
  URL.revokeObjectURL = () => {};
  const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={viewOfLive(live, "turn")} /></QueryClientProvider></ClientProvider>);
  const done = async () => { ui.unmount(); URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke; await demo.client.close(); };
  return { ui, done };
}

test("an image attachment opens in a modal viewer from its thumbnail and closes with Escape", async () => {
  const { ui, done } = await viewerFixture("viewer.png", new Uint8Array([137, 80, 78, 71]), "image/png");
  try {
    const thumbnail = await ui.findByRole("button", { name: "View viewer.png" });
    expect(ui.queryByText("Open file")).toBeNull();
    fireEvent.click(thumbnail);
    const dialog = await ui.findByRole("dialog");
    expect(dialog.querySelector("img")?.getAttribute("alt")).toBe("viewer.png");
    expect(dialog.textContent).toContain("viewer.png");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitUntilGone(() => document.querySelector("[role=dialog]"));
  } finally { await done(); }
});

test("a PDF attachment opens in an embedded viewer and the close button closes it", async () => {
  const { ui, done } = await viewerFixture("viewer.pdf", new Uint8Array([37, 80, 68, 70]), "application/pdf");
  try {
    fireEvent.click(await ui.findByRole("button", { name: "View viewer.pdf" }));
    const dialog = await ui.findByRole("dialog");
    await waitFor(() => expect(dialog.querySelector("iframe")?.getAttribute("src")).toBe("blob:viewer-fixture"));
    fireEvent.click(ui.getByRole("button", { name: "Close" }));
    await waitUntilGone(() => document.querySelector("[role=dialog]"));
  } finally { await done(); }
});

test("closing the viewer revokes the object URL it made for a PDF", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Revoke fixture" });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "revoke.pdf" }, new Uint8Array([37, 80, 68, 70]), { contentType: "application/pdf" });
  const live = reduceFeed(emptyLiveTurn(), { e: { kind: FeedKind.messageAppended, seq: 1, message: { role: "user", content: [{ kind: "file", name: file.name, mediaType: file.mediaType, source: { kind: "stored_file", fileId: file.id } }] } } });
  const created: string[] = [];
  const revoked: string[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { const url = `blob:revoke-${created.length}`; created.push(url); return url; };
  URL.revokeObjectURL = (url) => { revoked.push(url); };
  const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={viewOfLive(live, "turn")} /></QueryClientProvider></ClientProvider>);
  try {
    fireEvent.click(await ui.findByRole("button", { name: "View revoke.pdf" }));
    const dialog = await ui.findByRole("dialog");
    await waitFor(() => expect(dialog.querySelector("iframe")).not.toBeNull());
    expect(created).toHaveLength(1);
    expect(revoked).toEqual([]);
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitUntilGone(() => document.querySelector("[role=dialog]"));
    expect(revoked).toEqual(created);
  } finally {
    ui.unmount();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    await demo.client.close();
  }
});

test("a deleted attachment has no viewer to open", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Deleted fixture" });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "gone.pdf" }, "gone", { contentType: "application/pdf" });
  await demo.client.files.delete({ fileId: file.id });
  const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><MessageAttachmentCard attachment={{ fileId: file.id, name: file.name, mediaType: file.mediaType }} presentation="row" /></QueryClientProvider></ClientProvider>);
  try {
    await waitFor(() => expect(ui.container.textContent).toContain("File deleted or unavailable."));
    expect(ui.queryByRole("button", { name: "View gone.pdf" })).toBeNull();
    expect(document.querySelector("[role=dialog]")).toBeNull();
  } finally {
    ui.unmount();
    await demo.client.close();
  }
});

test("a file that fails to load in the viewer shows an error and no embedded content", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Failed fixture" });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "broken.pdf" }, new Uint8Array([37]), { contentType: "application/pdf" });
  const client = { ...demo.client, files: { ...demo.client.files, read: async () => { throw new Error("read failed"); } } };
  const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><MessageAttachmentCard attachment={{ fileId: file.id, name: file.name, mediaType: file.mediaType }} /></QueryClientProvider></ClientProvider>);
  try {
    fireEvent.click(await ui.findByRole("button", { name: "View broken.pdf" }));
    const dialog = await ui.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("The file could not be loaded."));
    expect(dialog.querySelector("iframe")).toBeNull();
  } finally {
    ui.unmount();
    await demo.client.close();
  }
});

test("a file above the size cap is not read to be shown and offers a download on a click", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Large fixture" });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "huge.pdf" }, new Uint8Array([37]), { contentType: "application/pdf" });
  let reads = 0;
  const client = { ...demo.client, files: { ...demo.client.files,
    get: async (...args: Parameters<typeof demo.client.files.get>) => ({ ...await demo.client.files.get(...args), bytes: VIEW_LIMIT_BYTES + 1 }),
    read: async (...args: Parameters<typeof demo.client.files.read>) => { reads++; return demo.client.files.read(...args); },
  } };
  const created: string[] = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => { const url = `blob:huge-${created.length}`; created.push(url); return url; };
  URL.revokeObjectURL = () => {};
  const ui = render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><MessageAttachmentCard attachment={{ fileId: file.id, name: file.name, mediaType: file.mediaType }} /></QueryClientProvider></ClientProvider>);
  const previousUrl = window.location.href;
  const downloads: { href: string; name: string }[] = [];
  const originalClick = HTMLAnchorElement.prototype.click;
  // Happy DOM navigates even for download anchors; observe this handoff without navigating.
  const downloadClick = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    if (this.hasAttribute("download") && this.href.startsWith("blob:")) {
      downloads.push({ href: this.href, name: this.download });
      return;
    }
    originalClick.call(this);
  });
  try {
    fireEvent.click(await ui.findByRole("button", { name: "View huge.pdf" }));
    const dialog = await ui.findByRole("dialog");
    await waitFor(() => expect(dialog.textContent).toContain("too large to show here"));
    expect(dialog.querySelector("iframe")).toBeNull();
    expect(reads).toBe(0);
    fireEvent.click(ui.getByRole("button", { name: /^Download/ }));
    await waitFor(() => expect(reads).toBe(1));
    await waitFor(() => expect(created).toHaveLength(1));
    await waitFor(() => expect(downloads).toEqual([{ href: "blob:huge-0", name: "huge.pdf" }]));
    expect(window.location.href).toBe(previousUrl);
  } finally {
    ui.unmount();
    downloadClick.mockRestore();
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(previousUrl);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    await demo.client.close();
  }
});

test("another type of attachment offers a download in its modal", async () => {
  const { ui, done } = await viewerFixture("viewer.zip", new Uint8Array([80, 75]), "application/zip");
  try {
    fireEvent.click(await ui.findByRole("button", { name: "View viewer.zip" }));
    const link = await ui.findByRole("link", { name: "Download" });
    expect(link.getAttribute("download")).toBe("viewer.zip");
    expect(link.getAttribute("href")).toBe("blob:viewer-fixture");
  } finally { await done(); }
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

test("the edit override still replaces the first user bubble and keeps its footer", async () => {
  const demo = createDemoBackend({ validate: true });
  const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><TurnMessages view={viewOfLive(emptyLiveTurn("original"), "turn")} userContent={<textarea aria-label="Edit fixture" defaultValue="edited" />} userFooter={<span>Message actions</span>} /></QueryClientProvider></ClientProvider>);
  expect(ui.getByRole("textbox").getAttribute("aria-label")).toBe("Edit fixture");
  expect(ui.container.textContent).not.toContain("original");
  expect(ui.container.textContent).toContain("Message actions");
  await demo.client.close();
});

test("an attachment pill in the message text opens its file in the viewer", async () => {
  const demo = createDemoBackend();
  const { session } = await demo.client.sessions.create({ title: "Pill fixture" });
  const image = await demo.client.files.attach({ sessionId: session.id, name: "pill.png" }, new Uint8Array([137, 80, 78, 71]), { contentType: "image/png" });
  const attachments = [{ fileId: image.id, name: image.name, mediaType: image.mediaType }];
  try {
    const ui = render(<ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><UserText text="see [Image #1]" attachments={attachments} /></QueryClientProvider></ClientProvider>);
    fireEvent.click(ui.getByRole("button", { name: "Preview Image #1" }));
    await waitFor(() => expect(ui.baseElement.querySelector('[role=dialog] img[alt="pill.png"]')).not.toBeNull());
    ui.unmount();
  } finally {
    await demo.client.close();
  }
});
