import { ProviderId } from "@agent-harness/core";

import { FAKE_PR, FakeProvider } from "./helpers/FakeProvider";
import { runChangeRequestConformance, runIssueTrackerConformance } from "./helpers/ProviderConformance";

const HOST = "fake.example";

for (const id of [ProviderId.Linear, ProviderId.Jira]) {
  runChangeRequestConformance(id, () => {
    const provider = new FakeProvider(id);
    return { provider, repo: { host: HOST, repo: "acme/app" }, knownNumber: FAKE_PR.number, missingNumber: 999, makeUnavailable: () => void (provider.unavailable = true) };
  });

  runIssueTrackerConformance(id, () => {
    const provider = new FakeProvider(id);
    return {
      provider,
      source: { provider: id, host: HOST, project: "FAKE" },
      knownRef: provider.issues[0]!.ref,
      missingRef: { provider: id, id: "nope", key: "FAKE-999" },
      makeUnavailable: () => void (provider.unavailable = true),
    };
  });
}
