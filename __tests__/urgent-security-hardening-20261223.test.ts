import { describe, expect, it, vi } from "vitest";
import { normalizeChannelConfig, DEFAULT_CONFIG } from "../lib/messaging-channels";
import { sendOutbound } from "../lib/messaging-send";
import {
  assertSafeMessagingOutboundUrl,
  assertSafeSmtpTarget,
  validateMessagingOutboundUrl,
  validateSmtpOutboundTarget,
} from "../lib/safe-outbound-url";
import { sendMail } from "../lib/smtp-client";
import { validateOutgoingMessage, MAX_TEXT_LENGTH } from "../lib/messages";
import { PORTAL_MIN_PASSWORD_LENGTH, validatePortalPasswordChoice } from "../lib/portal";

describe("H-6: Messaging channels SSRF & SMTP port hardening", () => {
  it("blocks private/loopback/metadata/internal URLs in normalizeChannelConfig for SMS and WhatsApp BSP", () => {
    const blockedUrls = [
      "https://127.0.0.1/send",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/api",
      "https://192.168.1.10/api",
      "https://[::1]/api",
      "https://localhost/api",
      "https://service.railway.internal/v1",
      "https://user:pass@gw.example/send",
      "https://gw.example:22/send",
      "https://intranet/send",
    ];
    for (const url of blockedUrls) {
      expect(normalizeChannelConfig("sms", { url }, false).ok).toBe(false);
      expect(normalizeChannelConfig("whatsapp", { provider: "bsp", apiBaseUrl: url }, false).ok).toBe(false);
      expect(validateMessagingOutboundUrl(url).ok).toBe(false);
    }
    expect(normalizeChannelConfig("sms", { url: "https://gw.example/send" }, false).ok).toBe(true);
    expect(
      normalizeChannelConfig("whatsapp", { provider: "bsp", apiBaseUrl: "https://waba-v2.360dialog.io" }, true).ok,
    ).toBe(true);
  });

  it("blocks private SMTP hosts and non-mail ports in normalizeChannelConfig and sendMail", async () => {
    expect(normalizeChannelConfig("email", { host: "127.0.0.1", port: 587 }, false).ok).toBe(false);
    expect(normalizeChannelConfig("email", { host: "10.0.0.1", port: 587 }, false).ok).toBe(false);
    expect(normalizeChannelConfig("email", { host: "redis.railway.internal", port: 587 }, false).ok).toBe(false);
    expect(normalizeChannelConfig("email", { host: "smtp.gmail.com", port: 6379 }, false).ok).toBe(false);
    expect(normalizeChannelConfig("email", { host: "smtp.gmail.com", port: 5432 }, false).ok).toBe(false);
    expect(validateSmtpOutboundTarget("smtp.gmail.com", 587).ok).toBe(true);
    expect(validateSmtpOutboundTarget("169.254.169.254", 587).ok).toBe(false);

    const dnsBlocked = await assertSafeSmtpTarget("rebind.example.com", 587, {
      resolveDns: async () => ["10.0.0.8"],
    });
    expect(dnsBlocked.ok).toBe(false);

    const dnsUrlBlocked = await assertSafeMessagingOutboundUrl("https://rebind.example.com/send", {
      resolveDns: async () => ["93.184.216.34", "127.0.0.1"],
    });
    expect(dnsUrlBlocked.ok).toBe(false);

    const smtpRefused = await sendMail(
      { host: "127.0.0.1", port: 6379, security: "starttls", username: "", password: "" },
      { fromAddress: "a@example.com", fromName: "A", to: "b@example.com", subject: "s", text: "t" },
    );
    expect(smtpRefused.ok).toBe(false);
  });

  it("enforces redirect: 'error' and blocks SSRF URLs in sendOutbound for SMS and WhatsApp BSP", async () => {
    const fetchSpy = vi.fn(async () => new Response("OK", { status: 200 }));
    const smsRes = await sendOutbound(
      { channel: "sms", to: "771000001", body: "اختبار", patientId: 1, purpose: "test", actor: "admin" },
      {
        channel: async () => ({
          view: { enabled: true, config: { ...DEFAULT_CONFIG.sms, url: "https://gw.example/send" } },
          secret: "secret",
        }),
        record: async () => 1,
        fetchImpl: fetchSpy as never,
      },
    );
    expect(smsRes.ok).toBe(true);
    const smsInit = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(smsInit.redirect).toBe("error");

    const blockedFetch = vi.fn();
    const blockedSms = await sendOutbound(
      { channel: "sms", to: "771000001", body: "اختبار", patientId: 1, purpose: "test", actor: "admin" },
      {
        channel: async () => ({
          view: { enabled: true, config: { ...DEFAULT_CONFIG.sms, url: "https://169.254.169.254/latest" } },
          secret: "secret",
        }),
        record: async () => 1,
        fetchImpl: blockedFetch as never,
      },
    );
    expect(blockedSms.ok).toBe(false);
    expect(blockedFetch).not.toHaveBeenCalled();

    const blockedWa = await sendOutbound(
      { channel: "whatsapp", to: "771000001", body: "اختبار", patientId: 1, purpose: "test", actor: "admin" },
      {
        channel: async () => ({
          view: {
            enabled: true,
            config: { ...DEFAULT_CONFIG.whatsapp, provider: "bsp", apiBaseUrl: "https://127.0.0.1:8080" },
          },
          secret: "secret",
        }),
        record: async () => 1,
        fetchImpl: blockedFetch as never,
      },
    );
    expect(blockedWa.ok).toBe(false);
    expect(blockedFetch).not.toHaveBeenCalled();
  });
});

describe("Portal password policy & messaging validation fixes", () => {
  it("aligns backend portal password minimum length to 10 characters", () => {
    expect(PORTAL_MIN_PASSWORD_LENGTH).toBe(10);
    expect(validatePortalPasswordChoice("Abc12345").ok).toBe(false);
    expect(validatePortalPasswordChoice("Abc123456").ok).toBe(false);
    expect(validatePortalPasswordChoice("Abc1234567").ok).toBe(true);
  });

  it("accepts replyToId alias from portal UI, preserves voice replies, and caps caption length", () => {
    const textReply = validateOutgoingMessage(
      { type: "staff_all" },
      { kind: "text", body: "رد من البوابة", replyToId: 42 },
    );
    expect(textReply.ok).toBe(true);
    if (textReply.ok) expect(textReply.value.replyToId).toBe(42);

    const voiceReply = validateOutgoingMessage(
      { type: "staff_all" },
      { kind: "voice", voiceMime: "audio/webm", voiceData: "QUJD", voiceMs: 3000, replyToId: 19 },
    );
    expect(voiceReply.ok).toBe(true);
    if (voiceReply.ok) expect(voiceReply.value.replyToId).toBe(19);

    const oversizedVoiceCaption = validateOutgoingMessage(
      { type: "staff_all" },
      {
        kind: "voice",
        voiceMime: "audio/webm",
        voiceData: "QUJD",
        voiceMs: 3000,
        body: "أ".repeat(MAX_TEXT_LENGTH + 1),
      },
    );
    expect(oversizedVoiceCaption.ok).toBe(false);

    const pngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString("base64");
    const oversizedFileCaption = validateOutgoingMessage(
      { type: "staff_all" },
      {
        kind: "file",
        fileMime: "image/png",
        fileName: "xray.png",
        fileData: pngBase64,
        body: "أ".repeat(MAX_TEXT_LENGTH + 1),
      },
    );
    expect(oversizedFileCaption.ok).toBe(false);
  });
});
