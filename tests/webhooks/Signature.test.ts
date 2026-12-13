import { describe, expect, it } from "bun:test";
import { generateSecret, sign, verify } from "../../packages/webhooks/src";

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const ID = "msg_p5jXN8AQM9LWM0D4loKWxJek";
const BODY = '{"test": 2432232314}';
const EXPECTED = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";

describe("webhook signature", () => {
  it("matches the Standard Webhooks vector", async () => {
    expect(await sign(SECRET, ID, 1614265330, BODY)).toBe(EXPECTED);
  });

  const cases: { name: string; input: Partial<Parameters<typeof verify>[0]>; ok: boolean }[] = [
    { name: "valid", input: {}, ok: true },
    { name: "one of several entries", input: { signature: `v1,AAAA ${EXPECTED}` }, ok: true },
    { name: "wrong body", input: { body: "{}" }, ok: false },
    { name: "wrong signature", input: { signature: "v1,AAAA" }, ok: false },
    { name: "too old", input: { nowSeconds: 1614265330 + 301 }, ok: false },
    { name: "too new", input: { nowSeconds: 1614265330 - 301 }, ok: false },
    { name: "bad timestamp", input: { timestamp: "x" }, ok: false },
  ];
  it.each(cases)("verify: $name", async ({ input, ok }) => {
    const result = await verify({ secret: SECRET, id: ID, timestamp: "1614265330", body: BODY, signature: EXPECTED, nowSeconds: 1614265330, ...input });
    expect(result).toBe(ok);
  });

  it("generates a whsec_ secret of 32 random bytes", () => {
    const secret = generateSecret();
    expect(secret.startsWith("whsec_")).toBe(true);
    expect(atob(secret.slice(6)).length).toBe(32);
    expect(generateSecret()).not.toBe(secret);
  });
});
