import type { Visibility } from "../Access";
import type { MemoryBoundary } from "../MemoryBoundary";
import type { SessionVector, VectorOwnerKind } from "../records";
import type { HistoryCandidates } from "./Search";

export type VectorWithin =
  | {
      readonly kind: "history";
      readonly tenant: string;
      readonly ownerKind: VectorOwnerKind;
      readonly visible?: Visibility | null;
      readonly sessionId?: string | null;
      readonly candidates?: HistoryCandidates | null;
    }
  | {
      readonly kind: "memory";
      readonly boundary: MemoryBoundary;
      readonly exclude: string;
    };

export type NearestQuery = {
  readonly vector: readonly number[];
  readonly model: string;
  readonly k: number;
  readonly scanLimit: number;
  readonly within: VectorWithin;
};

export type NearestHit = { readonly ownerKind: VectorOwnerKind; readonly ownerId: string; readonly score: number };

export type Nearest = {
  readonly hits: readonly NearestHit[];
  readonly scanned: number;
  readonly truncated: boolean;
};

export interface IVectorIndex {
  put(vector: SessionVector): Promise<void>;

  remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<number>;

  nearest(query: NearestQuery): Promise<Nearest>;
}
