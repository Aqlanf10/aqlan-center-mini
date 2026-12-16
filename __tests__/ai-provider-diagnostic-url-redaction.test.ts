import { describe, expect, it } from "vitest";
import { sanitizeProviderDetail } from "../lib/redact";

describe("provider diagnostic URL credentials", () => {
  it.each([
    "https://example.test/v1?mode=probe&key=retired-synthetic",
    "https://example.test/v1?access_token=retired-synthetic",
    "https://synthetic-user:retired-synthetic@example.test/v1",
    "HTTPS://synthetic%40user:retired%3Avalue@example.test/v1",
    "https://retired-synthetic@example.test/v1",
  ])("suppresses credential-bearing diagnostic URL %s", (url) => {
    expect(sanitizeProviderDetail("request failed at " + url)).toBeNull();
    expect(sanitizeProviderDetail("x".repeat(150) + " " + url)).toBeNull();
  });

  it.each([
    "request failed at https://example.test/v1?mode=probe",
    "request failed at https://example.test/v1/help",
    "synthetic quota exhausted",
  ])("preserves ordinary diagnostics %s", (message) => {
    expect(sanitizeProviderDetail(message)).toBe(message);
  });
});
