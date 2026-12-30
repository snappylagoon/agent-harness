import { TransactionOwnership, type ISessionUnitOfWork } from "./repositories/UnitOfWork";

type ServiceRepositories = Omit<ISessionUnitOfWork, keyof AsyncDisposable | "commit" | "rollback" | "lostConnection" | "leaseTimeout" | "pluginTable" | "outside" | "transactionCapabilities">;

const REPOSITORIES = {
  browserAutomation: { get: true, byRequest: true, list: true, pendingCaptures: true, pendingActions: true, add: true, replace: true, deleteForSession: true },
  computerAutomation: { get: true, byRequest: true, list: true, approvedGrants: true, pendingCaptures: true, pendingActions: true, add: true, replace: true, deleteForSession: true },
  selfEditJobs: { get: true, byRequest: true, page: true, add: true, update: true },
  automationScripts: { add: true, get: true, list: true, replace: true },
  automationRuns: { get: true, byGrant: true, byRequest: true, add: true, replace: true, list: true, active: true, hasActive: true },
  automationGrants: { get: true, byRequest: true, add: true, replace: true, list: true },
  automationArtifacts: { get: true, list: true, add: true, reserve: true, write: true, replaceWrite: true, pending: true, blobReferences: true, stagingReferences: true, hasPending: true, stagedUsage: true, deleteForSession: true },
  sessionTypes: { get: true, list: true, add: true, ensure: true, save: true, delete: true, latestSettings: true, latestSettingsOfAll: true, settingsVersions: true, addSettings: true },
  sessionSettings: { latest: true, versions: true, add: true },
  queueLeases: { ofSession: true, add: true, save: true, delete: true, expired: true },
  turnActions: { append: true, latest: true },
  approvalClaims: { get: true, claim: true, release: true, ofApprovals: true, deleteOf: true },
  sessionAgents: { active: true, history: true, add: true, end: true },
  sessionViews: { upsert: true, ofSessions: true },
  harnessSessions: { find: true, upsert: true, updateCoverage: true },
  projects: { create: true, get: true, getBySlug: true, list: true, update: true, renameOnce: true, remove: true, addRepo: true, listRepos: true, getRepo: true, updateRepo: true, removeRepo: true },
  sessionProjects: { bind: true, get: true, listByProject: true, remove: true },
  sessionFolders: { list: true, prefs: true, add: true, remove: true, setAccess: true, setProjectFolders: true, seedOnce: true },
  projectPeople: { add: true, list: true, remove: true },
  labels: { list: true, create: true, update: true, delete: true, listCategories: true, createCategory: true, renameCategory: true, deleteCategory: true, listAssignments: true, setAssignments: true },
  issues: { create: true, get: true, getByNumber: true, list: true, update: true, setLabels: true, listLabels: true, listLabelsOf: true, addLink: true, listLinks: true, listLinksOf: true, appendEvent: true, listEvents: true, getMilestone: true, listMilestones: true, createMilestone: true, updateMilestone: true, removeByProject: true },
  documentVersions: { append: true, latest: true, get: true, list: true, keys: true, purgeContent: true, prune: true, putBlob: true, getBlobs: true },
  memoryLabels: { list: true, get: true, getById: true, add: true, ensure: true, save: true, delete: true },
  toolGroups: { list: true, get: true, getByName: true, put: true, delete: true },
  pluginData: { getCollection: true, putCollection: true, listMigrations: true, recordMigration: true, create: true, get: true, list: true, update: true, delete: true, query: true, count: true, usage: true, upsert: true, putFile: true, listFiles: true, deleteFile: true, deleteFilesOfRecord: true, fileUsage: true, referencedHashes: true, purge: true, events: true, eventHead: true, pruneEvents: true, takeRecords: true },
  pluginVectors: { capabilities: true, getState: true, putState: true, put: true, deleteRecord: true, deleteGeneration: true, countGeneration: true, nearest: true, listUnembedded: true, markEmbedded: true },
  lineage: { put: true, listByProject: true, listByChild: true, listByParent: true },
  browserProfiles: { list: true, get: true, getByName: true, put: true, delete: true },
  computerProfiles: { list: true, get: true, getByName: true, put: true, delete: true },
  sessions: { get: true, holdKeys: true, list: true, countOfType: true, childrenOfMany: true, childrenOf: true, byIds: true, childCounts: true, byKey: true, addOnce: true, add: true, save: true, move: true, setTitle: true, teamsOf: true, fillTeam: true, delete: true },
  timelines: { get: true, ofSession: true, add: true, append: true, head: true, turnCount: true, copyMembership: true },
  turns: { working: true, updateActivity: true, usage: true, usageOfSessions: true, get: true, byExternalRef: true, add: true, save: true, lockForUsage: true, settleUsage: true, move: true, personAsked: true, touch: true, stateOf: true, holderOf: true, claim: true, claimNext: true, anyPending: true, current: true, resolve: true, cancelWaiting: true, awaitingDue: true, cancelPending: true, markCancel: true, liveness: true, reload: true, stale: true, activeByState: true, usageReport: true, waiting: true, inFlight: true, onTimelines: true, onTimeline: true, onTimelinePage: true, onTimelineBefore: true, tailOfTimeline: true },
  messages: { append: true, get: true, count: true, turnsOf: true, firstUserOfTurns: true, ofTurns: true, newestOfTurns: true, bySequences: true, byIds: true, mentioning: true },
  toolCalls: { get: true, ofTurn: true, byToolUseIds: true, ofTurns: true, byToolUseIdsOfTurns: true, byParkedToken: true, add: true, save: true, overdue: true },
  feedback: { turnFeedback: true, messageFeedback: true, add: true, save: true, delete: true, turnTally: true, messageTally: true },
  events: { applied: true, mark: true, last: true },
  summaries: { add: true, latest: true, revisions: true, coveringTurns: true, coveringTurnsOfSession: true, putTurnSummary: true, turnSummariesFor: true, turnSummariesOf: true, removeTurnSummaries: true },
  memories: { add: true, get: true, save: true, setTags: true, setKind: true, carrying: true, labelCounts: true, setCluster: true, setSupersededBy: true, remove: true, active: true, ofSession: true, search: true, claimUnembedded: true, setEmbeddingModel: true, claimUnresolved: true, lockBoundary: true, neighbours: true, sameStatement: true, clusterMembers: true, ofCluster: true, unresolvedCopies: true, lockEach: true, supersededByAny: true, tombstoned: true, addTombstone: true, clearTombstones: true, fillTeam: true, tombstones: true, getTombstone: true, removeTombstone: true, embeddingStatus: true, page: true, byExternalKey: true, requeue: true, addChange: true, changesOf: true, forgetStatements: true },
  edges: { add: true, put: true, ofTurn: true, ofSession: true, removeOfTurn: true },
  vectors: { write: true, ofOwner: true, ofOwners: true, ownersWithVectors: true, copyOwner: true, deleteOfOwner: true, deleteOfOwnerExcept: true, modelCounts: true, scan: true },
  vectorIndex: { put: true, remove: true, nearest: true },
  embeddingJobs: { enqueue: true, get: true, claim: true, releaseClaims: true, lockJobs: true, recordAttempt: true, markDone: true, giveUp: true, requeue: true, statusCounts: true, remove: true, summarySources: true, fileUnitSources: true },
  search: { edges: true, summaries: true, fileUnits: true },
  traces: { add: true, get: true, save: true, ofTurn: true },
  usage: { record: true, remove: true, totalsOfTurns: true, recordContext: true, contextsOfTurns: true, recordPromptSnapshot: true, promptSnapshot: true, callsOfTurns: true, reportByOperation: true },
  operationRuns: { insertRun: true, get: true, list: true, recent: true, attemptsFor: true, listAttempts: true, purgeOperationFeatures: true, agreement: true, calibration: true, latencyAndCost: true },
  requests: { add: true, get: true, save: true, move: true, saveWhileQueued: true, locked: true, nextSeq: true, byKey: true, queued: true, answers: true, steers: true, depth: true, ofSession: true, appliedTo: true, expired: true, resequence: true, queuedAttempts: true, lastUserRequestAt: true },
  jobs: { add: true, get: true, save: true, countRunning: true, listBySession: true, running: true, runningOf: true, finish: true, markLost: true, claimDelivery: true, recordDelivery: true, undelivered: true },
  timers: { add: true, get: true, list: true, countOpen: true, due: true, move: true },
  approvalAsks: { add: true, get: true, save: true, ofRoot: true, pendingOf: true, pendingCounts: true, pending: true, close: true },
  sessionFiles: { add: true, get: true, listBySession: true, countBySession: true, setMessage: true, markDeleted: true, countRefs: true, deleteForSession: true, unreferenced: true, purgeByBlob: true, claimIngest: true, lockIngest: true, setIngest: true, recordIngestFailure: true, releaseIngest: true, ingestCounts: true },
  sessionFileUnits: { replaceForFile: true, listByFile: true, get: true, countByFile: true, deleteForFile: true, deleteForSession: true },
  secrets: { add: true, getForUse: true, find: true, list: true, listByTenant: true, replace: true, delete: true, touch: true },
  secretKeys: { ensure: true, get: true, current: true, list: true, listAll: true, rewrap: true, retire: true },
  apiTokens: { create: true, getForAuth: true, list: true, touch: true, revoke: true },
  pluginReactions: { putReaction: true, getReaction: true, listReactions: true, deleteReaction: true, advanceCursor: true, enqueueDelivery: true, dueDeliveries: true, saveDelivery: true, listDeliveries: true },
} satisfies { readonly [Repository in keyof ServiceRepositories]: { readonly [Method in keyof ServiceRepositories[Repository]]: true } };

