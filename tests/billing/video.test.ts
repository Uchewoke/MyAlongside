import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it } from "vitest";
import { DailyVideoProvider, JaasVideoProvider, getVideoProvider, newRoomName, type VideoRoomRequest } from "../../backend/src/services/billing/video-provider";
import { computeOpenSlots, joinWindow, videoDisplayName } from "../../backend/src/services/billing/live-sessions.service";

const EXP = () => Math.floor(room.expiresAt.getTime() / 1000);
const NBF = () => Math.floor(room.notBefore.getTime() / 1000);

const room: VideoRoomRequest = {
  roomName: "ma-0123456789abcdef0123456789abcdef",
  notBefore: new Date("2026-12-01T17:50:00Z"),
  expiresAt: new Date("2026-12-01T19:00:00Z"),
  voiceOnly: false,
};

describe("video rooms", () => {
  it("room names are random, 128-bit, and never contain ids", () => {
    const a = newRoomName();
    expect(a).toMatch(/^ma-[0-9a-f]{32}$/);
    expect(newRoomName()).not.toBe(a);
  });

  it("Daily: private 2-person room that expires, then a personal token per participant", async () => {
    const calls: { url: string; body: any }[] = [];
    const fake = (async (url: string, init: any) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url.endsWith("/rooms") && calls.filter((c) => c.url.endsWith("/rooms")).length > 1) {
        return new Response(JSON.stringify({ error: "invalid-request-error", info: `a room named ${body.name} already exists` }), { status: 400 });
      }
      return new Response(JSON.stringify(url.endsWith("/meeting-tokens") ? { token: "tok.en" } : { name: body.name }), { status: 200 });
    }) as unknown as typeof fetch;
    const daily = new DailyVideoProvider("key", "myalongside", fake);

    await daily.ensureRoom(room);
    await daily.ensureRoom(room); // second participant: "already exists" is fine
    const url = await daily.joinUrl({ ...room, voiceOnly: true }, { id: "u1", displayName: "Mentee", isHost: false });

    expect(calls[0].body).toMatchObject({ name: room.roomName, privacy: "private", properties: { max_participants: 2, exp: EXP(), nbf: NBF(), eject_at_room_exp: true } });
    expect(calls[2].body.properties).toMatchObject({ room_name: room.roomName, user_name: "Mentee", is_owner: false, start_video_off: true, exp: EXP() });
    expect(url).toBe(`https://myalongside.daily.co/${room.roomName}?t=tok.en`);
  });

  it("Daily: real API errors are not swallowed", async () => {
    const fake = (async () => new Response(JSON.stringify({ error: "authentication-error" }), { status: 401 })) as unknown as typeof fetch;
    await expect(new DailyVideoProvider("bad", "d", fake).ensureRoom(room)).rejects.toThrow(/401/);
  });

  it("JaaS: RS256 JWT scoped to the room, time-boxed, recording off, host is moderator", async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().replace(/\n/g, "\\n");
    const jaas = new JaasVideoProvider("vpaas-magic-cookie-abc", "key1", pem);
    const url = new URL(await jaas.joinUrl(room, { id: "m1", displayName: "Sam", isHost: true }));
    expect(url.host).toBe("8x8.vc");
    expect(url.pathname).toBe(`/vpaas-magic-cookie-abc/${room.roomName}`);
    const token = url.searchParams.get("jwt")!;
    const decoded = jwt.verify(token, publicKey.export({ type: "spki", format: "pem" }), { algorithms: ["RS256"], audience: "jitsi", clockTimestamp: NBF() + 60 }) as any;
    expect(jwt.decode(token, { complete: true })!.header).toMatchObject({ alg: "RS256", kid: "vpaas-magic-cookie-abc/key1" });
    expect(decoded).toMatchObject({ sub: "vpaas-magic-cookie-abc", room: room.roomName, exp: EXP(), nbf: NBF() });
    expect(decoded.context.user).toMatchObject({ id: "m1", name: "Sam", moderator: "true" });
    expect(decoded.context.features).toMatchObject({ recording: "false", livestreaming: "false", transcription: "false" });
    const mentee = new URL(await jaas.joinUrl(room, { id: "u1", displayName: "Mentee", isHost: false }));
    expect((jwt.decode(mentee.searchParams.get("jwt")!) as any).context.user.moderator).toBe("false");
  });

  describe("provider selection", () => {
    const saved = { ...process.env };
    afterEach(() => {
      process.env = { ...saved };
    });
    it("refuses the public mock provider in production", () => {
      process.env.NODE_ENV = "production";
      delete process.env.VIDEO_PROVIDER;
      expect(() => getVideoProvider()).toThrow(/production/);
    });
    it("requires credentials for real providers", () => {
      process.env.VIDEO_PROVIDER = "daily";
      delete process.env.DAILY_API_KEY;
      expect(() => getVideoProvider()).toThrow(/DAILY_API_KEY/);
    });
  });
});

