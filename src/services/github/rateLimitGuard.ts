// src/services/github/rateLimitGuard.ts
// All network quota / cooldown / persistence logic lives here (service layer).

import { parseManifest, type GalleryManifest } from '../../contracts/manifest.ts';

export const MIN_COOLDOWN_MS = 300_000; // 5 minutes
export const FALLBACK_COOLDOWN_MS = 900_000; // 15 minutes
export const LOW_QUOTA_THRESHOLD = 5;

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/**
 * Why the current cooldown was armed. `lockout` means the API refused us
 * (403/429) or the quota is nearly exhausted; `minimum` is the healthy
 * throttling window after a good response. The client needs this to tell a
 * real rate-limit block apart from an ordinary minimum cooldown.
 */
export type CooldownKind = 'lockout' | 'minimum';

export interface RateLimitState {
  cooldownUntil: number;
  lastLiveFetchAt: number;
  remaining: number | null;
  resetAt: number | null;
  etag: string | null;
  lastStatus: string | null;
  cooldownKind: CooldownKind | null;
}

export interface RateLimitGuard {
  getState(): RateLimitState;
  canFetchLive(now?: number, force?: boolean): {
    allowed: boolean;
    reason?: 'cooldown' | 'low-quota';
    until?: number;
  };
  readHeaders(headers: { get(n: string): string | null }): {
    remaining: number | null;
    resetAt: number | null;
  };
  noteResponse(input: {
    status: number;
    etag?: string | null;
    remaining: number | null;
    resetAt: number | null;
    now?: number;
  }): void;
  saveManifest(m: GalleryManifest, etag?: string | null, now?: number): void;
  getCachedManifest(): GalleryManifest | null;
  getEtag(): string | null;
}

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(k) {
      return map.has(k) ? (map.get(k) as string) : null;
    },
    setItem(k, v) {
      map.set(k, v);
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

/**
 * Wrap a storage implementation. Falls back to an in-memory Map when
 * `localStorage` is unavailable (e.g. Node, private mode) or when the
 * implementation throws on access.
 */
export function createSafeStorage(impl?: StorageLike | null): StorageLike {
  let candidate: StorageLike | null = impl ?? null;
  if (!candidate) {
    // `typeof localStorage` is safe even when the identifier is undeclared.
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.getItem('__probe__');
        candidate = localStorage;
      } catch {
        candidate = null;
      }
    }
  }
  if (!candidate) return memoryStorage();

  const target = candidate;
  return {
    getItem(k) {
      try {
        return target.getItem(k);
      } catch {
        return null;
      }
    },
    setItem(k, v) {
      try {
        target.setItem(k, v);
      } catch {
        /* quota exceeded / disabled storage: ignore */
      }
    },
    removeItem(k) {
      try {
        target.removeItem(k);
      } catch {
        /* ignore */
      }
    },
  };
}

const DEFAULT_NAMESPACE = 'gab-photobooth:rate-limit';