export function borrowTurnUnit(uow: ISessionUnitOfWork, check: () => void): { readonly unit: ISessionUnitOfWork; revoke(): void } {
  const revoked: (() => void)[] = [];
  const sources = Object.fromEntries(Object.keys(REPOSITORIES).map(name => [name, Reflect.get(uow, name)]));
  const owners = new Set<unknown>([uow, ...Object.values(sources).filter(value => value !== null && (typeof value === "object" || typeof value === "function"))]);
  const data = (result: unknown): unknown => {
    check();
    if (owners.has(result) || (result !== null && typeof result === "object"
      && typeof Reflect.get(result, "commit") === "function" && typeof Reflect.get(result, "rollback") === "function")) {
      throw new Error("service callback cannot receive a raw transaction owner");
    }
    return result;
  };
  const method = (target: object, key: string, asynchronous: boolean): object => {
    const callable = Proxy.revocable((...args: unknown[]) => {
      check();
      const result = Reflect.apply(Reflect.get(target, key), target, args);
      return asynchronous ? Promise.resolve(result).then(data) : data(result);
    }, {});
    revoked.push(callable.revoke);
    return callable.proxy;
  };
  const facade = (members: object, settlement = false): object => {
    const view = Proxy.revocable(Object.freeze(members), {
      get(target, key, receiver) {
        check();
        if (settlement && (key === "commit" || key === "rollback" || key === Symbol.asyncDispose || key === "withEventLog" || key === "afterCommit")) {
          throw new Error("service callback cannot settle its generation transaction");
        }
        return Reflect.get(target, key, receiver);
      },
    });
    revoked.push(view.revoke);
    return view.proxy;
  };
  const members: Record<string, unknown> = Object.create(null);
  for (const [name, methods] of Object.entries(REPOSITORIES)) {
    const repository: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(methods)) repository[key] = method(sources[name], key, true);
    members[name] = facade(repository);
  }
  const transaction = {
    async transactionCapabilities() {
      const capability = await uow.transactionCapabilities?.();
      return { ownership: TransactionOwnership.Borrowed, afterCommit: capability?.afterCommit === true };
    },
  };
  members.transactionCapabilities = method(transaction, "transactionCapabilities", true);
  members.lostConnection = method(uow, "lostConnection", false);
  members.leaseTimeout = method(uow, "leaseTimeout", false);
  return {
    unit: facade(members, true) as ISessionUnitOfWork,
    revoke() { for (const revoke of revoked) revoke(); },
  };
}
