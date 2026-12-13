import { useQueryClient } from "@tanstack/react-query";
import { useReducer, useRef, useState } from "react";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { messageOf } from "../../lib/Errors";
import { notifyError, notifySuccess } from "../../lib/Toast";
import { createDrain } from "./Drain";
import type { Drain } from "./Drain";
import { progressOf, splitPicked, uploadsReducer } from "../files/Uploads";
import type { UploadItem } from "../files/Uploads";

// The upload queue of one session: files go up one at a time with `files.attach`. The screen and the chat's attachments dialog both use it; the
// dialog keeps its queue while it is closed, so a close in the middle of an upload loses nothing.

export type UploadQueue = {
  readonly uploads: readonly UploadItem[];
  readonly progress: ReturnType<typeof progressOf>;
  /** A path the page cannot read (the desktop picker gives paths), said to the person; null when there is none. */
  readonly notice: string | null;
  readonly upload: (picked: readonly (File | string)[]) => Promise<void>;
  readonly clear: () => void;
};

type Queued = { readonly id: string; readonly name: string; readonly size: number; readonly file: File; readonly sessionId: string };

export function useUploadQueue(sessionId: string | null): UploadQueue {
  const client = useClient();
  const queries = useQueryClient();
  const [uploads, dispatch] = useReducer(uploadsReducer, []);
  const [notice, setNotice] = useState<string | null>(null);
  const counter = useRef(0);
  const clientRef = useRef(client);
  clientRef.current = client;
  const drain = useRef<Drain<Queued>>(
    createDrain<Queued>(async (item) => {
      dispatch({ type: "start", id: item.id });
      try {
        await clientRef.current.files.attach({ sessionId: item.sessionId, name: item.name }, item.file, { contentType: item.file.type === "" ? "application/octet-stream" : item.file.type });
        dispatch({ type: "done", id: item.id });
        notifySuccess(`Attached ${item.name}.`);
      } catch (error) {
        dispatch({ type: "fail", id: item.id, error: messageOf(error) });
        notifyError(error);
      }
      await queries.invalidateQueries({ queryKey: keys.files.all });
    }),
  );

  const upload = async (picked: readonly (File | string)[]): Promise<void> => {
    if (sessionId === null) {
      return;
    }
    const { files, unreadable } = splitPicked(picked);
    setNotice(unreadable.length === 0 ? null : `This build cannot read a file from its path (${unreadable.join(", ")}). Drop the file on the zone instead.`);
    const items = files.map((file) => ({ id: `u${(counter.current += 1)}`, name: file.name, size: file.size, file, sessionId }));
    dispatch({ type: "add", items: items.map(({ id, name, size }) => ({ id, name, size })) });
    // one drain loop for the queue: a second drop joins it, so files still go up one at a time
    await drain.current.push(items);
  };

  return { uploads, progress: progressOf(uploads), notice, upload, clear: () => dispatch({ type: "clear" }) };
}
