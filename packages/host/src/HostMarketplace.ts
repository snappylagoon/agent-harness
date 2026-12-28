import type * as Marketplace from "@agent-harness/plugin-marketplace";

/** Narrow host-owned capability over the marketplace plugin's community flow and store. */
export type HostMarketplace = {
  readonly communitySuffix: string;
  readonly communityEvent: typeof Marketplace.CommunityEvent;
  readonly communityFlow: typeof Marketplace.CommunityFlow;
  readonly communityState: typeof Marketplace.CommunityState;
  readonly engineStatus: typeof Marketplace.EngineStatus;
  readonly marketplaceKind: typeof Marketplace.MarketplaceKind;
  readonly scope: typeof Marketplace.Scope;
  readonly communityActions: typeof Marketplace.communityActions;
  readonly communitySpec: typeof Marketplace.communitySpec;
  readonly initialCommunityState: typeof Marketplace.initialCommunityState;
  readonly reduceCommunity: typeof Marketplace.reduceCommunity;
  readonly engineInstaller: typeof Marketplace.EngineInstaller;
  readonly marketplaceStore: typeof Marketplace.MarketplaceStore;
};
