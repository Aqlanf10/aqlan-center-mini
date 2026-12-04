import { describe, expect, it } from "vitest";
import { assertResolvablePublicHost, isPrivateOrSpecialIp, validateOutboundUrl } from "../lib/safe-outbound-url";

describe("IPv6 outbound address boundary", () => {
  it.each([
    "0:0:0:0:0:0:0:1",
    "0:0:0:0:0:0:0:0",
    "0:0:0:0:0:ffff:7f00:1",
    "0:0:0:0:0:ffff:a00:1",
    "::ffff:192.168.1.1",
    "fe80::1",
    "fe90::1",
    "fea0::1",
    "febf::1",
    "fec0::1",
    "fe80::1%eth0",
    "fd00::1",
  ])("rejects nonpublic IPv6 address %s", (address) => {
    expect(isPrivateOrSpecialIp(address)).toBe(true);
  });

  it.each(["2606:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8"])(
    "keeps a public address eligible: %s", (address) => {
      expect(isPrivateOrSpecialIp(address)).toBe(false);
    },
  );

  it("rejects mixed DNS answers containing a nonpublic expanded IPv6 address", async () => {
    const result = await assertResolvablePublicHost("provider.example", {
      resolveDns: async () => ["2606:4700::1111", "0:0:0:0:0:ffff:7f00:1"],
    });
    expect(result.ok).toBe(false);
  });
});


describe("outbound DNS answer and absolute hostname boundary", () => {
  it.each(["https://localhost./", "https://metadata.google.internal./", "https://service.local./", "https://service.localhost./"])(
    "rejects blocked absolute hostname %s even outside production", (url) => {
      expect(validateOutboundUrl(url, { isProduction: false }).ok).toBe(false);
    },
  );

  it.each(["", "provider.example", "not-an-ip", "999.1.2.3"])(
    "rejects an invalid DNS answer even when another answer is public: %s", async (address) => {
      const result = await assertResolvablePublicHost("provider.example", {
        resolveDns: async () => ["8.8.8.8", address],
      });
      expect(result.ok).toBe(false);
    },
  );

  it("keeps a valid mixed-family public DNS result eligible", async () => {
    const result = await assertResolvablePublicHost("api.openai.com", {
      resolveDns: async () => ["8.8.8.8", "2606:4700::1111"],
    });
    expect(result.ok).toBe(true);
  });
});


describe("outbound provider query parameter policy", () => {
  it.each([
    "redirect", "redirect_uri", "CALLBACK", "next", "url",
    "%72edirect", "redirect%5Furi", "%63allback", "n%65xt", "%75rl",
  ])("rejects blocked parameter name %s after URL parsing", (name) => {
    expect(validateOutboundUrl(`https://api.openai.com/v1/responses?${name}=synthetic`, { isProduction: true }).ok).toBe(false);
  });

  it("rejects a blocked parameter without an explicit value", () => {
    expect(validateOutboundUrl("https://api.openai.com/v1/responses?redirect", { isProduction: true }).ok).toBe(false);
  });

  it("does not reject a permitted parameter merely because its value contains a blocked word", () => {
    expect(validateOutboundUrl("https://api.openai.com/v1/responses?api-version=synthetic&label=redirect", { isProduction: true }).ok).toBe(true);
  });
});
