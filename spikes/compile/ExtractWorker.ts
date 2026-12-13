// The worker entry of a compiled binary (list it beside the main entry in the build, spikes/compile/README.md): it lands at the virtual
// root, so the product's `new Worker(new URL("./ExtractWorker.ts", import.meta.url))` finds it. The first import redirects the
// extractor module the job names to the embedded one (ExtractWorkerPre.ts); the second is the product's worker, unchanged.
// No top-level await anywhere: a job posted before `onmessage` is set is lost.
import "./ExtractWorkerPre";
import "../../packages/sessions/src/files/ExtractWorker";
