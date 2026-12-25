/**
 * Canonical Day-1 Shared Wire, Admission, Host-Bridge, and Creator Rules Contract (`MVZ-CREATOR-MP-v1`).
 *
 * Zero runtime dependencies. Shared across:
 *   - `verastd/multyverz` (`server/multiplayerAuthRouter.ts`, `src/plugins/multiplayerHostBridge.ts`, `services/multiplayer`)
 *   - `multyverz-plugin-fabric` (`@multyverz/multiplayer-protocol`, `@multyverz/multiplayer-rules-sdk`, `@multyverz/multiplayer-plugin-adapter`)
 *   - `verastd/forge` & `verastd/forge-app` (Gauntlet `G-MP-01..06` validator & Private Creator Studio Claude MCP tools)
 *
 * Enforces all four Owner Decisions locked on 2026-12-24:
 *   1. Free-play / non-wagering only in v1 (zero `VLT` / wallet fields or mutations).
 *   2. Zero freeform player-to-player chat strings in `TIntent` (`SAFE_INTENT_TOKEN_RE` identifier/enum tokens only).
 *   3. Room ceilings: 8 (`mp-turn-table-v1`), 16 (`mp-realtime-arena-v1`), 32 (`mp-social-stage-v1`).
 *   4. Dual-artifact SHA-256 binding (`clientSha256` + `rulesSha256`) and `MVZ-PFG-v1` deterministic RNG.
 */

export const MULTIPLAYER_PROTOCOL_VERSION = 1 as const;
export const MULTIPLAYER_TICKET_ISSUER = 'multyverz-api' as const;
export const MULTIPLAYER_TICKET_AUDIENCE = 'multyverz-colyseus' as const;
export const MULTIPLAYER_CAPABILITY_MATCH = 'multiplayer.room.match' as const;
export const MULTIPLAYER_CAPABILITY_SCORES = 'multiplayer.persistence.scores' as const;

export type CreatorMultiplayerProfileId =
  | 'mp-turn-table-v1'
  | 'mp-realtime-arena-v1'
  | 'mp-social-stage-v1';

export type MultiplayerRoomKind = 'world_zone' | 'creator_match' | 'sandbox';

export interface CreatorProfileSpec {
  readonly id: CreatorMultiplayerProfileId;
  readonly mode: 'turn_based' | 'realtime_tick';
  readonly maxPlayers: number;
  readonly maxIntentsPerSecond: number;
  readonly allowedTickHz: readonly number[];
}

export const CREATOR_MP_PROFILE_SPECS: Readonly<Record<CreatorMultiplayerProfileId, CreatorProfileSpec>> = {
  'mp-turn-table-v1': {
    id: 'mp-turn-table-v1',
    mode: 'turn_based',
    maxPlayers: 8,
    maxIntentsPerSecond: 5,
    allowedTickHz: [0, 1],
  },
  'mp-realtime-arena-v1': {
    id: 'mp-realtime-arena-v1',
    mode: 'realtime_tick',
    maxPlayers: 16,
    maxIntentsPerSecond: 20,
    allowedTickHz: [10, 20],
  },
  'mp-social-stage-v1': {
    id: 'mp-social-stage-v1',
    mode: 'turn_based',
    maxPlayers: 32,
    maxIntentsPerSecond: 8,
    allowedTickHz: [0, 1, 5],
  },
} as const;

export const CREATOR_MP_LIMITS = {
  maxTicketTtlSeconds: 45,
  maxRulesBundleBytes: 512 * 1024,
  maxRulesCompressedBytes: 128 * 1024,
  maxSandboxMemoryBytes: 16 * 1024 * 1024,
  maxCallCpuMs: 2,
  maxConsecutiveTickFaults: 3,
  maxStateJsonBytes: 64 * 1024,
  maxViewerStateJsonBytes: 32 * 1024,
  maxIntentJsonBytes: 4 * 1024,
  maxIntentDepth: 8,
  maxIntentArrayLength: 128,
  maxIntentObjectKeys: 32,
  maxIntentTokenLength: 48,
  emptyRoomDisposeMs: 30_000,
  idleRoomDisposeMs: 15 * 60_000,
} as const;