interface PersistedShape {
  cooldownUntil?: unknown;
  lastLiveFetchAt?: unknown;
  remaining?: unknown;
  resetAt?: unknown;
  etag?: unknown;
  lastStatus?: unknown;
  cooldownKind?: unknown;
  manifest?: unknown;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Only the exact literals survive a round-trip; anything else is `null`. */
function toCooldownKind(value: unknown): CooldownKind | null {
  return value === 'lockout' || value === 'minimum' ? value : null;
}

/**
 * True when the guard is in a real rate-limit lockout (as opposed to the
 * healthy minimum cooldown). States persisted before `cooldownKind` existed
 * have it `null`, so they fall back to the low-quota heuristic.
 */
export function isLockoutState(state: RateLimitState): boolean {
  if (state.cooldownKind === 'lockout') return true;
  if (state.cooldownKind === 'minimum') return false;
  return state.remaining !== null && state.remaining <= LOW_QUOTA_THRESHOLD;
}

export function createRateLimitGuard(o?: {
  storage?: StorageLike;
  now?: () => number;
  namespace?: string;
}): RateLimitGuard {
  const storage = createSafeStorage(o?.storage ?? null);
  const now = o?.now ?? (() => Date.now());
  const namespace = o?.namespace ?? DEFAULT_NAMESPACE;
  const key = `${namespace}:state`;
  const manifestKey = `${namespace}:manifest`;

  function readPersisted(): PersistedShape {
    const raw = storage.getItem(key);
    if (!raw) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as PersistedShape;
      }
    } catch {
      /* corrupt storage: fall back to defaults */
    }
    return {};
  }

  function readState(): RateLimitState {
    const persisted = readPersisted();
    return {
      cooldownUntil: toFiniteNumber(persisted.cooldownUntil, 0),
      lastLiveFetchAt: toFiniteNumber(persisted.lastLiveFetchAt, 0),
      remaining: toNullableNumber(persisted.remaining),
      resetAt: toNullableNumber(persisted.resetAt),
      etag: toNullableString(persisted.etag),
      lastStatus: toNullableString(persisted.lastStatus),
      cooldownKind: toCooldownKind(persisted.cooldownKind),
    };
  }

  function writeState(state: RateLimitState): void {
    storage.setItem(key, JSON.stringify(state));
  }

  return {
    getState(): RateLimitState {
      return readState();
    },

    canFetchLive(nowMs?: number, force?: boolean): {
      allowed: boolean;
      reason?: 'cooldown' | 'low-quota';
      until?: number;
    } {
      const at = nowMs ?? now();
      const state = readState();
      if (force) return { allowed: true };
      if (state.cooldownUntil > at) {
        return { allowed: false, reason: 'cooldown', until: state.cooldownUntil };
      }
      if (state.remaining !== null && state.remaining <= LOW_QUOTA_THRESHOLD) {
        return {
          allowed: false,
          reason: 'low-quota',
          until: state.resetAt ?? state.cooldownUntil ?? at + FALLBACK_COOLDOWN_MS,
        };
      }
      return { allowed: true };
    },

    readHeaders(headers: { get(n: string): string | null }): {
      remaining: number | null;
      resetAt: number | null;
    } {
      const remainingRaw = headers.get('X-RateLimit-Remaining');
      const resetRaw = headers.get('X-RateLimit-Reset');
      const remaining =
        remainingRaw !== null && remainingRaw !== undefined && /^\d+$/.test(remainingRaw.trim())
          ? Number(remainingRaw.trim())
          : null;
      // Reset is epoch seconds; state stores milliseconds.
      const resetSeconds =
        resetRaw !== null && resetRaw !== undefined && /^\d+$/.test(resetRaw.trim())
          ? Number(resetRaw.trim())
          : null;
      return { remaining, resetAt: resetSeconds === null ? null : resetSeconds * 1000 };
    },

    noteResponse(input: {
      status: number;
      etag?: string | null;
      remaining: number | null;
      resetAt: number | null;
      now?: number;
    }): void {
      const at = input.now ?? now();
      const state = readState();
      const limited = input.status === 403 || input.status === 429;

      state.lastLiveFetchAt = at;
      state.lastStatus = String(input.status);
      state.remaining = input.remaining;
      state.resetAt = input.resetAt;
      if (input.etag) state.etag = input.etag;

      if (limited) {
        state.cooldownUntil = input.resetAt ?? at + FALLBACK_COOLDOWN_MS;
        state.cooldownKind = 'lockout';
      } else if (input.remaining !== null && input.remaining <= LOW_QUOTA_THRESHOLD) {
        state.cooldownUntil = input.resetAt ?? at + FALLBACK_COOLDOWN_MS;
        state.cooldownKind = 'lockout';
      } else if (input.status >= 200 && input.status < 400) {
        // Healthy response: start the minimum cooldown window.
        state.cooldownUntil = at + MIN_COOLDOWN_MS;
        state.cooldownKind = 'minimum';
      }
      // Any other status (e.g. 500) arms no cooldown: leave `cooldownKind` as-is.

      writeState(state);
    },

    saveManifest(m: GalleryManifest, etag?: string | null, nowMs?: number): void {
      const at = nowMs ?? now();
      const state = readState();
      if (etag) state.etag = etag;
      state.lastLiveFetchAt = at;
      writeState(state);
      try {
        storage.setItem(manifestKey, JSON.stringify(m));
      } catch {
        /* ignore */
      }
    },

    getCachedManifest(): GalleryManifest | null {
      const raw = storage.getItem(manifestKey);
      if (!raw) return null;
      try {
        const parsed: unknown = JSON.parse(raw);
        const result = parseManifest(parsed);
        return result;
      } catch {
        return null;
      }
    },

    getEtag(): string | null {
      return readState().etag;
    },
  };
}
