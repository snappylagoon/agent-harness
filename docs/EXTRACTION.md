# Extraction

How a document becomes text units. The plan is `docs/specs/FILES_AND_INGESTION_PLAN.md` (Part B). Built (F3): the port and the registry in `packages/sessions/src/files/Extractor.ts`, and the extractors in `packages/plugin-extractors`. Built (F4): the `extractors` seam that wires them to the host, and the extraction job, units, embedding, search and read scopes that use them (docs/FILES.md, "Ingestion"). Not built (F5): OCR for scanned pages and images, and passing a PDF straight to a model that takes documents.

## The port

```ts
interface IFileExtractor {
  name: string; version: string;
  handles(mediaType: string): boolean;
  worker?: { module: string; export: string };   // run in a terminable Bun Worker
  extract(input: { bytes, mediaType, name? }, limits: IFileLimits): Promise<IExtraction>;
}
interface IExtraction { units: IFileUnit[]; truncated: boolean; warnings: string[]; extractor: { name, version } }
interface IFileUnit { index: number; kind: "page" | "slide" | "sheet" | "section" | "text"; label: string; text: string }
```

An extractor is a pure function of bytes: no disk, no network, no state. The `extractor` name and version are recorded with the units so a file can be extracted again when the extractor changes.

Labels: `page 12`, `slide 3: Title`, `sheet Budget`, `section Introduction`, `text 2`. A block that outgrows the unit cap continues as `section Introduction (2)`.

`FileExtractors` is the registry: `register(extractor)` (the last registered wins), `find(mediaType)` (parameters such as `; charset=utf-8` ignored, case-insensitive) and `extract(input, limits?)`, which chooses the extractor, checks the size, runs it under the safety wrapper below and clamps the result to the caps. It is exported from `@agent-harness/sessions/files/Extractor`, an entry of its own; the `sessions` root does not export it.

## Wiring: the `extractors` seam

`sessions` does not depend on `plugin-extractors`: the host wires them, as it does the file store. The `extractors` seam (kernel key `extractors`, `IExtractorsService`) is provided by `@agent-harness/plugin-seams/Extractors`, which depends on `plugin-extractors`:

```yaml
- id: extractors
  module: ./packages/plugin-seams/src/Extractors.ts
  options: { defaults: true, limits: { timeoutMs: 20000 } }   # defaults: the shipped set; limits: any of IFileLimits
```

or, from code, `createHost({ extractors: true })` (the shipped set, `defaultExtractors()`) or `createHost({ extractors: registry })` with a `FileExtractors` you built (the host refuses it together with a row). `env.extractors` is the registry as the seam has it now (or null: nothing is ingested), read live. `host.describe().extractors` is `default`, `custom`, `empty` or `none`; `host.doctor()` reports it and the files by ingestion state and the failed ones by code (and warns of failures, and of extractors with the embedding loop off). The extractors then run in the extraction job and for a model that cannot take a document (docs/FILES.md, "Ingestion"); the `FileExtractionCode` of a refusal is stored as the file's `ingest_error`.

## Limits

`IFileLimits`, defaults in `DEFAULT_FILE_LIMITS`; a call or `new FileExtractors({ limits })` may narrow or widen them.

| Limit | Default | What happens past it |
|---|---|---|
| `maxBytes` | 32 MiB | refused: `too_large` |
| `maxUnzippedBytes` | 64 MiB | refused: `limit_exceeded` (declared by the zip, or really inflated) |
| `maxCompressionRatio` | 100 | refused: `limit_exceeded` (an entry, or the zip as a whole, declares more than this times its compressed size) |
| `timeoutMs` | 30 000 | refused: `timeout`; the worker is terminated |
| `maxUnits` | 2000 | output ends, `truncated: true`, a warning names the limit |
| `maxChars` | 2 000 000 | output ends (the last unit is cut), `truncated: true`, a warning names the limit |
| `maxUnitChars` | 8000 | not a refusal: a longer block is split into numbered units |

