import { describe, expect, it } from "bun:test";
import { assertPublicUrl, UrlGuardCode, type UrlGuardOptions } from "../../packages/webhooks/src";

const PUBLIC = "93.184.216.34";
const resolver = (map: Record<string, string[]>) => async (host: string) => map[host] ?? [PUBLIC];

describe("webhook URL guard", () => {
  const cases: { name: string; url: string; options?: UrlGuardOptions; code: UrlGuardCode | null }[] = [
    { name: "https to a public host", url: "https://example.com/hook", code: null },
    { name: "http is refused", url: "http://example.com/hook", code: UrlGuardCode.Scheme },
    { name: "other scheme", url: "ftp://example.com/", code: UrlGuardCode.Scheme },
    { name: "not a URL", url: "nope", code: UrlGuardCode.InvalidUrl },
    { name: "user info", url: "https://user:pw@example.com/", code: UrlGuardCode.UserInfo },
    { name: "10.x", url: "https://10.1.2.3/", code: UrlGuardCode.PrivateAddress },
    { name: "172.16/12", url: "https://172.20.0.1/", code: UrlGuardCode.PrivateAddress },
    { name: "192.168", url: "https://192.168.1.1/", code: UrlGuardCode.PrivateAddress },
    { name: "metadata address", url: "https://169.254.169.254/latest", code: UrlGuardCode.PrivateAddress },
    { name: "carrier grade NAT", url: "https://100.64.0.1/", code: UrlGuardCode.PrivateAddress },
    { name: "0.0.0.0", url: "https://0.0.0.0/", code: UrlGuardCode.PrivateAddress },
    { name: "IPv6 loopback", url: "https://[::1]/", code: UrlGuardCode.PrivateAddress },
    { name: "IPv6 unique local (aws metadata)", url: "https://[fd00:ec2::254]/", code: UrlGuardCode.PrivateAddress },
    { name: "IPv6 link local", url: "https://[fe80::1]/", code: UrlGuardCode.PrivateAddress },
    { name: "IPv4 mapped private", url: "https://[::ffff:10.0.0.1]/", code: UrlGuardCode.PrivateAddress },
    { name: "decimal IP", url: "https://2130706433/", code: UrlGuardCode.PrivateAddress },
    { name: "hex IP", url: "https://0x7f.1/", code: UrlGuardCode.PrivateAddress },
    { name: "octal IP", url: "https://0177.0.0.1/", code: UrlGuardCode.PrivateAddress },
    { name: "host resolving to private", url: "https://internal.example/", code: UrlGuardCode.PrivateAddress },
    { name: "host resolving to mixed", url: "https://mixed.example/", code: UrlGuardCode.PrivateAddress },
    { name: "host that does not resolve", url: "https://gone.example/", code: UrlGuardCode.ResolveFailed },
    { name: "loopback refused by default", url: "https://127.0.0.1/", code: UrlGuardCode.PrivateAddress },
    { name: "http loopback with the option", url: "http://127.0.0.1:8080/", options: { allowHttpLoopback: true }, code: null },
    { name: "http [::1] with the option", url: "http://[::1]:8080/", options: { allowHttpLoopback: true }, code: null },
    { name: "http public even with the option", url: "http://example.com/", options: { allowHttpLoopback: true }, code: UrlGuardCode.Scheme },
    { name: "private is not loopback with the option", url: "http://10.0.0.1/", options: { allowHttpLoopback: true }, code: UrlGuardCode.PrivateAddress },
  ];

  const hosts = resolver({
    "internal.example": ["10.0.0.5"],
    "mixed.example": [PUBLIC, "192.168.0.9"],
  });
  const resolve = async (host: string): Promise<string[]> => {
    if (host === "gone.example") {
      throw new Error("ENOTFOUND");
    }
    return hosts(host);
  };

  it.each(cases)("$name", async ({ url, options, code }) => {
    const check = assertPublicUrl(url, { resolver: resolve, ...options });
    if (code === null) {
      expect((await check).url.href).toBeTruthy();
    } else {
      await expect(check).rejects.toMatchObject({ code });
    }
  });
});
