import { hashEmbedding } from "@agent-harness/plugin-providers/Fake";
import { VectorOwnerKind, newSessionVector } from "@agent-harness/sessions/records/index";
import { StepRegistry } from "../../Gherkin";
import { SearchToolsWorld, searchToolsSteps } from "../SearchTools/SearchToolsSteps";

/** The search tools' world, plus what the Bedrock round's fixes need. */
export const liveFixes2Steps = new StepRegistry<SearchToolsWorld>();
liveFixes2Steps.use(searchToolsSteps);

liveFixes2Steps.step(
  "the fact {string} has a vector of {string} made by {string}",
  async (world: SearchToolsWorld, id: string, text: string, model: string) => {
    const fact = await world.uow.memories.get(id);
    await world.uow.vectors.write(
      newSessionVector({
        ownerKind: VectorOwnerKind.MemoryFact,
        ownerId: id,
        tenant: fact!.tenant,
        sessionId: fact!.sessionId,
        model,
        vector: hashEmbedding(text),
      }),
    );
    await world.uow.commit();
  },
);
