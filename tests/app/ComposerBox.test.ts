import { afterEach, expect, test } from "bun:test";
import { boxSendStore, readBox, resetBoxes, sendBox, writeBox } from "@agent-harness/app/modules/ComposerApi";
import { fileKey, SendKind, SendStep } from "@agent-harness/app/features/chat/SendSteps";

afterEach(resetBoxes);

test("retrying a lost start acknowledgement keeps newer draft text and files", async () => {
  const sent = new File(["sent"], "sent.txt");
  const newer = new File(["new"], "new.txt");
  writeBox("s", { draft: "original\n\nnewer", files: [sent, newer] });
  boxSendStore("s").current = { kind: SendKind.Uncertain, step: SendStep.Start, sessionId: "s", attached: [fileKey(sent)], fileKey: null, error: new Error("lost"), message: "original", receipts: { [fileKey(sent)]: { id: "f", sha256: "a".repeat(64), mediaType: "text/plain", name: "sent.txt" } } };
  await sendBox("s", "original\n\nnewer", [sent, newer], async (_text, files) => { expect(files).toEqual([sent]); });
  expect(readBox("s")).toEqual({ draft: "original\n\nnewer", files: [newer] });
});

test("failed send merges the captured payload into its origin without overwriting newer input", async () => {
  const file = new File(["one"], "one.txt");
  const newer = new File(["two"], "two.txt");
  writeBox("origin", { draft: "  original  ", files: [file] });
  let reject!: (error: Error) => void;
  const sending = sendBox("origin", "original", [file], () => new Promise((_resolve, fail) => { reject = fail; }));
  writeBox("origin", { draft: "new input", files: [newer] });
  writeBox("other", { draft: "other box", files: [] });
  reject(new Error("rejected"));
  await expect(sending).rejects.toThrow("rejected");
  expect(readBox("origin")).toEqual({ draft: "  original  \n\nnew input", files: [file, newer] });
  expect(readBox("other").draft).toBe("other box");
});

test("success leaves newer input and a box reset invalidates late failure", async () => {
  writeBox("s", { draft: "sent", files: [] });
  let resolve!: () => void;
  const sending = sendBox("s", "sent", [], () => new Promise<void>((done) => { resolve = done; }));
  const machine = boxSendStore("s");
  writeBox("s", { draft: "later", files: [] });
  expect(boxSendStore("s")).toBe(machine);
  resolve();
  await sending;
  expect(readBox("s").draft).toBe("later");
  let reject!: (error: Error) => void;
  const failing = sendBox("s", "later", [], () => new Promise((_done, fail) => { reject = fail; }));
  resetBoxes();
  writeBox("s", { draft: "replacement", files: [] });
  reject(new Error("late"));
  await expect(failing).rejects.toThrow();
  expect(readBox("s").draft).toBe("replacement");
});

test("sendBox hands the references to send as the third argument", async () => {
  const references = [{ kind: "skill", id: "review" }] as const;
  let received: unknown;
  await sendBox("refs", "$review go", [], async (_text, _files, given) => { received = given; }, references);
  expect(received).toEqual(references);
});
