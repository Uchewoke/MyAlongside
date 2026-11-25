/**
 * Video for live Guide sessions.
 *
 *   VIDEO_PROVIDER = daily | jaas | mock
 *
 *   daily — Daily (daily.co). Private rooms that expire after the session;
 *           every participant gets their own short-lived meeting token.
 *           Env: DAILY_API_KEY, DAILY_DOMAIN (the "<sub>" in <sub>.daily.co).
 *   jaas  — 8x8 Jitsi as a Service. Rooms are gated by an RS256 JWT we sign.
 *           Env: JAAS_APP_ID, JAAS_KEY_ID, JAAS_PRIVATE_KEY (PEM; "\n" escapes ok).
 *   mock  — dev only: public meet.jit.si with an unguessable room name.
 *           Refused in production unless ALLOW_MOCK_PROVIDERS=true.
 *
 * Rules for every provider: random room names (never derived from ids),
 * max 2 participants, recording/streaming/transcription off, and access
 * only from 10 minutes before start until the session's end + grace.
 * VERIFY the Daily/JaaS property names against their current docs and your
 * plan before go-live (recording defaults differ by plan).
 */

import crypto from "crypto";
import jwt from "jsonwebtoken";

export interface VideoParticipant {
  id: string;
  displayName: string;
  isHost: boolean;
}

export interface VideoRoomRequest {
  roomName: string;
  notBefore: Date;
  expiresAt: Date;
  voiceOnly: boolean;
}

export interface VideoProvider {
  name: "daily" | "jaas" | "mock";
  /** Idempotent: creating an existing room is not an error. */
  ensureRoom(room: VideoRoomRequest): Promise<void>;
  /** A personal join URL valid until `room.expiresAt`. */
  joinUrl(room: VideoRoomRequest, who: VideoParticipant): Promise<string>;
}

export function newRoomName(): string {
  return `ma-${crypto.randomBytes(16).toString("hex")}`;
}

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

// ── Daily ─────────────────────────────────────────────────────────────────────

export class DailyVideoProvider implements VideoProvider {
  name = "daily" as const;
  constructor(
    private apiKey = process.env.DAILY_API_KEY ?? "",
    private domain = process.env.DAILY_DOMAIN ?? "",
    private fetchImpl: typeof fetch = (...a) => fetch(...a),
    private base = "https://api.daily.co/v1"
  ) {
    if (!apiKey || !domain) throw new Error("DAILY_API_KEY and DAILY_DOMAIN must be set for VIDEO_PROVIDER=daily.");
  }

  private async call(path: string, body: unknown): Promise<any> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(`Daily ${path} failed: ${res.status} ${data?.info ?? data?.error ?? ""}`.trim());
      (err as any).status = res.status;
      (err as any).body = data;
      throw err;
    }
    return data;
  }

  async ensureRoom(room: VideoRoomRequest): Promise<void> {
    try {
      await this.call("/rooms", {
        name: room.roomName,
        privacy: "private",
        properties: {
          nbf: unix(room.notBefore),
          exp: unix(room.expiresAt),
          max_participants: 2,
          eject_at_room_exp: true,
          enable_prejoin_ui: true,
          enable_chat: false,
          start_video_off: room.voiceOnly,
        },
      });
    } catch (err) {
      // Already created by the other participant's join: fine.
      if ((err as any).status === 400 && /already exists/i.test(JSON.stringify((err as any).body ?? ""))) return;
      throw err;
    }
  }

  async joinUrl(room: VideoRoomRequest, who: VideoParticipant): Promise<string> {
    const { token } = await this.call("/meeting-tokens", {
      properties: {
        room_name: room.roomName,
        user_name: who.displayName,
        user_id: who.id,
        is_owner: who.isHost,
        nbf: unix(room.notBefore),
        exp: unix(room.expiresAt),
        eject_at_token_exp: true,
        start_video_off: room.voiceOnly,
      },
    });
    return `https://${this.domain}.daily.co/${room.roomName}?t=${encodeURIComponent(token)}`;
  }
}

// ── 8x8 Jitsi as a Service ────────────────────────────────────────────────────

export class JaasVideoProvider implements VideoProvider {
  name = "jaas" as const;
  private privateKey: string;
  constructor(
    private appId = process.env.JAAS_APP_ID ?? "",
    private keyId = process.env.JAAS_KEY_ID ?? "",
    privateKey = process.env.JAAS_PRIVATE_KEY ?? ""
  ) {
    if (!appId || !keyId || !privateKey) throw new Error("JAAS_APP_ID, JAAS_KEY_ID and JAAS_PRIVATE_KEY must be set for VIDEO_PROVIDER=jaas.");
    this.privateKey = privateKey.replace(/\\n/g, "\n");
  }

  async ensureRoom(): Promise<void> {
    // JaaS rooms exist on first authorized join; the JWT is the gate.
  }

  token(room: VideoRoomRequest, who: VideoParticipant): string {
    return jwt.sign(
      {
        aud: "jitsi",
        iss: "chat",
        sub: this.appId,
        room: room.roomName,
        nbf: unix(room.notBefore),
        exp: unix(room.expiresAt),
        context: {
          user: { id: who.id, name: who.displayName, moderator: who.isHost ? "true" : "false" },
          features: { recording: "false", livestreaming: "false", transcription: "false", "outbound-call": "false", "sip-outbound-call": "false" },
        },
      },
      this.privateKey,
      { algorithm: "RS256", keyid: `${this.appId}/${this.keyId}`, noTimestamp: false }
    );
  }

  async joinUrl(room: VideoRoomRequest, who: VideoParticipant): Promise<string> {
    const config = room.voiceOnly ? "#config.startWithVideoMuted=true" : "";
    return `https://8x8.vc/${this.appId}/${room.roomName}?jwt=${this.token(room, who)}${config}`;
  }
}

// ── Mock (dev only) ───────────────────────────────────────────────────────────

export class MockVideoProvider implements VideoProvider {
  name = "mock" as const;
  async ensureRoom(): Promise<void> {}
  async joinUrl(room: VideoRoomRequest, who: VideoParticipant): Promise<string> {
    return `https://meet.jit.si/${room.roomName}#userInfo.displayName=${encodeURIComponent(JSON.stringify(who.displayName))}`;
  }
}

let override: VideoProvider | null = null;
export function setVideoProviderForTests(p: VideoProvider | null): void {
  override = p;
}

export function getVideoProvider(): VideoProvider {
  if (override) return override;
  const kind = process.env.VIDEO_PROVIDER ?? "mock";
  if (kind === "daily") return new DailyVideoProvider();
  if (kind === "jaas") return new JaasVideoProvider();
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_MOCK_PROVIDERS !== "true") {
    throw new Error('VIDEO_PROVIDER is "mock" in production. Set daily or jaas (or ALLOW_MOCK_PROVIDERS=true for staging).');
  }
  return new MockVideoProvider();
}
