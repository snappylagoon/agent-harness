// A stand-in for the engine child (EngineWorker.ts) that speaks the same line protocol without any native library: it answers `transcribe` with
// the number of samples (the process id when SPEECH_STUB=pid), hangs on a request when SPEECH_STUB=hang, and dies on one when SPEECH_STUB=crash.
import { EngineOp, LineSplitter, encodeLine, pcmFromB64 } from "@agent-harness/host/speech/EngineProtocol";
import type { EngineRequest } from "@agent-harness/host/speech/EngineProtocol";

const lines = new LineSplitter();
for await (const chunk of Bun.stdin.stream()) {
  for (const line of lines.push(chunk)) {
    const request = JSON.parse(line) as EngineRequest;
    if (request.op === EngineOp.Transcribe && process.env.SPEECH_STUB === "hang") {
      await new Promise(() => undefined);
    }
    if (request.op === EngineOp.Transcribe && process.env.SPEECH_STUB === "crash") {
      process.exit(3);
    }
    const text = request.op === EngineOp.Transcribe && process.env.SPEECH_STUB === "pid" ? String(process.pid) : request.op === EngineOp.Transcribe ? `${pcmFromB64(request.pcmB64).length} samples, ${request.language ?? "auto"}` : undefined;
    process.stdout.write(encodeLine({ id: request.id, ok: true, ...(text === undefined ? {} : { text }) }));
  }
}
