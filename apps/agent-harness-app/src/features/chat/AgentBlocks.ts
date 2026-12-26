
export const AgentBlockKind = { Question: "assignment_question", Result: "assignment_result", Council: "council_result" } as const;
export type AgentBlockKind = (typeof AgentBlockKind)[keyof typeof AgentBlockKind];

export type AgentBlock = {
  readonly kind: AgentBlockKind;
  readonly session: string | null;
  readonly job: string | null;
  readonly ending: string | null;
  readonly text: string;
};

const BLOCK = /<(assignment_question|assignment_result|delegate_question|delegate_result|council_result)((?:\s+[a-z_]+=(?:"[^"]*"|[^\s>]+))*)\s*>\n?([\s\S]*?)\n?<\/\1>/;
const ATTRIBUTE = /([a-z_]+)=(?:"([^"]*)"|([^\s>]+))/g;
const NOTICE = /^\(This is (?:a question from a (?:subagent|delegate)|the data result of (?:an assignment|a delegate)|the answer from Council to a previous request\.)[^\n]*\)[ \t]*$/gm;

const unescaped = (text: string): string => text.replace(/&lt;(?=\/?[A-Za-z_!?])/g, "<");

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
    block: { kind: match[1] === "delegate_question" ? AgentBlockKind.Question : match[1] === "delegate_result" ? AgentBlockKind.Result : match[1] as AgentBlockKind, session: value("session"), job: value("job"), ending: value("status"), text: unescaped(match[3] as string) },
    rest,
  };
}
