// tests/rateLimitGuard.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { GalleryManifest } from '../src/contracts/manifest.ts';
import {
  createRateLimitGuard,
  createSafeStorage,
  FALLBACK_COOLDOWN_MS,
  isLockoutState,
  LOW_QUOTA_THRESHOLD,
  MIN_COOLDOWN_MS,
  type StorageLike,
} from '../src/services/github/rateLimitGuard.ts';
import { createTreesClient } from '../src/services/github/treesClient.ts';

const T0 = 1_800_000_000_000; // fixed epoch-ms clock

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function headers(init: Record<string, string>): { get(n: string): string | null } {
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(init)) lower[k.toLowerCase()] = v;
  return {
    get(n: string) {
      return Object.prototype.hasOwnProperty.call(lower, n.toLowerCase())
        ? lower[n.toLowerCase()]
        : null;
    },
  };
}

function sampleManifest(): GalleryManifest {
  return {
    version: 1,
    source: {
      mode: 'github-api',
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'main',
      allowedFolders: ['Frame'],
      generatedAt: '2026-12-20T00:00:00.000Z',
    },
    items: [],
  };
}

describe('createSafeStorage', () => {
  it('falls back to an in-memory store when no impl is given', () => {
    const s = createSafeStorage(null);
    assert.equal(s.getItem('missing'), null);
    s.setItem('k', 'v');
    assert.equal(s.getItem('k'), 'v');
    s.removeItem('k');
    assert.equal(s.getItem('k'), null);
  });

  it('never throws when the underlying impl throws', () => {
    const hostile: StorageLike = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
    };
    const s = createSafeStorage(hostile);
    assert.equal(s.getItem('k'), null);
    assert.doesNotThrow(() => s.setItem('k', 'v'));
    assert.doesNotThrow(() => s.removeItem('k'));
  });

  it('uses the impl when it works', () => {
    const backing = memoryStorage();
    const s = createSafeStorage(backing);
    s.setItem('a', 'b');
    assert.equal(backing.getItem('a'), 'b');
  });
});

