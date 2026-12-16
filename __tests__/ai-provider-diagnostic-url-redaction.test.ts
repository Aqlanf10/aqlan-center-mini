import { describe, expect, it } from "vitest";
import { sanitizeProviderDetail } from "../lib/redact";

describe("provider diagnostic URL credentials", () => {
  it.each([
    "https://example.test/v1?mode=probe&key=retired-synthetic",
    "https://example.test/v1?access_token=retired-synthetic",
    "https://synthetic-user:retired-synthetic@example.test/v1",
    "HTTPS://synthetic%40user:retired%3Avalue@example.test/v1",
    "https://retired-synthetic@example.test/v1",
    "https://example.test/v1?%6bey=retired-synthetic",
    "https://example.test/v1?mode=probe&access%5Ftoken=retired-synthetic",
    "https://example.test/v1?%61pi%2Dkey=retired-synthetic",
    "https://example.test/v1?client%5fsecret=retired-synthetic",
  ])("suppresses credential-bearing diagnostic URL %s", (url) => {
    expect(sanitizeProviderDetail("request failed at " + url)).toBeNull();
    expect(sanitizeProviderDetail("x".repeat(150) + " " + url)).toBeNull();
  });

  it.each([
    "request failed at https://example.test/v1?mode=probe",
    "request failed at https://example.test/v1/help",
    "synthetic quota exhausted",
    "request failed at https://example.test/v1?%6dode=probe",
    "request failed at https://example.test/v1?mode=%6bey",
  ])("preserves ordinary diagnostics %s", (message) => {
    expect(sanitizeProviderDetail(message)).toBe(message);
  });
});
