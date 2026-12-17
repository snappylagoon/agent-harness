/**
 * The environment a CLI is started with: a named allowlist, and nothing else.
 *
 * A CLI inherits whatever it is started with, and a coding CLI has a shell. So the process gets the few variables it needs
 * to run and to reach its model (an API key, or a cloud route), and none of the rest of the environment: not the platform's
 * database settings, not tokens meant for other tools. `cliEnvironment` copies the allowlisted names that are set;
 * `extra` adds what a caller names on purpose.
 */

/** What a process needs to start, on either platform. */
export const RUNTIME: readonly string[] = [
  "PATH",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "LANG",
  // how a process behind a proxy or a private CA reaches anything
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
];

/**
 * What a CLI on the person's own login (the ambient route, no model) is started with: what a process needs, and where the CLI
 * finds its own login (`CLAUDE_CONFIG_DIR`). Never `MODEL_ROUTE`: no `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_MODEL`,
 * Bedrock or Vertex switch or `AWS_*`, and no `OPENAI_API_KEY`, so a key in the host's environment cannot silently replace
 * the login the person chose. A caller's own `env`, or a route's launch, still wins.
 */
export const AMBIENT_LOGIN: readonly string[] = [...RUNTIME, "CLAUDE_CONFIG_DIR"];

/** How a CLI reaches its model: a key, or a cloud route. */
export const MODEL_ROUTE: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "ANTHROPIC_MODEL",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
];

/** How a route reaches AWS: the credential chain a person or a task role already has, and nothing about which model. */
export const CREDENTIAL_CHAIN: readonly string[] = [
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_BEARER_TOKEN_BEDROCK",
  // a task role (ECS) or a pod's web identity (EKS): where the credentials come from, with no key in the environment
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN",
  "AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_ROLE_ARN",
  "AWS_ROLE_SESSION_NAME",
  "AWS_EC2_METADATA_DISABLED",
  "AWS_CA_BUNDLE",
];

/** The allowlisted variables of `source` (the process environment by default) that are set, plus `extra`. */
export function cliEnvironment(
  extra?: Readonly<Record<string, string>> | null,
  options: { names?: Iterable<string>; source?: Readonly<Record<string, string | undefined>> } = {},
): Record<string, string> {
  const given = options.source ?? process.env;
  const names = options.names ?? [...RUNTIME, ...MODEL_ROUTE];
  const chosen: Record<string, string> = {};
  for (const name of names) {
    const value = given[name];
    if (value !== undefined) {
      chosen[name] = value;
    }
  }
  return { ...chosen, ...extra };
}
