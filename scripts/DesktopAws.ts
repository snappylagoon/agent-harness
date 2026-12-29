import { spawnSync } from "node:child_process";

const arg = (name: string, fallback: string): string => {
  const at = process.argv.indexOf(name);
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1]! : fallback;
};

const env = { ...process.env, AGENT_HARNESS_MODEL_PROFILE: arg("--model-profile", "pc-aws-sso"), AGENT_HARNESS_DEV_AWS_PROFILE: arg("--aws-profile", "root-dev") };
console.log(`desktop: model profile ${env.AGENT_HARNESS_MODEL_PROFILE}, AWS profile ${env.AGENT_HARNESS_DEV_AWS_PROFILE}`);
const run = spawnSync("bun", ["run", process.argv.includes("--build") ? "agha:build:windows:local" : "app:desktop"], { stdio: "inherit", env, shell: process.platform === "win32" });
process.exit(run.status ?? 1);