/**
 * Locked Owner Decision 2 (2026-12-24): No freeform unmoderated text chat inside creator intents.
 * Strings inside player intents must be compact identifier, action, or enum tokens (no spaces or prose).
 */
export const SAFE_INTENT_TOKEN_RE = /^[A-Za-z0-9_.:-]{1,48}$/;

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/* -------------------------------------------------------------------------- */
/*  Ed25519 Single-Use Admission Ticket & Internal Eviction Envelopes         */
/* -------------------------------------------------------------------------- */

export interface MultiplayerTicketClaims {
  readonly v: typeof MULTIPLAYER_PROTOCOL_VERSION;
  readonly iss: typeof MULTIPLAYER_TICKET_ISSUER;
  readonly aud: typeof MULTIPLAYER_TICKET_AUDIENCE;
  /** Single-use UUID v4 consumed atomically on room join. */
  readonly jti: string;
  /** Stable public pseudonymous player ID (`mvz:u...` or dev guest `mvz:...`). */
  readonly sub: string;
  /** Server-only account subject (`google:uuid`) used strictly for Sentinel ban/floor eviction matching. */
  readonly uid: string | null;
  /** Sanitized player display name (`<= 39` chars). */
  readonly name: string;
  readonly roomKind: MultiplayerRoomKind;
  /** World zone identifier (`merced-manor-exterior`) when `roomKind === 'world_zone'`. */
  readonly zoneId?: string;
  /** Scoped venue, installation, and dual-artifact pins when `roomKind === 'creator_match'`. */
  readonly venueId?: string;
  readonly installationId?: string;
  readonly pluginId?: string;
  readonly version?: string;
  readonly profile?: CreatorMultiplayerProfileId;
  readonly rulesSha256?: string;
  readonly matchKey?: string;
  /** Monotonic authority epoch for clean handoff/rollback fencing. */
  readonly authorityEpoch: number;
  readonly iat: number;
  readonly exp: number;
}

export interface InternalEvictRequest {
  readonly accountId?: string;
  readonly playerId?: string;
  readonly venueId?: string | null;
  readonly reason: 'banned' | 'removed' | 'session_revoked';
  readonly issuedAt: number;
}

export interface InternalQuarantinePluginRequest {
  readonly pluginId: string;
  readonly version?: string | null;
  readonly reason: string;
  readonly issuedAt: number;
}

/* -------------------------------------------------------------------------- */
/*  World Zone Movement Input Contract (`WorldZoneRoom`)                      */
/* -------------------------------------------------------------------------- */

