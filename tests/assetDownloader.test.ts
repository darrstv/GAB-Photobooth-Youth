// tests/assetDownloader.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_BATCH_DELAY_MS,
  DEFAULT_REVOKE_DELAY_MS,
  MAX_BATCH_DOWNLOAD,
  downloadBatchAssets,
  downloadSingleAsset,
  isAllowedRawUrl,
  sanitizeFileName,
} from '../src/services/download/assetDownloader.ts';
import type {
  BatchProgress,
  DownloadableAsset,
  DownloadDeps,
} from '../src/services/download/assetDownloader.ts';

const VALID_URL = 'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Raw/x.jpg';

function makeAsset(index: number): DownloadableAsset {
  return {
    id: `id-${index}`,
    name: `photo ${index}.png`,
    rawUrl: `https://raw.githubusercontent.com/o/r/main/Raw/photo${index}.jpg`,
  };
}

function okResponse(): Response {
  return { ok: true, status: 200, blob: async () => new Blob(['bytes']) } as unknown as Response;
}

function statusResponse(status: number): Response {
  return { ok: false, status, blob: async () => new Blob(['']) } as unknown as Response;
}

function silentDeps(): Required<Pick<DownloadDeps, 'createObjectUrl' | 'triggerSave' | 'revokeObjectUrl'>> {
  return {
    createObjectUrl: () => 'blob:mock-object-url',
    triggerSave: () => {},
    revokeObjectUrl: () => {},
  };
}

describe('isAllowedRawUrl', () => {
  it('accepts the canonical raw.githubusercontent.com https URL', () => {
    assert.equal(isAllowedRawUrl(VALID_URL), true);
  });

  it('rejects http, other hosts, relative paths and garbage without throwing', () => {
    assert.equal(isAllowedRawUrl('http://raw.githubusercontent.com/o/r/main/Raw/x.jpg'), false);
    assert.equal(isAllowedRawUrl('https://evil.example.com/x.jpg'), false);
    assert.equal(isAllowedRawUrl('Raw/x.jpg'), false);
    assert.equal(isAllowedRawUrl('/Raw/x.jpg'), false);
    assert.equal(isAllowedRawUrl('not a url at all'), false);
    assert.equal(isAllowedRawUrl(''), false);
    assert.equal(isAllowedRawUrl('ftp://raw.githubusercontent.com/x'), false);
  });

  it('honors a custom allowedHosts list', () => {
    assert.equal(isAllowedRawUrl('https://example.com/a.jpg', ['example.com']), true);
    assert.equal(isAllowedRawUrl(VALID_URL, ['example.com']), false);
    assert.equal(isAllowedRawUrl('https://example.com/a.jpg'), false);
  });
});

