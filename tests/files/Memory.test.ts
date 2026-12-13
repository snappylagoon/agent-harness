import { MemoryFileStore } from "@agent-harness/sessions/files/Memory";
import { fileStoreRules } from "./FileStoreContract";

fileStoreRules("memory", async () => ({ store: new MemoryFileStore(), presigns: false }));
