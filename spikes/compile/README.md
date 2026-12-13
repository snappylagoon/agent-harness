# Compile spike: can the desktop sidecar and the CLI ship as one binary?

Report: [docs/specs/COMPILE_SPIKE.md](../../docs/specs/COMPILE_SPIKE.md). Measured with Bun 1.4.5 on Windows 11 x64. Not part of the main suite
(no `*.test.ts`); product code under `packages/` is untouched. `out/` (binaries, logs) is ignored.

| File | What it is |
|---|---|
| `hello.ts`, `hello-sqlite.ts` | Spike 1: a host with a file store (libSQL, or `bun:sqlite`), the fake provider, one scripted turn |
| `registry.ts`, `driver-*.ts` | The plugin modules a compiled binary needs, registered as virtual modules (`Bun.plugin`) because the kernel and storage import by name at run time |
| `build.ts` | The build recipe: `Bun.build` with `compile`, plus a plugin that makes the libSQL native addon embeddable |
| `extract.ts`, `ExtractWorker.ts`, `ExtractWorkerPre.ts` | Spike 2: the shipped extractors on a docx, pptx, xlsx, pdf and text file, each in a Worker; the worker entry for a compiled binary |
| `serve.ts`, `server.ts`, `page.ts` | Spike 3: REST + WebSocket on one random loopback port, token from the environment, `/healthz`, a feed with a cursor, shutdown |
| `client.ts`, `browser.ts` | Spike 3 checks: a Bun client (token, cursor resume, three ways to stop) and headless Edge (the WebView2 engine) running `fetch` and `WebSocket` |
| `sidecar.ts`, `sidecar-check.ts` | Spike 4: host + file store + extractors + server + token in one program, and its check |
| `measure.ts` | Run a program N times from a neutral folder: size, cold (first) and warm (median) wall time |

```
bun spikes/compile/hello.ts                                    # under bun
cd spikes/compile
bun build.ts hello.ts out/hello.exe [--minify] [--sourcemap]   # compile (add --worker ExtractWorker.ts when extractors are used)
bun build.ts sidecar.ts out/sidecar.exe --minify --worker ExtractWorker.ts
bun client.ts "bun server.ts" --shutdown-modes                 # or the path of a compiled server.exe
bun browser.ts "bun server.ts"
bun sidecar-check.ts out/sidecar.exe                           # run a compiled binary from a folder OUTSIDE the repo (see the report)
bun measure.ts out/hello-libsql-plain.exe 8
```

Run a compiled binary from a working folder outside the repository: the kernel looks a package up from the working directory, and inside the
checkout it finds `packages/*/package.json` and refuses the embedded module.