Also fixed in the spreadsheet extractor: 5000 rows and 100 columns per sheet (`SHEET_MAX_ROWS`, `SHEET_MAX_COLUMNS`), cut with a warning.

`FileExtractionError` has a `code` (`unsupported`, `too_large`, `corrupt`, `timeout`, `limit_exceeded`; the table is `FileExtractionCode`) and, for the last three, `limit` naming the limit it enforced. These codes belong to the extraction port, not to `AiErrorCode`: a caller maps them when it wires ingestion (F4). An error an extractor throws that is not typed is `corrupt`.

## The extractors

`defaultExtractors()` returns the set to register: `register` each on a `FileExtractors`.

| Extractor | Media types | Keeps | Drops |
|---|---|---|---|
| `text` | `text/*`, JSON, YAML, XML, `+json`, `+xml` | decoded text; Markdown and HTML split into a `section` unit per heading (a `#` inside a code fence is not a heading), anything else into `text` units by size at line ends; CSV and JSON stay as text | HTML `script`, `style`, `head`, comments and tags |
| `docx` | Word (`...wordprocessingml.document`) | a `section` unit per block that starts at a Heading, Title or Subtitle paragraph (a preface and a document without headings are chunked by the unit cap); tables as tab-separated rows; footnotes as a last section | images (counted in a warning), deleted text, fallback content |
| `pptx` | PowerPoint (`...presentationml.presentation`) | a `slide` unit per slide in presentation order (not file name order): title, body text, table rows, then `Notes:` and the speaker notes | images, charts, slide numbers, footers and dates |
| `xlsx` | Excel (`...spreadsheetml.sheet`) | a `sheet` unit per sheet: rows as tab-separated lines, shared strings resolved, the cached value of a formula, booleans as `TRUE` and `FALSE`; hidden sheets are read and noted in a warning | formulas, styles, charts; dates stay as their serial numbers |
| `pdf` | `application/pdf` | a `page` unit per page with a text layer | pages that are only images (a warning lists them: there is no OCR), the reading order is the library's |
| `legacy-office` | `.doc`, `.ppt`, `.xls` types | nothing | refused: `unsupported`, "save it as docx, pptx or xlsx" |

Text decoding: UTF-8 (a BOM is dropped), UTF-16 with a BOM, and bytes that are not valid UTF-8 as windows-1252 with a warning.

The media-type table of `core` (`Media.ts`) lists what a model provider can take; it has no PowerPoint row and none is added: the extractors match full media types by themselves, and a `pptx` row there would claim a provider format Bedrock Converse does not have.

## Safety

| Rule | Where | Test |
|---|---|---|
| A zip whose declared size or ratio is over the limits is refused before anything is inflated | `SafeZip` reads the central directory first | `Safety.test.ts` |
| Inflating counts the bytes that really come out and stops at the entry's declared size and at the unzip budget, so a header that lies does not get past | `SafeZip` (streaming inflate, 4 KiB of input at a time) | `Safety.test.ts` |
| Entries are never written to disk; a name with `..`, a leading `/`, a backslash or a drive letter is ignored; parts are looked up by exact known path | `SafeZip` | `Safety.test.ts` |
| XML with a DOCTYPE or an ENTITY declaration (external entities, billion laughs) is refused as `corrupt` before it is parsed; only the five predefined entities and character references are decoded | `Xml.ts` | `Safety.test.ts` |
| Units, characters and sheet size are capped; the registry clamps what any extractor returns | `UnitBuilder`, `FileExtractors` | `Formats.test.ts`, `Registry.test.ts` |
| No network: an extractor opens no socket and the PDF library is given no URL to fetch from | by construction | none (a code review rule) |
| A per-file timeout: an extractor that names `worker` runs in a Bun Worker that is terminated at `timeoutMs`; a thrown error, a crash or a worker that ends without an answering message gives a typed error and ends only that file | `FileExtractors`, `ExtractWorker.ts` | `Registry.test.ts` (a hanging, a throwing and an exiting fake) |
| The worker boundary passes bytes in (structured clone) and plain JSON out | `ExtractWorker.ts` | `Registry.test.ts` |

