// A stand-in for the engine child (EngineWorker.ts) that speaks the same line protocol without any native library: it answers `transcribe` with
// the number of samples (and the spelling hints when there are some; the process id when SPEECH_STUB=pid), says on load which backend it got (gpu when asked, an error when SPEECH_STUB=gpufail), hangs on a request when SPEECH_STUB=hang, and dies on one when SPEECH_STUB=crash.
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
      console.error("native fault: vulkan device lost");
      process.exit(3);
    }
    if (request.op === EngineOp.Load && request.useGpu && process.env.SPEECH_STUB === "gpufail") {
      process.stdout.write(encodeLine({ id: request.id, ok: false, error: "no gpu device" }));
      continue;
    }
    const text = request.op === EngineOp.Transcribe && process.env.SPEECH_STUB === "pid" ? String(process.pid) : request.op === EngineOp.Transcribe ? `${pcmFromB64(request.pcmB64).length} samples, ${request.language ?? "auto"}${request.prompt === null ? "" : `, ${request.prompt}`}` : undefined;
    const backend = request.op === EngineOp.Load ? { backend: request.useGpu ? "gpu" : "cpu" } : {};
    process.stdout.write(encodeLine({ id: request.id, ok: true, ...backend, ...(text === undefined ? {} : { text }) } as never));
  }
}