describe('rate limit guard', () => {
  it('enforces the minimum cooldown between live fetches', () => {
    let clock = T0;
    const storage = memoryStorage();
    const guard = createRateLimitGuard({ storage, now: () => clock });

    assert.deepEqual(guard.canFetchLive(clock), { allowed: true });

    guard.noteResponse({
      status: 200,
      etag: '"e1"',
      remaining: 4000,
      resetAt: T0 + 3_600_000,
      now: clock,
    });

    const blocked = guard.canFetchLive(clock + 1000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'cooldown');
    assert.equal(blocked.until, T0 + MIN_COOLDOWN_MS);

    clock = T0 + MIN_COOLDOWN_MS;
    assert.equal(guard.canFetchLive(clock).allowed, true);

    // force bypasses the cooldown entirely
    assert.equal(guard.canFetchLive(T0 + 1, true).allowed, true);
  });

  it('blocks on low quota even after the cooldown expires', () => {
    let clock = T0;
    const guard = createRateLimitGuard({ storage: memoryStorage(), now: () => clock });
    const resetAt = T0 + 60_000;

    guard.noteResponse({ status: 200, remaining: LOW_QUOTA_THRESHOLD, resetAt, now: clock });
    clock = T0 + MIN_COOLDOWN_MS + 1;

    const blocked = guard.canFetchLive(clock);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'low-quota');
    assert.equal(blocked.until, resetAt);

    // forced fetch still works and refreshes state
    assert.equal(guard.canFetchLive(clock, true).allowed, true);
  });

  it('persists state and etag across instances sharing a storage', () => {
    const storage = memoryStorage();
    const a = createRateLimitGuard({ storage, now: () => T0 });
    a.noteResponse({
      status: 200,
      etag: '"abc"',
      remaining: 100,
      resetAt: T0 + 1000,
      now: T0,
    });
    a.saveManifest(sampleManifest(), '"abc"', T0);

    const b = createRateLimitGuard({ storage, now: () => T0 + 5 });
    const state = b.getState();
    assert.equal(state.etag, '"abc"');
    assert.equal(state.remaining, 100);
    assert.equal(state.resetAt, T0 + 1000);
    assert.equal(state.cooldownUntil, T0 + MIN_COOLDOWN_MS);
    assert.equal(state.lastStatus, '200');
    assert.equal(b.getEtag(), '"abc"');
    assert.equal(b.canFetchLive(T0 + 5).allowed, false);
    assert.equal(b.getCachedManifest()?.version, 1);
  });

  it('parses rate-limit headers, converting reset seconds to ms', () => {
    const guard = createRateLimitGuard({ storage: memoryStorage(), now: () => T0 });
    const read = guard.readHeaders(
      headers({ 'X-RateLimit-Remaining': '42', 'X-RateLimit-Reset': '1700000000' }),
    );
    assert.equal(read.remaining, 42);
    assert.equal(read.resetAt, 1_700_000_000_000);

    const empty = guard.readHeaders(headers({}));
    assert.equal(empty.remaining, null);
    assert.equal(empty.resetAt, null);

    const junk = guard.readHeaders(headers({ 'X-RateLimit-Remaining': 'abc' }));
    assert.equal(junk.remaining, null);
  });

  it('sets a cooldown on 403/429 using resetAt, else the fallback window', () => {
    const storage = memoryStorage();
    const g1 = createRateLimitGuard({ storage, now: () => T0 });
    g1.noteResponse({ status: 403, remaining: 0, resetAt: T0 + 12345, now: T0 });
    assert.equal(g1.getState().cooldownUntil, T0 + 12345);
    assert.equal(g1.canFetchLive(T0 + 100).reason, 'cooldown');

    const g2 = createRateLimitGuard({ storage, now: () => T0 });
    g2.noteResponse({ status: 429, remaining: 0, resetAt: null, now: T0 });
    assert.equal(g2.getState().cooldownUntil, T0 + FALLBACK_COOLDOWN_MS);
  });

  it('does not throw on corrupt storage contents', () => {
    const storage = memoryStorage();
    storage.setItem('gab-photobooth:rate-limit:state', '{not json');
    storage.setItem('gab-photobooth:rate-limit:manifest', '"just a string"');
    const guard = createRateLimitGuard({ storage, now: () => T0 });
    assert.doesNotThrow(() => guard.getState());
    assert.equal(guard.getState().cooldownUntil, 0);
    assert.equal(guard.getCachedManifest(), null);
    assert.equal(guard.canFetchLive(T0).allowed, true);
  });

  it('round-trips a cached manifest and drops it when it is invalid', () => {
    const storage = memoryStorage();
    const guard = createRateLimitGuard({ storage, now: () => T0 });
    assert.equal(guard.getCachedManifest(), null);
    guard.saveManifest(sampleManifest(), null, T0);
    assert.deepEqual(guard.getCachedManifest(), sampleManifest());

    // Corrupt the cached manifest: getCachedManifest must return null, not throw.
    storage.setItem('gab-photobooth:rate-limit:manifest', '{"version":1,"items":"nope"}');
    assert.equal(guard.getCachedManifest(), null);
  });

  it('marks cooldownKind lockout vs minimum and classifies it via isLockoutState', () => {
    const guard = createRateLimitGuard({ storage: memoryStorage(), now: () => T0 });

    guard.noteResponse({ status: 403, remaining: 0, resetAt: null, now: T0 });
    assert.equal(guard.getState().cooldownKind, 'lockout');
    assert.equal(isLockoutState(guard.getState()), true);

    guard.noteResponse({ status: 200, remaining: 4000, resetAt: null, now: T0 + 10 });
    assert.equal(guard.getState().cooldownKind, 'minimum');
    assert.equal(isLockoutState(guard.getState()), false);

    // Back-compat: states persisted before `cooldownKind` existed (null) fall
    // back to the low-quota heuristic.
    const base = guard.getState();
    assert.equal(isLockoutState({ ...base, cooldownKind: null, remaining: 0 }), true);
    assert.equal(isLockoutState({ ...base, cooldownKind: null, remaining: 100 }), false);
  });
});

// ---------------------------------------------------------------------------
// treesClient (injected mock fetch)
// ---------------------------------------------------------------------------

