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

runFeatures({
  dir: `${import.meta.dir}/features/fake`,
  registry: steps,
  world: () => new World(),
  after: async (world) => {
    await world.disposeAsync();
    world.dispose();
  },
  timeoutMs: 60_000,
});
