import { expect, it, vi } from "vitest";
import { GET } from "../app/api/display/route";

// Exercise the real public projection, with synthetic data and no database.
// The retired display.show_ortho option must never restore an aggregate.
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  activeAnnouncementsForScreen: async () => [],
  getSettings: async () => ({
    "clinic.name": "مركز تجريبي", "clinic.chairs": "2", "display.show_ortho": "true",
    "display.voice_uri": "test-local-ar", "display.voice_rate": "0.82", "display.voice_pause_ms": "415",
    "secret.test_setting": "must-not-leave-the-server",
  }),
  listAppointmentsByDate: async () => [],
  listTodayVisits: async () => ["called", "waiting", "in_chair", "done"].map((status, index) => ({
    id: index + 1, patientName: "نداء تجريبي", status,
    chair: status === "called" ? 1 : status === "in_chair" ? 2 : null,
    arrivedAt: "2026-01-01T09:00:00Z",
    calledAt: status === "waiting" ? null : "2026-01-01T09:10:00Z",
  })),
}));

it("serves masked call guidance but no operational counters or specialty totals", async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  const feed = await response.json();
  expect(Object.keys(feed).sort()).toEqual([
    "announcements", "called", "chairs", "delayNotice", "now", "queue", "speech", "tagline", "voice", "welcomeText",
  ]);
  expect(feed.speech).toEqual({ voiceURI: "test-local-ar", rate: 0.82, pauseMs: 415 });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(JSON.stringify(feed)).not.toContain("must-not-leave-the-server");
  expect(feed.called).toEqual([{
    at: "2026-01-01T09:10:00Z", chair: 1, name: "نداء ت.", speechName: "نداء",
  }]);
  expect(feed.queue).toHaveLength(1);
  expect(feed.queue[0].name).toBe("نداء ت.");
});
