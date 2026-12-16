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
    "https://example.test/v1?%256bey=retired-synthetic",
    "https://example.test/v1?%25256bey=retired-synthetic",
    "https://example.test/v1?%6Gey=retired-synthetic",
    "unexpected?https://example.test/v1?%6bey=retired-synthetic",
    "https://example.test/v1?mode=probe&%2561pi%252Dkey=retired-synthetic",
    "https://example.test/v1?refresh_token=retired-synthetic",
    "https://example.test/v1?%72efresh%5ftoken=retired-synthetic",
    "https://example.test/v1?id_token=retired-synthetic",
    "https://example.test/v1?%78%2dapi%2dkey=retired-synthetic",
    "https://example.test/v1?subscription-key=retired-synthetic",
    "https://example.test/v1?Ocp-Apim-Subscription-Key=retired-synthetic",
    "https://example.test/v1?%61uthorization=retired-synthetic",
    "https://example.test/v1?X-Amz-Credential=retired-synthetic",
    "https://example.test/v1?x%2damz%2dsecurity%2dtoken=retired-synthetic",
    "https://example.test/v1?X-Amz-Signature=retired-synthetic",
    "https://example.test/v1?sig=retired-synthetic",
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
    "request failed at https://example.test/v1?mode=%2526",
    "request failed at https://example.test/v1?refresh_interval=60",
    "request failed at https://example.test/v1?signature_algorithm=sha256",
    "request failed at https://example.test/v1?token_count=4",
  ])("preserves ordinary diagnostics %s", (message) => {
    expect(sanitizeProviderDetail(message)).toBe(message);
  });
});
