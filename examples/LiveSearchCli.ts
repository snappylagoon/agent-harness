// Runs the live scenarios of the search tools on the real Claude Code and Codex CLIs (tests/bdd/plugins/SearchLive/CliMcp.feature).
// Usage: bun examples/LiveSearchCli.ts [FILTER regular expression on the scenario name]
//   bun examples/LiveSearchCli.ts "claude on ollama"        the Claude Code CLI on Ollama, keyword and semantic
//   bun examples/LiveSearchCli.ts "bedrock"                 Claude Code on Bedrock (needs `aws sso login --profile apex-dev`)
// Needs: Ollama with qwen3.5:4b and nomic-embed-text; the `claude` and `codex` CLIs on the path. Spends tokens.
const filter = process.argv[2] ?? "claude on ollama";
const run = Bun.spawn(["bun", "test", "tests/bdd/plugins/SearchLive"], {
  env: { ...process.env, LIVE: "1", FILTER: filter, SKIP_AWS: filter.includes("bedrock") ? "" : "1" },
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await run.exited);

export {};
