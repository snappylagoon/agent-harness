const filter = process.argv[2] ?? "claude on ollama";
const run = Bun.spawn(["bun", "test", "tests/bdd/plugins/SearchLive"], {
  env: { ...process.env, LIVE: "1", FILTER: filter, SKIP_AWS: filter.includes("bedrock") ? "" : "1" },
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await run.exited);

export {};
