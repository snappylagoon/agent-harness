export interface ISessionEventRepository {
  applied(turnId: string, seq: number): Promise<boolean>;

  mark(turnId: string, seq: number, kind: string): Promise<void>;

  last(turnId: string): Promise<number>;
}
