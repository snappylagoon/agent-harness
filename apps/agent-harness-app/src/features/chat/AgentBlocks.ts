// The structured messages an agent sends to the conversation as a tagged block (`<delegate_question ...>` from `agent_ask_parent`, a `<delegate_result ...>` read back by
// `read_delegate`): one pure parser, so the bubble draws the words and the ids apart instead of the raw tags. The builders (packages/sessions DelegateTalkTools) escape
// a `<` before a letter, a slash, `!` or `?` as `&lt;` so the text cannot close the block; this undoes exactly that.

export const AgentBlockKind = { Question: "delegate_question", Result: "delegate_result", Council: "council_result" } as const;
export type AgentBlockKind = (typeof AgentBlockKind)[keyof typeof AgentBlockKind];

export type AgentBlock = {
  readonly kind: AgentBlockKind;
  readonly session: string | null;
  readonly job: string | null;
  readonly ending: string | null;
  /** What the agent said, unescaped. */
  readonly text: string;
};

const BLOCK = /<(delegate_question|delegate_result|council_result)((?:\s+[a-z_]+=(?:"[^"]*"|[^\s>]+))*)\s*>\n?([\s\S]*?)\n?<\/\1>/;
const ATTRIBUTE = /([a-z_]+)=(?:"([^"]*)"|([^\s>]+))/g;
/** The sentence the builders add after a block: it is for the receiving agent, not for the bubble. */
const NOTICE = /^\(This is (?:a question from a delegate|the data result of a delegate|the answer from Council to a previous request\.)[^\n]*\)[ \t]*$/gm;

const unescaped = (text: string): string => text.replace(/&lt;(?=\/?[A-Za-z_!?])/g, "<");

/** The first tagged block of `text` as a structured message, and `rest`, the text around it without the notice. No block (or a malformed one: no closing tag) gives `block` null and `rest` the text. */
export function parseAgentBlock(text: string): { readonly block: AgentBlock | null; readonly rest: string } {
  const match = BLOCK.exec(text);
  if (match === null) {
    return { block: null, rest: text };
  }
  if (match[1] !== AgentBlockKind.Council && !/^(?:\s+[a-z_]+="[^"]*")*\s*$/.test(match[2]!)) return { block: null, rest: text };
  const attributes = new Map<string, string>();
  for (const one of (match[2] as string).matchAll(ATTRIBUTE)) {
    attributes.set(one[1] as string, (one[2] ?? one[3]) as string);
  }
  const value = (name: string): string | null => {
    const found = attributes.get(name);
    return found === undefined || found === "" ? null : found;
  };
  const rest = `${text.slice(0, match.index)}${text.slice(match.index + match[0].length)}`.replace(NOTICE, "").replace(/\n{3,}/g, "\n\n").trim();
  return {
    block: { kind: match[1] as AgentBlockKind, session: value("session"), job: value("job"), ending: value("status"), text: unescaped(match[3] as string) },
    rest,
  };
}
