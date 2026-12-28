/** Host implementations and state owners must never be copied into a plugin. */
export function sdkBuildInputProblems(inputs: readonly string[]): string[] {
  const forbidden = [
    { pattern: new RegExp("(?:^|/)packages/host/src/(?:browser|computer|dictation)/"), reason: "host device/browser runtime" },
    { pattern: new RegExp("(?:^|/)node_modules/(?:playwright(?:-core)?|puppeteer(?:-core)?|@nut-tree/[^/]+)(?:/|$)"), reason: "browser/native runtime dependency" },
    { pattern: new RegExp("(?:^|/)packages/agent/src/(?:Agent[.]ts|default/(?:graphs|nodes)/.*|tools/(?:Transports|Mcp|Local|Union|Own|Screen|Hosted)[.]ts)$"), reason: "host agent/tool runtime" },
    { pattern: new RegExp("(?:^|/)packages/script-runner/src/Run[.]ts$"), reason: "host script runner" },
    { pattern: new RegExp("(?:^|/)node_modules/@modelcontextprotocol/sdk(?:/|$)"), reason: "MCP client implementation" },
    { pattern: new RegExp("(?:^|/)(?:packages/plugin-(?!sdk/)[^/]+|plugins/[^/]+)/src/"), reason: "plugin implementation" },
    { pattern: /(?:^|\/)packages\/storage\/src\/orm\//, reason: "storage ORM implementation" },
    { pattern: /(?:^|\/)node_modules\/@mikro-orm\//, reason: "storage ORM dependency" },
    { pattern: /(?:^|\/)node_modules\/@aws-sdk\//, reason: "provider client dependency" },
    { pattern: /(?:^|\/)packages\/core\/src\/bindings\/bedrock\/Binding\.ts$/, reason: "Bedrock provider implementation" },
    { pattern: /(?:^|\/)packages\/kernel\/src\/Boot\.ts$/, reason: "host module-map singleton (modulesOf must read host state)" },
    { pattern: /(?:^|\/)node_modules\/@deepseek-ai\/cordis(?:\/|$)/, reason: "host Cordis singleton" },
  ];
  const reported = new Set<string>();
  return [...new Set(inputs.map(input => input.replaceAll("\\", "/")))].sort().flatMap(input => {
    const rule = forbidden.find(({ pattern }) => pattern.test(input));
    if (rule === undefined || reported.has(rule.reason)) return [];
    reported.add(rule.reason);
    return [`${rule.reason}: ${input}`];
  });
}
