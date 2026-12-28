import {
  COMMUNITY_MARKETPLACE,
  CommunityEvent,
  CommunityFlow,
  CommunityState,
  EngineInstaller,
  EngineStatus,
  MarketplaceKind,
  MarketplaceStore,
  Scope,
  communityActions,
  communitySpec,
  initialCommunityState,
  reduceCommunity,
} from "@agent-harness/plugin-marketplace";

import type { HostMarketplace } from "./HostMarketplace";

/** The host composition root wiring the concrete marketplace plugin values into HostMarketplace. */
export const hostMarketplace = {
  communitySuffix: `@${COMMUNITY_MARKETPLACE}`,
  communityEvent: CommunityEvent,
  communityFlow: CommunityFlow,
  communityState: CommunityState,
  engineStatus: EngineStatus,
  marketplaceKind: MarketplaceKind,
  scope: Scope,
  communityActions,
  communitySpec,
  initialCommunityState,
  reduceCommunity,
  engineInstaller: EngineInstaller,
  marketplaceStore: MarketplaceStore,
} satisfies HostMarketplace;
