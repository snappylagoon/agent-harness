/**
 * What a session learned: `listSessionMemory`, `addSessionMemory`, `getSessionMemory`, `editSessionMemory`,
 * `removeSessionMemory`, and `searchSessionMemory` across sessions.
 *
 * Facts are found by the graph's `FactExtraction` node and kept by the journal; these let a person or a platform read
 * them, add one by hand, change or take one away, and find them from any session. Memory is read session-wide: a fact's
 * timeline and turn say where it came from, and are not a filter. A fact's kind is any name, and the session's
 * `memory.kinds` is what it may be.
 *
 * - **A fact carries its session's scope** (`tenant`, `agentRef`, `sessionType`, `ownerId`, `teamRef`), copied when it is
 *   written, and how it came to be: `extracted`, `manual` (with `createdBy`), or `edited`.
 * - **An edit is a supersession**, never an update: a new fact (`edited`, by the caller, with no vector, so an embedder
 *   takes it up) stands where the old one stood, and the old one names it in `supersededBy`. A superseded fact cannot be
 *   edited (`memory_superseded`, naming the fact that stands now).
 * - **Every change is recorded** (`SessionMemoryChange`), in the caller's unit: added, edited (the new fact, then the old;
 *   both statements) or removed (every fact removed), with the caller. A removal blanks the statements the session's
 *   earlier changes keep of what it removed.
 * - **A search shows a fact once** (`collapse`): the active facts it found of one cluster, or saying the same, are one
 *   hit, the current fact, with how many sessions hold it (`sources`) and every fact it stands for (`memberIds`). `limit`
 *   counts hits after collapsing. Removing a hit removes the one fact it names.
 * - **An edit that keeps the statement stays in its fact's cluster** (the new fact takes the old one's `clusterId` and vector); one
 *   that changes the statement leaves it, and is resolved afresh once embedded.
 * - **An edit may set the tags** (all of them, `repo:` included): the new fact has those; left out, the old fact's.
 * - **A removal takes one fact, or the fact everywhere** (`everywhere`): every member of its cluster inside its sharing
 *   boundary as it is now, each with its history, and the unresolved copies there; one `removed` change per session, and a
 *   tombstone per statement so extraction does not keep it again in the boundary. `sessionMemoryMembers` lists what it
 *   would take. After any removal, a fact that named a removed one in `supersededBy` is active again or names it.
 * - **A person's add or edit clears its statement's tombstone** in its boundary.
 * - **A search is the tenant's, and the host gives the tenant**, never the query. It degrades, never fails, on the
 *   embedding model: a query it could not embed is ranked by full text alone, and says so (`semantic: false`).
 *
 * Inputs and outputs are plain values; what pydantic validated on the Python inputs is checked at the top of each
 * operation and refused as `SessionRefused("invalid_input", ...)`.
 *
 * The code is split by what it does: `SessionMemoryList` (list, get), `SessionMemoryWrite` (add, edit),
 * `SessionMemoryRemove` (remove, members), `SessionMemorySearch` (search, look up), `SessionMemoryImport`, and
 * `SessionMemoryShared` (what they share). This file re-exports them, so every import of it still works.
 */

export * from "./SessionMemoryImport";
export * from "./SessionMemoryList";
export * from "./SessionMemoryRemove";
export * from "./SessionMemorySearch";
export * from "./SessionMemoryWrite";
