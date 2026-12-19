/**
 * Whole-utterance spoken stop-word detection, ported from `references/freefall/src/freefall/audio/utterance.py`.
 * Only whole utterances match, so "stop the timer" stays a normal request while "stop!" or "cancel that" triggers stop.
 */

const STOP_WORDS: ReadonlySet<string> = new Set([
  // English
  "stop", "stop it", "stop now", "stop that", "stop stop",
  "cancel", "cancel that", "cancel it", "abort", "halt",
  "never mind", "nevermind", "freeze",
  // French
  "arrete", "arretez", "arrete-toi", "arrete toi", "arrete ca", "stoppe", "annule", "annuler",
  // Spanish, Portuguese
  "para", "pare", "detente", "alto", "cancela", "basta", "parar",
  // German
  "stopp", "abbrechen", "aufhoren", "hor auf",
  // Arabic
  "توقف", "وقف", "قف", "اوقف", "كفى", "الغاء", "الغ",
  // Hindi, Chinese, Japanese, Korean, Russian
  "रुको", "बंद करो", "रुक जाओ",
  "停", "停止", "停下", "别动", "取消",
  "止めて", "やめて", "ストップ", "止まれ",
  "멈춰", "그만", "취소",
  "стоп", "отмена", "хватит",
]);

function normalizeUtterance(text: string): string {
  const nfd = text.replaceAll("\u2019", "'").toLowerCase().normalize("NFD");
  let out = "";
  for (const ch of nfd) {
    if (/\p{Mn}/u.test(ch)) continue;
    if (/\p{P}/u.test(ch) && ch !== "'" && ch !== "-") {
      out += " ";
    } else {
      out += ch;
    }
  }
  return out.trim().replace(/\s+/g, " ").replace(/^[\s'-]+|[\s'-]+$/g, "");
}

/** True when the whole utterance is a stop command (multilingual, punctuation/case/accent insensitive). */
export function isStopUtterance(text: string): boolean {
  const normalized = normalizeUtterance(text);
  return normalized.length > 0 && STOP_WORDS.has(normalized);
}
