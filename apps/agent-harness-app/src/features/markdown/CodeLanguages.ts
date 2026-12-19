import { LanguageDescription, StreamLanguage, foldService, matchBrackets, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { languages } from "@codemirror/language-data";

const aliases = new Map([["pwsh", "powershell"], ["shellscript", "shell"], ["c_sharp", "csharp"]]);
const plain = new Set(["", "text", "txt", "plain", "plaintext", "none"]);

/** Name/alias first, then extension or filename. Unknown and explicit text fences remain plain.
 * Description.load caches each grammar; its import is fetched only when that language is detected. */
export function codeLanguageDescription(label: string): LanguageDescription | null {
  const normalized = label.trim().toLowerCase();
  if (plain.has(normalized)) return null;
  const name = aliases.get(normalized) ?? normalized;
  return LanguageDescription.matchLanguageName(languages, name, false)
    ?? LanguageDescription.matchFilename(languages, name)
    ?? LanguageDescription.matchFilename(languages, `code.${name}`);
}

export async function loadCodeLanguage(label: string) {
  const support = await codeLanguageDescription(label)?.load();
  // Legacy stream grammars provide tokens but no structural fold nodes (notably C#).
  // Use CodeMirror's token-aware bracket matcher; native grammars retain their own folds.
  return support === undefined ? null : support.language instanceof StreamLanguage
    ? [support, foldService.of(streamFold)] : support;
}

function streamFold(state: EditorState, from: number, to: number) {
  const line = state.sliceDoc(from, to);
  for (let offset = 0; offset < line.length; offset++) {
    if (line[offset] !== "{" && line[offset] !== "[") continue;
    const position = from + offset;
    if (/string|comment|character/i.test(syntaxTree(state).resolveInner(position, 1).name)) continue;
    const match = matchBrackets(state, position, 1, { brackets: "{}[]", maxScanDistance: 100_000 });
    if (match?.matched && match.end !== undefined && match.end.from > to) return { from: position + 1, to: match.end.from };
  }
  return null;
}
