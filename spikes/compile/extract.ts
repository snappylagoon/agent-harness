// Spike 2: the shipped extractors (each runs in a Bun Worker) on a generated docx, pptx, xlsx, pdf and text file.
//   bun extract.ts
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";
import { defaultExtractors } from "@agent-harness/plugin-extractors";

import { docx, para, pdf, pdfText, pptx, xlsx, bytesOf } from "../../tests/extractors/Fixtures";

const extractors = new FileExtractors();
for (const e of defaultExtractors()) extractors.register(e);

const cases: [string, string, Uint8Array][] = [
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx(para("Pelicans fly south") + para("Second paragraph"))],
  ["pdf", "application/pdf", pdf([[pdfText(72, 700, "Hello from a PDF page")]])],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", pptx([{ title: "Intro", body: ["Slide text"] }] as never)],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx([{ name: "Budget", rows: [`<c r="A1" t="inlineStr"><is><t>budget cell</t></is></c>`] }])],
  ["text", "text/plain", bytesOf("plain text body")],
];
let failures = 0;
for (const [name, mediaType, bytes] of cases) {
  const t = performance.now();
  try {
    const r = await extractors.extract({ bytes, mediaType, name }, { timeoutMs: 15_000 });
    console.log(name.padEnd(5), "OK", Math.round(performance.now() - t) + "ms", JSON.stringify(r.units.map((u) => u.text.slice(0, 40))), r.extractor.name);
  } catch (error) {
    failures++;
    console.log(name.padEnd(5), "FAIL", Math.round(performance.now() - t) + "ms", (error as Error).message.slice(0, 200));
  }
}
console.log(JSON.stringify({ failures, rssMB: Math.round(process.memoryUsage().rss / 1048576) }));
process.exit(failures === 0 ? 0 : 1);
