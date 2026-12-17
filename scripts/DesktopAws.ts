// `bun run app:desktop:aws`: `bun run app:desktop` with this PC's AWS SSO model profile (docs/MODELS.md, "Profiles"), the same on PowerShell, cmd and bash.
//
//   bun scripts/DesktopAws.ts [--build] [--model-profile pc-aws-sso] [--aws-profile root-dev]
//
// `--build` builds the managed desktop app instead (`bun run app:desktop:local:build`, `bun run app:desktop:aws:build`): the build the WebView2 specs that talk to a model need.
//
// The two variables are read when the managed desktop build is prepared: the first picks `config/profiles/<name>/` (the Bedrock providers and models), the second bakes the
// AWS profile name into this dev build so the engine, which runs with a cleared environment, finds the SSO login. Log in first: `aws sso login --profile root-dev`.
import { spawnSync } from "node:child_process";

const arg = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(name);
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1]! : fallback;
};

const env = { ...process.env, AGENT_HARNESS_MODEL_PROFILE: arg("--model-profile", "pc-aws-sso"), AGENT_HARNESS_DEV_AWS_PROFILE: arg("--aws-profile", "root-dev") };
console.log(`desktop: model profile ${env.AGENT_HARNESS_MODEL_PROFILE}, AWS profile ${env.AGENT_HARNESS_DEV_AWS_PROFILE}`);
const run = spawnSync("bun", ["run", process.argv.includes("--build") ? "app:desktop:local:build" : "app:desktop"], { stdio: "inherit", env, shell: process.platform === "win32" });
process.exit(run.status ?? 1);
