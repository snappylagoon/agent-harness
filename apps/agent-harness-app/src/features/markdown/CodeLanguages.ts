import { LanguageDescription } from "@codemirror/language";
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
  return codeLanguageDescription(label)?.load() ?? null;
}
