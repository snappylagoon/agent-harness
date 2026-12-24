import { expect, it } from "bun:test";
import { ConnectionTransactions } from "../../packages/storage/src/orm/mikro/Unit";

it("two sequential leases count two acquisitions, per label", async () => {
  const transactions = new ConnectionTransactions();
  (await transactions.acquire(undefined, "one"))();
  (await transactions.acquire(undefined, "two"))();
  expect(transactions.acquisitions).toBe(2);
  expect([...transactions.acquisitionsByLabel()]).toEqual([["one", 1], ["two", 1]]);
});