export interface WorldMovementInput {
  readonly seq: number;
  /** Strafe axis in `[-1, 1]`. */
  readonly moveX: number;
  /** Forward axis in `[-1, 1]`. */
  readonly moveZ: number;
  /** World yaw in radians (`0 = +Z`, `+yaw` rotates toward `+X`), normalized to `[-PI, PI]`. */
  readonly yaw: number;
  /** Bit 0: sprint, Bit 1: jump. */
  readonly buttons: number;
  readonly clientTimeMs: number;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateWorldMovementInput(raw: unknown): ValidationResult<WorldMovementInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'invalid_input_object' };
  }
  const rec = raw as Record<string, unknown>;
  const seq = rec.seq;
  const moveX = rec.moveX;
  const moveZ = rec.moveZ;
  const yaw = rec.yaw;
  const buttons = rec.buttons ?? 0;
  const clientTimeMs = rec.clientTimeMs ?? 0;

  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1 || seq > 0x7fffffff) {
    return { ok: false, error: 'invalid_seq' };
  }
  if (typeof moveX !== 'number' || !Number.isFinite(moveX) || Math.abs(moveX) > 1.0001) {
    return { ok: false, error: 'invalid_move_x' };
  }
  if (typeof moveZ !== 'number' || !Number.isFinite(moveZ) || Math.abs(moveZ) > 1.0001) {
    return { ok: false, error: 'invalid_move_z' };
  }
  if (typeof yaw !== 'number' || !Number.isFinite(yaw) || Math.abs(yaw) > Math.PI * 4) {
    return { ok: false, error: 'invalid_yaw' };
  }
  if (typeof buttons !== 'number' || !Number.isSafeInteger(buttons) || buttons < 0 || buttons > 0xff) {
    return { ok: false, error: 'invalid_buttons' };
  }
  if (typeof clientTimeMs !== 'number' || !Number.isFinite(clientTimeMs) || clientTimeMs < 0) {
    return { ok: false, error: 'invalid_client_time' };
  }

  let normalizedYaw = yaw % (Math.PI * 2);
  if (normalizedYaw > Math.PI) normalizedYaw -= Math.PI * 2;
  if (normalizedYaw < -Math.PI) normalizedYaw += Math.PI * 2;

  const mag = Math.hypot(moveX, moveZ);
  const clampedX = mag > 1 ? moveX / mag : Math.max(-1, Math.min(1, moveX));
  const clampedZ = mag > 1 ? moveZ / mag : Math.max(-1, Math.min(1, moveZ));

  return {
    ok: true,
    value: {
      seq,
      moveX: clampedX,
      moveZ: clampedZ,
      yaw: normalizedYaw,
      buttons,
      clientTimeMs,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*  Creator Deterministic Rules SDK Contract (`rules.bundle.mjs`)             */
/* -------------------------------------------------------------------------- */

export interface CreatorFairRng {
  /** Unbiased unsigned 32-bit integer derived from the room's `MVZ-PFG-v1` HMAC-SHA256 stream. */
  nextUint32(): number;
  /** Unbiased integer in `[0, maxExclusive)` using 32-bit rejection sampling (`MVZ-PFG-v1` §2.4). */
  nextInt(maxExclusive: number): number;
  /** Float in `[0, 1)` with 32-bit precision. */
  nextFloat01(): number;
  /** Pure Fisher-Yates shuffle returning a new array without mutating `items`. */
  shuffle<T>(items: readonly T[]): T[];
}

export interface CreatorRulesPlayer {
  readonly playerId: string;
  readonly displayName: string;
  readonly seatIndex: number;
}

export interface CreatorRulesContext {
  readonly roomId: string;
  readonly pluginId: string;
  readonly version: string;
  readonly tick: number;
  readonly elapsedMs: number;
  readonly players: readonly CreatorRulesPlayer[];
  readonly rng: CreatorFairRng;
}

export interface CreatorMultiplayerRules<TState = unknown, TIntent = unknown, TPlayerView = TState> {
  readonly schemaVersion: 1;
  readonly profile: CreatorMultiplayerProfileId;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly tickHz?: number;
  readonly turnTimeoutMs?: number;
  initRoom(ctx: CreatorRulesContext): TState;
  onPlayerJoin(state: TState, player: CreatorRulesPlayer, ctx: CreatorRulesContext): TState;
  onPlayerLeave(state: TState, playerId: string, ctx: CreatorRulesContext): TState;
  onPlayerIntent(state: TState, playerId: string, intent: TIntent, ctx: CreatorRulesContext): TState;
  onTick?(state: TState, dtMs: number, ctx: CreatorRulesContext): TState;
  projectForViewer?(state: TState, viewerPlayerId: string | null): TPlayerView;
}

export function defineMultiplayerRules<TState, TIntent, TPlayerView = TState>(
  spec: CreatorMultiplayerRules<TState, TIntent, TPlayerView>
): CreatorMultiplayerRules<TState, TIntent, TPlayerView> {
  return spec;
}

/* -------------------------------------------------------------------------- */
/*  Host <-> Opaque Creator Iframe `postMessage` Protocol (`MP_*`)            */
/* -------------------------------------------------------------------------- */

export interface MultiplayerPeerSummary {
  readonly playerId: string;
  readonly displayName: string;
  readonly seatIndex: number;
  readonly connected: boolean;
}

export interface MultiplayerFairnessReveal {
  readonly serverSeedHex: string;
  readonly serverSeedCommitmentHex: string;
  readonly clientSeedTranscript: string;
  readonly totalDraws: number;
}

export type PluginToHostMultiplayerMessage =
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId?: string;
      readonly type: 'MP_JOIN_MATCH';
      readonly matchKey?: string;
      readonly clientSeed?: string;
    }
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId?: string;
      readonly type: 'MP_SEND_INTENT';
      readonly seq: number;
      readonly intent: unknown;
    }
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId?: string;
      readonly type: 'MP_LEAVE_MATCH';
    };

