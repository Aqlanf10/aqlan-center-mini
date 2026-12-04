import { describe, expect, it } from "vitest";
import { assertResolvablePublicHost, isPrivateOrSpecialIp } from "../lib/safe-outbound-url";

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