describe('sanitizeFileName', () => {
  it('keeps only the basename for / and \\ separated paths', () => {
    assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeFileName('a\\b\\c.png'), 'c.png');
    assert.equal(sanitizeFileName('Raw/photo.jpg'), 'photo.jpg');
    assert.equal(sanitizeFileName('C:\\Users\\x\\frame.png'), 'frame.png');
  });

  it('strips control and Windows-forbidden characters and never leaves separators', () => {
    assert.equal(sanitizeFileName('a<b>c:d"e|f?g*h.png'), 'abcdefgh.png');
    assert.equal(sanitizeFileName('weird\x00name\x1f\x7f.txt'), 'weirdname.txt');
    const result = sanitizeFileName('dir/na\tme: <x>.png');
    assert.equal(/[/\\]/.test(result), false);
    assert.equal(/[<>:"|?*]/.test(result), false);
  });

  it('trims trailing dots/spaces and falls back to "download"', () => {
    assert.equal(sanitizeFileName('report.pdf... '), 'report.pdf');
    assert.equal(sanitizeFileName('name. '), 'name');
    assert.equal(sanitizeFileName(''), 'download');
    assert.equal(sanitizeFileName('...'), 'download');
    assert.equal(sanitizeFileName('///'), 'download');
    assert.equal(sanitizeFileName('   '), 'download');
  });
});

describe('downloadSingleAsset', () => {
  it('rejects an invalid URL as invalid-url without calling fetch', async () => {
    let fetchCalls = 0;
    const deps: DownloadDeps = {
      fetchImpl: async () => {
        fetchCalls += 1;
        return okResponse();
      },
      ...silentDeps(),
    };
    const result = await downloadSingleAsset(
      { id: 'a', name: 'x.png', rawUrl: 'http://raw.githubusercontent.com/o/r/x.jpg' },
      deps,
    );
    assert.deepEqual(result, {
      ok: false,
      reason: 'invalid-url',
      message: 'URL unduhan tidak valid atau host tidak diizinkan.',
    });
    assert.equal(fetchCalls, 0);
  });

  it('downloads a 200 response: creates object URL, triggers save with the safe name, revokes synchronously at revokeDelayMs 0', async () => {
    const seen: { blob?: Blob; url?: string; filename?: string; revoked?: string[] } = { revoked: [] };
    let fetchUrl: string | null = null;
    const deps: DownloadDeps = {
      ...silentDeps(),
      fetchImpl: async (input) => {
        fetchUrl = input;
        return okResponse();
      },
      createObjectUrl: (blob) => {
        seen.blob = blob;
        return 'blob:the-url';
      },
      triggerSave: (url, filename) => {
        seen.url = url;
        seen.filename = filename;
      },
      revokeObjectUrl: (url) => {
        (seen.revoked as string[]).push(url);
      },
      revokeDelayMs: 0,
    };
    const result = await downloadSingleAsset(
      { id: 'a', name: 'Raw/photo 1.png', rawUrl: VALID_URL },
      deps,
    );
    assert.equal(fetchUrl, VALID_URL);
    assert.deepEqual(result, { ok: true, filename: 'photo 1.png' });
    assert.ok(seen.blob instanceof Blob);
    assert.equal(seen.url, 'blob:the-url');
    assert.equal(seen.filename, 'photo 1.png');
    // revokeDelayMs: 0 => revoked before the promise resolved, synchronously
    assert.deepEqual(seen.revoked, ['blob:the-url']);
  });

  it('maps HTTP 404 to http-error with status 404 and never triggers a save', async () => {
    let saves = 0;
    const deps: DownloadDeps = {
      ...silentDeps(),
      triggerSave: () => {
        saves += 1;
      },
      fetchImpl: async () => statusResponse(404),
    };
    const result = await downloadSingleAsset({ id: 'a', name: 'x.png', rawUrl: VALID_URL }, deps);
    assert.deepEqual(result, {
      ok: false,
      reason: 'http-error',
      status: 404,
      message: 'Gagal mengunduh (HTTP 404).',
    });
    assert.equal(saves, 0);
  });

  it('maps a fetch rejection to network-error', async () => {
    const deps: DownloadDeps = {
      ...silentDeps(),
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    };
    const result = await downloadSingleAsset({ id: 'a', name: 'x.png', rawUrl: VALID_URL }, deps);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'network-error');
      assert.ok(result.message.length > 0);
    }
  });

  it('returns aborted without fetching when the signal is already aborted', async () => {
    let fetchCalls = 0;
    const controller = new AbortController();
    controller.abort();
    const deps: DownloadDeps & { signal?: AbortSignal } = {
      ...silentDeps(),
      fetchImpl: async () => {
        fetchCalls += 1;
        return okResponse();
      },
      signal: controller.signal,
    };
    const result = await downloadSingleAsset({ id: 'a', name: 'x.png', rawUrl: VALID_URL }, deps);
    assert.deepEqual(result, { ok: false, reason: 'aborted', message: 'Unduhan dibatalkan.' });
    assert.equal(fetchCalls, 0);
  });

  it('maps an AbortError-named fetch rejection to aborted', async () => {
    const deps: DownloadDeps = {
      ...silentDeps(),
      fetchImpl: async () => {
        const error = new Error('The operation was aborted.');
        error.name = 'AbortError';
        throw error;
      },
    };
    const result = await downloadSingleAsset({ id: 'a', name: 'x.png', rawUrl: VALID_URL }, deps);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'aborted');
    }
  });

  it('leaves no pending timers behind when revokeDelayMs is 0', async () => {
    const realSetTimeout = globalThis.setTimeout;
    let timerCalls = 0;
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      timerCalls += 1;
      return realSetTimeout(...args);
    }) as typeof setTimeout;
    try {
      const result = await downloadSingleAsset(
        { id: 'a', name: 'x.png', rawUrl: VALID_URL },
        { ...silentDeps(), fetchImpl: async () => okResponse(), revokeDelayMs: 0 },
      );
      assert.equal(result.ok, true);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }
    assert.equal(timerCalls, 0);
  });
});

