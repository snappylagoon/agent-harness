/**
 * The title and the one-line description of every golden test id: the one home. The runner (progress lines, report.md, report.json)
 * and the test files (`describe(goldenLabel("G07"), ...)`) read it; docs/GOLDEN.md ("What each test proves") is kept true by
 * Titles.test.ts. No imports: scripts/golden imports this file by its relative path without a package cycle.
 * Style: title at most 6 words, description at most 14 words, plain nouns, no code.
 */
export type GoldenTitle = { title: string; description: string };

export const GOLDEN_TITLES: Record<string, GoldenTitle> = {
  "G00-guards": { title: "Repository guards", description: "Ratchet guards find no stray literal or duplicated helper." },
  "G00-docs": { title: "Docs check", description: "Docs match the code and every page is indexed." },
  "G00-typecheck": { title: "Type check", description: "The whole tree compiles with no type errors." },
  "G00-unit": { title: "Unit tests", description: "Every offline unit test passes with no network." },
  "G00-bdd": { title: "Behaviour scenarios", description: "Every offline BDD feature scenario passes." },
  "G00-app": { title: "App tests", description: "The desktop app tests pass." },
  "G00-golden": { title: "Golden runner tests", description: "The golden helpers, manifests and runner tests pass offline." },
  "G00-full": { title: "Full offline run", description: "One serial bun test over the whole repository passes." },
  G01: { title: "Whole session life", description: "Every part of a session works together on Bedrock." },
  G02: { title: "Session title", description: "A model sets the title; a person rename supersedes it." },
  G03a: { title: "Memory extraction", description: "A planted fact is written to memory." },
  G03b: { title: "Memory recall", description: "A fact from one session reaches another session of the same owner." },
  G03c: { title: "Memory resolve", description: "Pairs of facts resolve to same, ask or new." },
  G04a: { title: "Decision model answers", description: "The decision model answers clear cases correctly, with no false allows." },
  G04b: { title: "Decision labels", description: "Each classify run returns the expected label." },
  G05: { title: "Permission check", description: "Safe calls pass, risky calls escalate, and shadow never decides." },
  G06a: { title: "Session summary", description: "Manual compact writes a summary and later turns keep early facts." },
  G06b: { title: "Turn summary", description: "A turn summary completes or is skipped as nothing to do." },
  G07: { title: "Skill and tool picking", description: "A prompt that needs one skill or tool picks it, and nothing else." },
  G08: { title: "Operation skip and failure", description: "A disabled operation is skipped; a bad model fails but the turn finishes." },
  G09a: { title: "Embedding model call", description: "The real embedder returns vectors of the right size; bad input is refused." },
  G09b: { title: "Embeddings through CLI and API", description: "The embedder is reachable by CLI and API, guarded by the token scope." },
  G09c: { title: "Search by meaning", description: "Recall and search find a planted fact by meaning; keywords still work without embedder." },
  G10: { title: "File system tools", description: "Each file tool works in a workspace; refused and outside paths are blocked." },
  G11: { title: "Image reading", description: "A model reads a picture's nonce word; a text-only model refuses the file." },
  G12: { title: "PDF and Office ingestion", description: "PDF, docx, pptx and xlsx become searchable; a corrupt file fails safely." },
  G13: { title: "File summary", description: "An attached file shows as a line in the summary, never as bytes." },
  G20: { title: "Agents and sub-agents", description: "A lead delegates to sub-agents; the journal links each child to its parent." },
  G20b: { title: "Sub-agents on a real repository", description: "Three sub-agents edit and review a real repository; the journal verifies." },
  G21: { title: "Background jobs", description: "A job returns a handle, outlives the turn, settles, and can be cancelled." },
  G22: { title: "Queue and steering", description: "Messages queue, steering applies, and cancel ends the turn." },
  G23: { title: "Hooks", description: "Hooks can block a tool, add context, or force another step." },
  G26: { title: "Agent terminals", description: "An agent opens a terminal, runs a command, reads its output, then closes it." },
  G30: { title: "MCP and skills seams", description: "MCP install, skill authoring and skill hot reload work together." },
  G40: { title: "CLI against real host", description: "The CLI runs health, sessions and a turn against a real sidecar." },
  G41: { title: "API against real host", description: "REST, SSE and WebSocket work against a real sidecar, which stops cleanly." },
  G50: { title: "Sidecar binary smoke", description: "The compiled sidecar starts clean and answers its health check." },
  G51: { title: "Desktop clean start", description: "The desktop app starts and its sidecar logs no errors." },
  G60a: { title: "Projects session on two repos", description: "A session in a two-repo project reads both repos and is told them once." },
  G60b: { title: "Task folder work", description: "Work lands in the task worktree on its branch; unsafe removal is refused." },
  G60c: { title: "Projects through the sidecar", description: "CLI and REST make the same project; scope and roles are enforced." },
  G61: { title: "Environment and git notes", description: "The model names the branch and the shell from the turn notes alone." },
  G62: { title: "Orchestrator issue flow", description: "The orchestrator files an issue, delegates, the chat goes on, the result arrives." },
  G63: { title: "Read-only agents refuse a push", description: "Shipped explorer and reviewer cannot git push; a rule refuses it." },
  G64: { title: "Self-edit core candidate", description: "An agent edits a core string, boots a candidate, sees it, reads the log." },
  G65: { title: "Chat folder scope", description: "A chat list is per chat; the project toggle changes its reach." },
  G66: { title: "Background council", description: "Chat continues during a council and receives one answer after it finishes." },
};

/** The entry of an id; throws for an id that has none. */
export function goldenTitle(id: string): GoldenTitle {
  const found = GOLDEN_TITLES[id];
  if (!found) throw new Error(`no golden title for id "${id}": add it to tests/golden/support/Titles.ts`);
  return found;
}

/** `"G07 Skill and tool picking"`: the start of a top-level `describe` name. */
export const goldenLabel = (id: string): string => `${id} ${goldenTitle(id).title}`;

/**
 * The entries a runner step answers to: its covered ids (or its own id), each resolved by exact id or, for a step name such as
 * `G30-Seams`, by the leading golden id. Ids with no entry are left out (the runner never throws on a name).
 */
export function stepTitles(id: string, covers?: readonly string[]): GoldenTitle[] {
  const out: GoldenTitle[] = [];
  for (const one of covers && covers.length > 0 ? covers : [id]) {
    const entry = GOLDEN_TITLES[one] ?? GOLDEN_TITLES[/^(G\d{2}[a-z]?)\b/.exec(one)?.[1] ?? ""];
    if (entry && !out.includes(entry)) out.push(entry);
  }
  return out;
}

/** `Memory extraction; Memory recall` (empty when none). */
export const titleText = (titles: readonly GoldenTitle[]): string => titles.map((t) => t.title).join("; ");
export const descriptionText = (titles: readonly GoldenTitle[]): string => titles.map((t) => t.description).join(" ");

/** The markdown table of docs/GOLDEN.md ("What each test proves"); Titles.test.ts fails when the page differs. */
export function titlesTable(): string {
  const rows = Object.entries(GOLDEN_TITLES).map(([id, t]) => `| ${id} | ${t.title} | ${t.description} |`);
  return ["| Id | Title | What it proves |", "|---|---|---|", ...rows].join("\n");
}
