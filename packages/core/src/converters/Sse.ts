
export type SseEvent = { readonly event: string | undefined; readonly data: string };

export type SseDecoder = {
  push(chunk: string | Uint8Array): SseEvent[];
  end(): SseEvent[];
};

export function createSseDecoder(): SseDecoder {
  const text = new TextDecoder();
  let pending = "";
  let event: string | undefined;
  let data: string[] = [];

  const dispatch = (out: SseEvent[]): void => {
    if (data.length > 0) {
      out.push({ event, data: data.join("\n") });
    }
    event = undefined;
    data = [];
  };

  const line = (raw: string, out: SseEvent[]): void => {
    if (raw === "") {
      dispatch(out);
      return;
    }
    if (raw.startsWith(":")) {
      return;
    }
    const colon = raw.indexOf(":");
    const field = colon === -1 ? raw : raw.slice(0, colon);
    let value = colon === -1 ? "" : raw.slice(colon + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    if (field === "event") {
      event = value;
    } else if (field === "data") {
      data.push(value);
    }
  };

  const split = (final: boolean): SseEvent[] => {
    const out: SseEvent[] = [];
    const held = !final && pending.endsWith("\r") ? "\r" : "";
    const lines = pending.slice(0, pending.length - held.length).split(/\r\n|\n|\r/);
    const rest = final ? "" : (lines.pop() as string);
    pending = rest + held;
    lines.forEach((raw) => line(raw, out));
    if (final) {
      dispatch(out);
    }
    return out;
  };

  return {
    push(chunk) {
      pending += typeof chunk === "string" ? chunk : text.decode(chunk, { stream: true });
      return split(false);
    },
    end() {
      pending += text.decode();
      return split(true);
    },
  };
}

export function parseEventData(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