const TREE_PAYLOAD = {
  sha: 'roottree',
  tree: [
    { path: 'Frame', type: 'tree', sha: 't1' },
    { path: 'Frame/a.png', type: 'blob', sha: 'aaaaaaa111', size: 4_000_000 },
    { path: 'Frame/tiny.png', type: 'blob', sha: 'bbbbbbb222', size: 100 },
    { path: 'Frame/notes.txt', type: 'blob', sha: 'ccccccc333', size: 20 },
    { path: 'Frame/nested/b.png', type: 'blob', sha: 'ddddddd444', size: 900 },
    { path: 'Raw/DSCF1.JPG', type: 'blob', sha: 'eeeeeee555', size: 12_000_000 },
    { path: 'Raw/DSCF2.JPG', type: 'blob', sha: 'fffffff666', size: 11_000_000 },
  ],
};

function jsonResponse(payload: unknown, init?: ResponseInit & { etag?: string }): Response {
  const h = new Headers(init?.headers);
  if (init?.etag) h.set('ETag', init.etag);
  return new Response(JSON.stringify(payload), { ...init, headers: h });
}

function makeClient(o: {
  respond: (url: string, init?: RequestInit) => Promise<Response>;
  now: () => number;
  storage?: StorageLike;
}) {
  const guard = createRateLimitGuard({ storage: o.storage ?? memoryStorage(), now: o.now });
  const client = createTreesClient({
    owner: 'darrstv',
    repo: 'GAB-Photobooth-Youth',
    branch: 'main',
    allowedFolders: ['Frame'],
    guard,
    now: o.now,
    fetchImpl: ((url: string, init?: RequestInit) =>
      o.respond(String(url), init)) as unknown as typeof fetch,
  });
  return { client, guard };
}

