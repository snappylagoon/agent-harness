
export type IdFactory = () => string;

export function newId(): string {
  return crypto.randomUUID();
}

export function newShortId(length: number): string {
  return newId().replaceAll("-", "").slice(0, length);
}

export function countingIds(prefix = "id"): IdFactory {
  let counter = 0;
  return (): string => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

export function sessionIdOfConversation(conversationId: string): string {
  const hex = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/.exec(conversationId);
  return hex === null ? conversationId : hex.slice(1).join("-");
}