export type HostToPluginMultiplayerMessage<TPlayerView = unknown> =
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId: string;
      readonly type: 'MP_ROOM_JOINED';
      readonly roomId: string;
      readonly selfPlayerId: string;
      readonly seatIndex: number;
      readonly profile: CreatorMultiplayerProfileId;
      readonly revision: number;
      readonly peers: readonly MultiplayerPeerSummary[];
      readonly fairnessCommitmentHex: string;
      readonly view: TPlayerView;
    }
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId: string;
      readonly type: 'MP_VIEW_PATCH';
      readonly revision: number;
      readonly ackSeq: number;
      readonly tick: number;
      readonly view: TPlayerView;
    }
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId: string;
      readonly type: 'MP_PEER_UPDATE';
      readonly revision: number;
      readonly peers: readonly MultiplayerPeerSummary[];
    }
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId: string;
      readonly type: 'MP_INTENT_REJECTED';
      readonly seq: number;
      readonly reason: string;
    }
  | {
      readonly _multyverz: true;
      readonly pluginId: string;
      readonly viewId: string;
      readonly type: 'MP_ROOM_CLOSED';
      readonly reason: string;
      readonly fairnessReveal?: MultiplayerFairnessReveal | null;
    };

/* -------------------------------------------------------------------------- */
/*  Hostile-Payload Validator for Creator Intents                             */
/* -------------------------------------------------------------------------- */

function inspectIntentNode(node: unknown, depth: number): string | null {
  if (depth > CREATOR_MP_LIMITS.maxIntentDepth) return 'intent_depth_exceeded';
  if (node === null || typeof node === 'boolean') return null;
  if (typeof node === 'number') {
    return Number.isFinite(node) ? null : 'non_finite_number';
  }
  if (typeof node === 'string') {
    if (node.length === 0 || node.length > CREATOR_MP_LIMITS.maxIntentTokenLength) {
      return 'invalid_string_length';
    }
    return SAFE_INTENT_TOKEN_RE.test(node) ? null : 'freeform_chat_string_forbidden';
  }
  if (Array.isArray(node)) {
    if (node.length > CREATOR_MP_LIMITS.maxIntentArrayLength) return 'intent_array_too_large';
    for (let i = 0; i < node.length; i += 1) {
      const err = inspectIntentNode(node[i], depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (typeof node === 'object') {
    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) return 'non_plain_object';
    const keys = Object.keys(node as Record<string, unknown>);
    if (keys.length > CREATOR_MP_LIMITS.maxIntentObjectKeys) return 'intent_too_many_keys';
    for (const key of keys) {
      if (FORBIDDEN_OBJECT_KEYS.has(key) || !SAFE_INTENT_TOKEN_RE.test(key)) {
        return 'forbidden_object_key';
      }
      const err = inspectIntentNode((node as Record<string, unknown>)[key], depth + 1);
      if (err) return err;
    }
    return null;
  }
  return 'unsupported_intent_type';
}

export function validateCreatorIntentPayload(intent: unknown): ValidationResult<unknown> {
  if (intent === null || typeof intent !== 'object' || Array.isArray(intent)) {
    return { ok: false, error: 'intent_must_be_object' };
  }
  const structuralError = inspectIntentNode(intent, 0);
  if (structuralError) {
    return { ok: false, error: structuralError };
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(intent);
  } catch {
    return { ok: false, error: 'intent_unserializable' };
  }
  const byteLength = new TextEncoder().encode(encoded).byteLength;
  if (byteLength > CREATOR_MP_LIMITS.maxIntentJsonBytes) {
    return { ok: false, error: 'intent_bytes_exceeded' };
  }
  return { ok: true, value: JSON.parse(encoded) as unknown };
}
