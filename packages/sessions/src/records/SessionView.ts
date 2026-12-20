import type { Init } from "./Init";

export type SessionView = {
  tenant: string;
  sessionId: string;
  viewerId: string;
  viewedAt: Date;
};

export function newSessionView(init: Init<SessionView, "tenant" | "sessionId" | "viewerId" | "viewedAt">): SessionView {
  return { ...init };
}