An extractor without a `worker` spec runs in the calling thread with a timer: the answer is refused on time, but a hang is not stopped. The shipped extractors all name a worker, except `legacy-office`, which only refuses.

No macro or script is executed: Office files are read as XML text only. A spreadsheet formula is never evaluated.

## Dependencies

All pure JavaScript, no native code, no postinstall script (`bun install` runs none), pinned to exact versions at least two weeks old.

| Package | Version | Why | Size (unpacked) |
|---|---|---|---|
| `fflate` | 0.8.2 | zip inflate. Only the streaming `Inflate` is used: the directory is read by `SafeZip`, so the limits are enforced by our code. No dependencies, MIT, maintained | 0.8 MB |
| `fast-xml-parser` | 4.5.7 | ordered XML tree (`preserveOrder`, namespace prefixes of tags removed). The 4.5 line has one dependency (`strnum`); the 5.x line has six, and no feature here needs it. With the DTD refused first, the parser has nothing to expand | 1.2 MB |
| `unpdf` | 2.2.1 | PDF text (see the spike). `pdfjs-dist` and `@napi-rs/canvas` are optional peers and are not installed | 3.4 MB |

A zip reader and an XML parser of our own would be smaller, but the parser is the part that is easy to get wrong; the zip directory is our own code for the sake of the limits.

## The PDF spike

Question: a pure TypeScript or WASM PDF text extractor that runs on Bun and Windows with no native build. Timebox about 30 minutes, on hand-written fixture PDFs (one page of text, two columns, three pages, one page that is only an image), run offline on Bun 1.4.5 on Windows.

| Candidate | Result | Time (cold first call, then warm) | Install size | Verdict |
|---|---|---|---|---|
| `unpdf` 2.2.1 | text, two columns (left column then right), three pages, scanned page empty. Works in a Worker | 310 ms, then 3 to 15 ms | 3.4 MB, no dependencies | **chosen**: one package with a bundled serverless build of pdf.js, no setup of workers or fonts, a small API, released often (several releases in the last month) |
| `pdfjs-dist` 5.4.296 (legacy build) | same text; needs the worker file configured; in one process it clashed with the pdf.js build `unpdf` registers globally ("API version does not match the Worker version") | 135 ms, then 2 ms | 36 MB | adequate but heavy and fiddly; `unpdf` is the same engine, packaged |
| `pdf-parse` 2.4.5 | not run: it depends on `@napi-rs/canvas`, a native module | | 21 MB plus 36 MB for the native canvas | rejected: native build |

Decision: ship a PDF extractor on `unpdf`. It reads the text layer only. A scanned page gives no unit and a warning; there is no OCR (F5). Real documents (many fonts, forms, columns, tables) were not part of the spike: the reading order of a complicated layout is whatever pdf.js yields, and a lossy page is the known risk of the plan. The original is kept, and PDFs can go straight to models that accept documents (a later track), so a poor extraction loses nothing.

## Adding an extractor

1. Implement `IFileExtractor` in a file of `packages/plugin-extractors/src` (or any package): `handles` by full media type, `extract` building its units with `UnitBuilder` (it applies the unit, character and unit-size caps and the labels' numbering), and typed `FileExtractionError`s for what it refuses.
2. Export an instance by name and give it `worker: { module: import.meta.url, export: "<thatName>" }` so it runs in a terminable worker.
3. Add it to `defaultExtractors()` and `index.ts`; if a host should have it only sometimes, register it on its `FileExtractors` instead.
4. Test it from generated fixtures (`tests/extractors/Fixtures.ts` builds docx, pptx, xlsx and PDF files from strings): units and labels in a table, and one test per refusal.