describe('downloadBatchAssets', () => {
  it('returns an empty result for an empty array without fetching', async () => {
    let fetchCalls = 0;
    const result = await downloadBatchAssets([], {
      fetchImpl: async () => {
        fetchCalls += 1;
        return okResponse();
      },
      delayMs: 0,
    });
    assert.deepEqual(result, {
      succeededIds: [],
      failedAssets: [],
      aborted: false,
      abortedAssetId: null,
    });
    assert.equal(fetchCalls, 0);
  });

  it(`rejects more than ${MAX_BATCH_DOWNLOAD} assets with the exact message and never fetches`, async () => {
    let fetchCalls = 0;
    const assets = Array.from({ length: MAX_BATCH_DOWNLOAD + 1 }, (_, i) => makeAsset(i));
    await assert.rejects(
      downloadBatchAssets(assets, {
        ...silentDeps(),
        fetchImpl: async () => {
          fetchCalls += 1;
          return okResponse();
        },
        delayMs: 0,
      }),
      { message: 'Maksimal 20 foto per sekali unduh' },
    );
    assert.equal(fetchCalls, 0);
  });

  it('downloads strictly sequentially with ordered ids and 1-based progress', async () => {
    const assets = [makeAsset(1), makeAsset(2), makeAsset(3)];
    const fetchOrder: string[] = [];
    const progress: BatchProgress[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const result = await downloadBatchAssets(assets, {
      ...silentDeps(),
      delayMs: 0,
      fetchImpl: async (input) => {
        fetchOrder.push(input);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return okResponse();
      },
      onProgress: (p) => progress.push(p),
    });
    assert.equal(maxInFlight, 1, 'downloads must never overlap');
    assert.deepEqual(
      fetchOrder,
      assets.map((a) => a.rawUrl),
    );
    assert.deepEqual(result, {
      succeededIds: ['id-1', 'id-2', 'id-3'],
      failedAssets: [],
      aborted: false,
      abortedAssetId: null,
    });
    assert.deepEqual(
      progress.map((p) => p.currentIndex),
      [1, 2, 3],
    );
    assert.deepEqual(
      progress.map((p) => p.total),
      [3, 3, 3],
    );
    assert.deepEqual(
      progress.map((p) => p.currentAsset.id),
      ['id-1', 'id-2', 'id-3'],
    );
    assert.deepEqual(
      progress.map((p) => [p.completedCount, p.failedCount]),
      [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
    );
  });

  it('stops the queue when the signal aborts mid-run and keeps earlier successes', async () => {
    const assets = [makeAsset(1), makeAsset(2), makeAsset(3)];
    const controller = new AbortController();
    const fetched: string[] = [];
    const result = await downloadBatchAssets(assets, {
      ...silentDeps(),
      delayMs: 0,
      signal: controller.signal,
      fetchImpl: async (input) => {
        fetched.push(input);
        return okResponse();
      },
      onProgress: (p) => {
        if (p.currentIndex === 2) controller.abort();
      },
    });
    assert.equal(result.aborted, true);
    assert.equal(result.abortedAssetId, 'id-2');
    assert.deepEqual(result.succeededIds, ['id-1']);
    assert.deepEqual(result.failedAssets, []);
    assert.deepEqual(fetched, [assets[0].rawUrl], 'later items must never be fetched');
  });

  it('returns aborted before fetching anything when the signal is already aborted', async () => {
    const assets = [makeAsset(1), makeAsset(2)];
    const controller = new AbortController();
    controller.abort();
    let fetchCalls = 0;
    const result = await downloadBatchAssets(assets, {
      ...silentDeps(),
      delayMs: 0,
      signal: controller.signal,
      fetchImpl: async () => {
        fetchCalls += 1;
        return okResponse();
      },
    });
    assert.equal(result.aborted, true);
    assert.equal(result.abortedAssetId, 'id-1');
    assert.deepEqual(result.succeededIds, []);
    assert.equal(fetchCalls, 0);
  });

  it('continues past a per-item HTTP failure and records only the failed asset', async () => {
    const assets = [makeAsset(1), makeAsset(2), makeAsset(3)];
    const result = await downloadBatchAssets(assets, {
      ...silentDeps(),
      delayMs: 0,
      fetchImpl: async (input) =>
        input === assets[1].rawUrl ? statusResponse(500) : okResponse(),
    });
    assert.deepEqual(result, {
      succeededIds: ['id-1', 'id-3'],
      failedAssets: [assets[1]],
      aborted: false,
      abortedAssetId: null,
    });
  });

  it('aborts promptly during the inter-item delay (delayMs > 0)', async () => {
    const assets = [makeAsset(1), makeAsset(2), makeAsset(3)];
    const controller = new AbortController();
    const fetched: string[] = [];
    const started = Date.now();
    const result = await downloadBatchAssets(assets, {
      ...silentDeps(),
      delayMs: 100,
      signal: controller.signal,
      fetchImpl: async (input) => {
        fetched.push(input);
        if (fetched.length === 1) {
          setTimeout(() => controller.abort(), 20);
        }
        return okResponse();
      },
    });
    const elapsed = Date.now() - started;
    assert.equal(result.aborted, true);
    assert.equal(result.abortedAssetId, 'id-2');
    assert.deepEqual(result.succeededIds, ['id-1']);
    assert.deepEqual(fetched, [assets[0].rawUrl]);
    assert.ok(
      elapsed < 100,
      `queue must stop before the full 100ms delay elapses (took ${elapsed}ms)`,
    );
  });
});

describe('exported defaults', () => {
  it('pins the documented constants', () => {
    assert.equal(MAX_BATCH_DOWNLOAD, 20);
    assert.equal(DEFAULT_REVOKE_DELAY_MS, 5000);
    assert.equal(DEFAULT_BATCH_DELAY_MS, 450);
  });
});
