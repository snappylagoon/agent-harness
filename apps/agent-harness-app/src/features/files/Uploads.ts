import { useEffect, useRef } from "react";

import { assertNever } from "@agent-harness/client-sdk";


export type UploadStatus = "queued" | "uploading" | "done" | "failed";

export type UploadItem = { readonly id: string; readonly name: string; readonly size: number; readonly status: UploadStatus; readonly error: string | null };

export type UploadAction =
  | { readonly type: "add"; readonly items: readonly { readonly id: string; readonly name: string; readonly size: number }[] }
  | { readonly type: "start"; readonly id: string }
  | { readonly type: "done"; readonly id: string }
  | { readonly type: "fail"; readonly id: string; readonly error: string }
  | { readonly type: "clear" };

const set = (state: readonly UploadItem[], id: string, change: Partial<UploadItem>): UploadItem[] => state.map((item) => (item.id === id ? { ...item, ...change } : item));

export function uploadsReducer(state: readonly UploadItem[], action: UploadAction): UploadItem[] {
  switch (action.type) {
    case "add":
      return [...state, ...action.items.map((item) => ({ ...item, status: "queued" as const, error: null }))];
    case "start":
      return set(state, action.id, { status: "uploading" });
    case "done":
      return set(state, action.id, { status: "done", error: null });
    case "fail":
      return set(state, action.id, { status: "failed", error: action.error });
    case "clear":
      return state.filter((item) => item.status === "queued" || item.status === "uploading");
    default:
      return assertNever(action, "upload action");
  }
}

export function progressOf(items: readonly UploadItem[]): { finished: number; total: number; percent: number } {
  const finished = items.filter((item) => item.status === "done" || item.status === "failed");
  const bytes = items.reduce((sum, item) => sum + item.size, 0);
  const sent = finished.reduce((sum, item) => sum + item.size, 0);
  return { finished: finished.length, total: items.length, percent: bytes === 0 ? (items.length === 0 || finished.length === items.length ? 100 : 0) : Math.round((sent / bytes) * 100) };
}

type BadgeTone = "default" | "secondary" | "outline" | "destructive";

export const UPLOAD_VARIANT: Readonly<Record<UploadStatus, BadgeTone>> = { queued: "outline", uploading: "secondary", done: "default", failed: "destructive" };

export function splitPicked(picked: readonly (File | string)[]): { files: File[]; unreadable: string[] } {
  const files: File[] = [];
  const unreadable: string[] = [];
  for (const item of picked) {
    if (typeof item === "string") {
      unreadable.push(item);
    } else {
      files.push(item);
    }
  }
  return { files, unreadable };
}

export function usePollWhile(active: boolean, tick: () => void, everyMs = 500): void {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const id = setInterval(() => latest.current(), everyMs);
    return () => clearInterval(id);
  }, [active, everyMs]);
}
