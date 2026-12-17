import { runFeatures } from "./Gherkin";
import { steps } from "./Steps";
import "./AcpAgentSteps";
import "./SubAgentSteps";
import "./SessionSteps";
import "./EscalationSteps";
import "./JobSteps";
import "./GuardSteps";
import "./ToolNamingSteps";
import "./StorageSteps";
import "./StorageSearchSteps";
import "./SearchScanSteps";
import "./SessionReadSteps";
import "./StorageJournalSteps";
import "./StorageSearchEmbedSteps";
import "./StorageFileSteps";
import "./StorageFilesSteps";
import "./StorageFileUnitsSteps";
import "./StorageSecretsSteps";
import "./StorageApiTokensSteps";
import "./StorageSessionAgentsSteps";
import "./StorageProjectsSteps";
import "./StorageDocumentVersionsSteps";
import "./StorageLibsqlSteps";
import "./StorageMikroSteps";
import "./StoragePostgresSteps";
import "./LiveEscalationSteps";
import { World } from "./World";

// Deterministic scenarios: our own loop on a scripted model. They run with every `bun test`.
runFeatures({
  dir: `${import.meta.dir}/features/fake`,
  registry: steps,
  world: () => new World(),
  after: async (world) => {
    await world.disposeAsync();
    world.dispose();
  },
  // a ceiling for a hung scenario, not an assertion: the first scenario scans every source file cold (18 s on a cold disk cache, 0.3 s warm) and the gate runs several steps at once
  timeoutMs: 60_000,
});
