import type { WebSocketLike } from "../src/Socket";

export type Frame = Record<string, unknown>;

export type ServerSocket = { readonly index: number; send(frame: Frame): void; drop(code?: number): void; readonly received: Frame[] };

export function fakeWebSocket(onFrame: (socket: ServerSocket, frame: Frame) => void): {
  WebSocket: new (url: string, protocols?: string | string[]) => WebSocketLike;
  sockets: { url: string; protocols: string | string[] | undefined; server: ServerSocket }[];
} {
  const sockets: { url: string; protocols: string | string[] | undefined; server: ServerSocket }[] = [];
  class FakeSocket implements WebSocketLike {
    readyState = 0;
    private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
    constructor(url: string, protocols?: string | string[]) {
      const received: Frame[] = [];
      const server: ServerSocket = {
        index: sockets.length,
        received,
        send: (frame) => queueMicrotask(() => this.emit("message", { data: JSON.stringify(frame) })),
        drop: (code = 1006) => this.closeNow(code),
      };
      sockets.push({ url, protocols, server });
      this.onClientFrame = (frame) => {
        received.push(frame);
        onFrame(server, frame);
      };
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit("open", {});
      });
    }
    private readonly onClientFrame: (frame: Frame) => void;
    addEventListener(type: string, listener: (event: never) => void): void {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener as (event: unknown) => void]);
    }
    send(data: string): void {
      if (this.readyState !== 1) {
        throw new Error("socket is not open");
      }
      this.onClientFrame(JSON.parse(data) as Frame);
    }
    close(code = 1000): void {
      this.closeNow(code);
    }
    private emit(type: string, event: unknown): void {
      for (const listener of this.listeners.get(type) ?? []) {
        listener(event);
      }
    }
    private closeNow(code: number): void {
      if (this.readyState !== 3) {
        this.readyState = 3;
        queueMicrotask(() => this.emit("close", { code, reason: "" }));
      }
    }
  }
  return { WebSocket: FakeSocket, sockets };
}

export const authOk = (heartbeatSeconds = 0): Frame => ({
  ctl: "auth.ok",
  protocol: 1,
  caller: { id: "u1", name: null, kind: "user" },
  tenant: "t1",
  features: {},
  limits: { max_frame_bytes: 1048576, max_subscriptions: 50, heartbeat_seconds: heartbeatSeconds },
});

export const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