describe('treesClient', () => {
  it('maps a 200 tree, filtering out Raw/ and non-images', async () => {
    let clock = T0;
    const seen: Array<{ url: string; ifNoneMatch: string | null }> = [];
    const { client, guard } = makeClient({
      now: () => clock,
      respond: async (url, init) => {
        seen.push({
          url,
          ifNoneMatch: new Headers(init?.headers).get('If-None-Match'),
        });
        return jsonResponse(TREE_PAYLOAD, {
          status: 200,
          etag: '"tree-etag-1"',
          headers: {
            'X-RateLimit-Remaining': '4999',
            'X-RateLimit-Reset': '1800003600',
          },
        });
      },
    });

    const result = await client.fetchTree();
    assert.equal(result.kind, 'ok');
    if (result.kind !== 'ok') return;

    assert.equal(seen[0].url, 'https://api.github.com/repos/darrstv/GAB-Photobooth-Youth/git/trees/main?recursive=1');
    assert.equal(seen[0].ifNoneMatch, null); // no etag yet

    assert.equal(result.remaining, 4999);
    assert.equal(result.resetAt, 1_800_003_600_000);
    assert.equal(result.etag, '"tree-etag-1"');

    const paths = result.manifest.items.map((i) => i.path).sort();
    // Only direct children of an allowed folder qualify: `Frame/nested/b.png` has
    // folder "nested" and is rejected, exactly like `Raw/` is rejected.
    assert.deepEqual(paths, ['Frame/a.png', 'Frame/tiny.png']);
    assert.equal(
      result.manifest.items.some((i) => i.path.startsWith('Raw/')),
      false,
    );
    assert.equal(result.manifest.source.mode, 'github-api');
    assert.equal(result.manifest.source.allowedFolders[0], 'Frame');

    // Suspect-LFS detection by size, and raw URLs are canonical (no cache buster).
    const tiny = result.manifest.items.find((i) => i.path === 'Frame/tiny.png');
    assert.equal(tiny?.isSuspectLfs, true);
    const big = result.manifest.items.find((i) => i.path === 'Frame/a.png');
    assert.equal(big?.isSuspectLfs, false);
    assert.equal(
      big?.rawUrl,
      'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Frame/a.png',
    );

    // Guard state was persisted.
    assert.equal(guard.getEtag(), '"tree-etag-1"');
    assert.equal(guard.getCachedManifest()?.items.length, 2);
  });

  it('sends If-None-Match and reports 304 without consuming quota', async () => {
    let clock = T0;
    let calls = 0;
    const { client, guard } = makeClient({
      now: () => clock,
      respond: async (_url, init) => {
        calls += 1;
        const ifNoneMatch = new Headers(init?.headers).get('If-None-Match');
        if (calls === 1) {
          return jsonResponse(TREE_PAYLOAD, {
            status: 200,
            etag: '"etag-2"',
            headers: { 'X-RateLimit-Remaining': '3000' },
          });
        }
        assert.equal(ifNoneMatch, '"etag-2"');
        return new Response(null, {
          status: 304,
          headers: { 'X-RateLimit-Remaining': '2999' },
        });
      },
    });

    const first = await client.fetchTree();
    assert.equal(first.kind, 'ok');

    clock += MIN_COOLDOWN_MS; // leave the cooldown window
    const cooldownBefore = guard.getState().cooldownUntil;
    const second = await client.fetchTree();
    assert.equal(second.kind, 'not-modified');
    if (second.kind !== 'not-modified') return;
    assert.equal(second.etag, '"etag-2"');
    assert.equal(second.remaining, 2999);
    // The previous cooldown had expired; a 304 (a healthy 3xx) re-arms the
    // minimum cooldown so the next non-forced call does not hit the network.
    assert.ok(cooldownBefore <= clock);
    assert.equal(guard.getState().cooldownUntil, clock + MIN_COOLDOWN_MS);
  });

  it('after a 304, a non-forced fetchTree short-circuits without another fetch', async () => {
    // Guard state left behind by an earlier session: an etag + a cached snapshot,
    // with the cooldown from that fetch already expired.
    let clock = T0 + MIN_COOLDOWN_MS + 1;
    let callCount = 0;
    const { client, guard } = makeClient({
      now: () => clock,
      respond: async () => {
        callCount += 1;
        return new Response(null, {
          status: 304,
          headers: {
            ETag: '"etag-304"',
            'X-RateLimit-Remaining': '2999',
            'X-RateLimit-Reset': '1800003600',
          },
        });
      },
    });

    guard.noteResponse({
      status: 200,
      etag: '"etag-304"',
      remaining: 3000,
      resetAt: T0 + 3_600_000,
      now: T0,
    });
    guard.saveManifest(sampleManifest(), '"etag-304"', T0);
    assert.equal(guard.canFetchLive(clock).allowed, true); // gate is open

    const first = await client.fetchTree();
    assert.equal(first.kind, 'not-modified'); // the single network call
    assert.equal(callCount, 1);

    // The 304 armed the cooldown: `cooldownUntil > now`.
    const nowAfter304 = clock;
    assert.ok(guard.getState().cooldownUntil > nowAfter304);
    assert.equal(guard.getState().cooldownUntil, clock + MIN_COOLDOWN_MS);

    // Second, non-forced call: gated, but we already hold a valid snapshot,
    // so it must answer "not-modified" WITHOUT calling fetch again.
    const second = await client.fetchTree();
    assert.equal(second.kind, 'not-modified');
    assert.equal(callCount, 1);
    if (second.kind === 'not-modified') {
      assert.equal(second.etag, '"etag-304"');
      assert.equal(second.remaining, 2999);
      assert.equal(second.resetAt, 1_800_003_600_000);
    }
  });

  it('reports rate-limited for 403 and then blocks subsequent calls', async () => {
    let clock = T0;
    let calls = 0;
    const { client } = makeClient({
      now: () => clock,
      respond: async () => {
        calls += 1;
        return new Response('{"message":"rate limited"}', {
          status: 403,
          headers: {
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Reset': '1800000123',
          },
        });
      },
    });

    const first = await client.fetchTree();
    assert.equal(first.kind, 'rate-limited');
    if (first.kind !== 'rate-limited') return;
    assert.equal(first.remaining, 0);
    assert.equal(first.resetAt, 1_800_000_123_000);

    clock += 1000;
    const second = await client.fetchTree();
    assert.equal(second.kind, 'rate-limited');
    if (second.kind === 'rate-limited') {
      assert.match(second.message, /cooldown|quota/i);
    }
    assert.equal(calls, 1); // the guard short-circuited the second call
  });

  it('maps 429 to rate-limited', async () => {
    const { client } = makeClient({
      now: () => T0,
      respond: async () =>
        new Response('slow down', {
          status: 429,
          headers: { 'X-RateLimit-Remaining': '0' },
        }),
    });
    const result = await client.fetchTree();
    assert.equal(result.kind, 'rate-limited');
    if (result.kind === 'rate-limited') {
      assert.match(result.message, /429/);
      assert.equal(result.remaining, 0);
    }
  });

  it('maps network failures to a non-throwing error result', async () => {
    const { client } = makeClient({
      now: () => T0,
      respond: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const result = await client.fetchTree();
    assert.equal(result.kind, 'error');
    if (result.kind === 'error') {
      assert.match(result.message, /fetch failed/);
      assert.equal(result.status, undefined);
    }
  });

  it('maps unexpected HTTP statuses to error with a status code', async () => {
    const { client } = makeClient({
      now: () => T0,
      respond: async () => new Response('boom', { status: 500 }),
    });
    const result = await client.fetchTree();
    assert.equal(result.kind, 'error');
    if (result.kind === 'error') assert.equal(result.status, 500);
  });

  it('force bypasses the cooldown and drops If-None-Match', async () => {
    let clock = T0;
    let ifNoneMatchSeen: string | null = 'unset';
    const { client } = makeClient({
      now: () => clock,
      respond: async (_url, init) => {
        ifNoneMatchSeen = new Headers(init?.headers).get('If-None-Match');
        return jsonResponse(TREE_PAYLOAD, { status: 200, etag: '"e9"' });
      },
    });

    await client.fetchTree();
    clock += 1000; // still inside the cooldown window
    const forced = await client.fetchTree({ force: true });
    assert.equal(forced.kind, 'ok');
    assert.equal(ifNoneMatchSeen, null); // force => no conditional request
  });

  it('returns rate-limited (with the cached snapshot) when a lockout is active', async () => {
    let clock = T0;
    let calls = 0;
    const storage = memoryStorage();
    const { client, guard } = makeClient({
      now: () => clock,
      storage,
      respond: async () => {
        calls += 1;
        if (calls === 1) {
          return jsonResponse(TREE_PAYLOAD, {
            status: 200,
            etag: '"lockout-etag"',
            headers: { 'X-RateLimit-Remaining': '4999', 'X-RateLimit-Reset': '1800003600' },
          });
        }
        return new Response('{"message":"rate limited"}', {
          status: 403,
          headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '1800000123' },
        });
      },
    });

    // 1) A healthy 200 caches the manifest + etag (minimum cooldown armed).
    const first = await client.fetchTree();
    assert.equal(first.kind, 'ok');
    assert.equal(calls, 1);
    const cachedCount = guard.getCachedManifest()?.items.length;
    assert.equal(cachedCount, 2);

    // 2) A forced 403 arms the lockout while the snapshot is still held.
    const forced = await client.fetchTree({ force: true });
    assert.equal(forced.kind, 'rate-limited');
    assert.equal(calls, 2);
    assert.equal(guard.getState().cooldownKind, 'lockout');

    // 3) The next non-forced call is gated: it must surface as rate-limited
    //    (not not-modified) while still carrying the cached snapshot, and it
    //    must NOT touch the network.
    const gated = await client.fetchTree();
    assert.equal(gated.kind, 'rate-limited');
    assert.equal(calls, 2);
    if (gated.kind !== 'rate-limited') return;
    assert.ok(guard.getCachedManifest() !== null);
    assert.equal(guard.getCachedManifest()?.items.length, cachedCount);
    assert.ok(gated.manifest != null);
    assert.equal(gated.manifest?.items.length, cachedCount);
  });

  it('reports not-modified (not rate-limited) for a gated call inside the minimum cooldown', async () => {
    let clock = T0;
    let calls = 0;
    const { client, guard } = makeClient({
      now: () => clock,
      respond: async () => {
        calls += 1;
        return jsonResponse(TREE_PAYLOAD, {
          status: 200,
          etag: '"min-etag"',
          headers: { 'X-RateLimit-Remaining': '4999' },
        });
      },
    });

    const first = await client.fetchTree();
    assert.equal(first.kind, 'ok');
    assert.equal(calls, 1);
    assert.equal(guard.getState().cooldownKind, 'minimum');

    // Still inside the minimum cooldown: a gated call with a snapshot answers
    // not-modified and never reaches the network.
    const gated = await client.fetchTree();
    assert.equal(gated.kind, 'not-modified');
    assert.equal(calls, 1);
  });
});