describe("session timing and privacy", () => {
  it("join opens 10 minutes before and closes 15 minutes after the scheduled end", () => {
    const { opens, closes } = joinWindow({ startsAt: new Date("2026-12-01T18:00:00Z"), durationMinutes: 45 });
    expect(opens.toISOString()).toBe("2026-12-01T17:50:00.000Z");
    expect(closes.toISOString()).toBe("2026-12-01T19:00:00.000Z");
  });

  it("the mentee's display name follows their anonymity settings", () => {
    expect(videoDisplayName({ name: "Jordan Lee", settings: { general: { anonymousMode: true } } }, "mentee")).toBe("Mentee");
    expect(videoDisplayName({ name: "Jordan Lee", settings: { general: { displayNameMode: "anonymous" } } }, "mentee")).toBe("Mentee");
    expect(videoDisplayName({ name: "Jordan Lee", settings: { general: { displayNameMode: "first-name-only" } } }, "mentee")).toBe("Jordan");
    expect(videoDisplayName({ name: "Jordan Lee", settings: {} }, "mentee")).toBe("Jordan Lee");
    expect(videoDisplayName({ name: "Sam Rivera", settings: { general: { anonymousMode: true } } }, "mentor")).toBe("Sam Rivera");
  });

  it("open slots respect availability (mentor's timezone), the 2-hour lead time and existing bookings", () => {
    // Mondays 18:00–20:00 New York. 2026-11-30 is a Monday; 18:00 EST = 23:00 UTC.
    const windows = [{ weekday: 1, startMinute: 18 * 60, endMinute: 20 * 60, timezone: "America/New_York" }];
    const from = new Date("2026-11-30T12:00:00Z");
    const all = computeOpenSlots({ windows, booked: [], from, days: 1 }).map((d) => d.toISOString());
    expect(all).toEqual(["2026-11-30T23:00:00.000Z", "2026-11-30T23:15:00.000Z", "2026-11-30T23:30:00.000Z", "2026-11-30T23:45:00.000Z", "2026-12-01T00:00:00.000Z", "2026-12-01T00:15:00.000Z"]);

    const withBooking = computeOpenSlots({ windows, booked: [{ startsAt: new Date("2026-11-30T23:30:00Z"), durationMinutes: 45 }], from, days: 1 }).map((d) => d.toISOString());
    expect(withBooking).toEqual(["2026-12-01T00:15:00.000Z"]);

    const tooSoon = computeOpenSlots({ windows, booked: [], from: new Date("2026-11-30T22:00:00Z"), days: 1 }).map((d) => d.toISOString());
    expect(tooSoon[0]).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("chat call rooms", () => {
  it("reuses a room with time left and refreshes one that's missing or about to expire", async () => {
    const { roomNeedsRefresh } = await import("../../backend/src/services/video/chat-calls.service");
    const now = new Date("2026-12-01T18:00:00Z");
    expect(roomNeedsRefresh(null, now)).toBe(true);
    expect(roomNeedsRefresh(new Date("2026-12-01T18:10:00Z"), now)).toBe(true); // < 15 min left
    expect(roomNeedsRefresh(new Date("2026-12-01T19:30:00Z"), now)).toBe(false);
  });
});
