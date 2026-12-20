// tests/manifest.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ALLOWED_FOLDERS,
  assetId,
  formatBytes,
  IMAGE_EXTENSIONS,
  isImagePath,
  isLfsPointerHeader,
  isSuspectLfsSize,
  LARGE_FILE_BYTES,
  MANIFEST_VERSION,
  parseManifest,
  safeParseManifest,
  shortSha,
  thumbRelativePath,
  type GalleryManifest,
} from '../src/contracts/manifest.ts';
import { createManifestLoader } from '../src/services/github/manifestLoader.ts';
import { createTreesClient, mapTreeToManifest, type TreesFetchResult } from '../src/services/github/treesClient.ts';

function validManifest(): GalleryManifest {
  return {
    version: 1,
    source: {
      mode: 'static',
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'main',
      allowedFolders: ['Frame'],
      generatedAt: '2026-12-20T00:00:00.000Z',
    },
    items: [
      {
        id: 'frame-a-png-abc1234',
        name: 'a.png',
        path: 'Frame/a.png',
        folder: 'Frame',
        ext: '.png',
        sha: 'abc1234def56789',
        sizeBytes: 4_000_000,
        rawUrl: 'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Frame/a.png',
        tags: ['hero'],
        isSuspectLfs: false,
      },
    ],
  };
}

describe('constants', () => {
  it('pins the frozen values', () => {
    assert.equal(MANIFEST_VERSION, 1);
    assert.deepEqual([...IMAGE_EXTENSIONS], ['.png', '.webp', '.jpg', '.jpeg', '.svg']);
    assert.deepEqual([...ALLOWED_FOLDERS], ['Frame', 'Raw']);
    assert.equal(LARGE_FILE_BYTES, 8_388_608);
  });
});

describe('thumbRelativePath', () => {
  it('maps Frame and Raw names to base-agnostic relative thumb paths', () => {
    assert.equal(
      thumbRelativePath('Frame', 'a.png', 'abc1234def56789'),
      'thumbs/Frame/a.abc1234.webp',
    );
    assert.equal(
      thumbRelativePath('Raw', 'DSCF0001.JPG', '0123456789abcdef'),
      'thumbs/Raw/DSCF0001.0123456.webp',
    );
  });

  it('keeps multi-dot stems and truncates the sha to 7 characters', () => {
    assert.equal(
      thumbRelativePath('Frame', 'foo.bar.png', 'abcdefgHIJK'),
      'thumbs/Frame/foo.bar.abcdefg.webp',
    );
    assert.equal(thumbRelativePath('Raw', 'noext', 'zzz'), 'thumbs/Raw/noext.zzz.webp');
  });
});

describe('isImagePath', () => {
  it('accepts known image extensions case-insensitively', () => {
    assert.equal(isImagePath('Frame/a.PNG'), true);
    assert.equal(isImagePath('Frame/a.jpg'), true);
    assert.equal(isImagePath('Frame/a.jpeg'), true);
    assert.equal(isImagePath('Frame/a.webp'), true);
    assert.equal(isImagePath('Frame/a.svg'), true);
  });

  it('rejects non-image paths and raw photos by extension', () => {
    assert.equal(isImagePath('Frame/notes.txt'), false);
    assert.equal(isImagePath('Frame/noext'), false);
    assert.equal(isImagePath('Frame/a.png.bak'), false);
  });
});

describe('parseManifest / safeParseManifest', () => {
  it('accepts a valid manifest', () => {
    const parsed = parseManifest(validManifest());
    assert.equal(parsed.version, 1);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.source.owner, 'darrstv');
  });

  it('throws on a non-object', () => {
    assert.throws(() => parseManifest(null), Error);
    assert.throws(() => parseManifest('nope'), Error);
  });

  it('throws on a wrong version', () => {
    assert.throws(() => parseManifest({ ...validManifest(), version: 2 }), /version/);
  });

  it('throws when items is missing or malformed', () => {
    const base = validManifest();
    assert.throws(() => parseManifest({ ...base, items: undefined }), /items/);
    assert.throws(() => parseManifest({ ...base, items: [{ id: 1 }] }), /items\[0\]/);
  });

  it('throws when source fields are wrong', () => {
    const base = validManifest();
    assert.throws(
      () => parseManifest({ ...base, source: { ...base.source, mode: 'nope' } }),
      /mode/,
    );
    assert.throws(
      () => parseManifest({ ...base, source: { ...base.source, owner: '' } }),
      /owner/,
    );
  });

  it('safeParseManifest never throws', () => {
    const ok = safeParseManifest(validManifest());
    assert.equal(ok.ok, true);
    const bad = safeParseManifest({ version: 9 });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(typeof bad.error, 'string');
  });

  it('rejects Raw/ style items only by folder, not by shape', () => {
    // The parser is schema-only; folder allow-listing happens in the service layer.
    const m = validManifest();
    m.items[0].path = 'Raw/DSCF1.JPG';
    const parsed = parseManifest(m);
    assert.equal(parsed.items[0].path, 'Raw/DSCF1.JPG');
  });
});

describe('isSuspectLfsSize', () => {
  it('flags empty and sub-512-byte blobs', () => {
    assert.equal(isSuspectLfsSize(0), true);
    assert.equal(isSuspectLfsSize(1), true);
    assert.equal(isSuspectLfsSize(511), true);
  });

  it('accepts real overlay sizes', () => {
    assert.equal(isSuspectLfsSize(512), false);
    assert.equal(isSuspectLfsSize(4_000_000), false);
  });

  it('flags non-finite sizes', () => {
    assert.equal(isSuspectLfsSize(Number.NaN), true);
  });
});

describe('formatBytes', () => {
  it('formats bytes, KB, MB', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(511), '511 B');
    assert.equal(formatBytes(1024), '1 KB');
    assert.equal(formatBytes(4_000_000), '3.8 MB');
    assert.equal(formatBytes(1_048_576), '1 MB');
    assert.equal(formatBytes(10 * 1024 * 1024), '10 MB');
  });

  it('never throws on bad input', () => {
    assert.equal(formatBytes(-1), '0 B');
    assert.equal(formatBytes(Number.NaN), '0 B');
  });
});

describe('shortSha', () => {
  it('returns the first 7 characters', () => {
    assert.equal(shortSha('abc1234def56789'), 'abc1234');
    assert.equal(shortSha('short'), 'short');
    assert.equal(shortSha(undefined as unknown as string), '');
  });
});

describe('isLfsPointerHeader', () => {
  it('detects the Git LFS pointer magic', () => {
    const magic = 'version https://git-lfs.github.com/spec/v1';
    assert.equal(isLfsPointerHeader(new TextEncoder().encode(magic)), true);
    assert.equal(
      isLfsPointerHeader(new TextEncoder().encode(`${magic}\noid sha256:abc\nsize 138\n`)),
      true,
    );
  });

  it('rejects PNG headers and short buffers', () => {
    assert.equal(isLfsPointerHeader(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), false);
    assert.equal(isLfsPointerHeader(new Uint8Array(0)), false);
    assert.equal(isLfsPointerHeader(new TextEncoder().encode('versio')), false);
  });
});

describe('assetId', () => {
  it('is stable and folder-scoped', () => {
    assert.equal(assetId('Frame', 'a.png', 'abc1234def'), 'frame-a-png-abc1234');
    assert.equal(
      assetId('Frame', 'a.png', 'abc1234def'),
      assetId('Frame', 'a.png', 'abc1234def'),
    );
    assert.notEqual(assetId('Frame', 'a.png', 'abc1234def'), assetId('Raw', 'a.png', 'abc1234def'));
  });
});

// ---------------------------------------------------------------------------
// manifestLoader: thumbUrl survives a live GitHub refresh (sha match)
// ---------------------------------------------------------------------------

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('manifestLoader thumbUrl preservation', () => {
  it('keeps thumbUrl across a live refresh when the blob sha matches', async () => {
    const base = validManifest();
    const staticManifest: GalleryManifest = {
      ...base,
      items: [{ ...base.items[0], thumbUrl: 'thumbs/Frame/a.abc1234.webp' }],
    };

    // Live tree payload: same sha for `Frame/a.png` (no thumbUrl — the GitHub
    // tree knows nothing about build-time thumbnails) plus a brand-new asset.
    const liveManifest: GalleryManifest = {
      ...base,
      source: { ...base.source, mode: 'github-api' },
      items: [
        { ...base.items[0], sizeBytes: 4_000_001 },
        {
          ...base.items[0],
          id: 'frame-b-png-9999999',
          name: 'b.png',
          path: 'Frame/b.png',
          sha: '9999999zzz',
          sizeBytes: 1234,
        },
      ],
    };

    const treesResult: TreesFetchResult = {
      kind: 'ok',
      manifest: liveManifest,
      etag: '"live-etag"',
      remaining: 100,
      resetAt: null,
    };

    const loader = createManifestLoader({
      fetchImpl: (async () => jsonResponse(staticManifest)) as unknown as typeof fetch,
      treesClient: {
        fetchTree: async (): Promise<TreesFetchResult> => treesResult,
      },
    });

    const staticResult = await loader.loadStatic();
    assert.equal(staticResult.status, 'static');
    assert.equal(staticResult.manifest.items[0].thumbUrl, 'thumbs/Frame/a.abc1234.webp');

    const refreshed = await loader.refreshFromGitHub();
    assert.equal(refreshed.status, 'fresh');

    const a = refreshed.manifest.items.find((i) => i.path === 'Frame/a.png');
    const b = refreshed.manifest.items.find((i) => i.path === 'Frame/b.png');
    // sha match → thumbUrl carried over onto a NEW item object.
    assert.equal(a?.thumbUrl, 'thumbs/Frame/a.abc1234.webp');
    assert.equal(a?.sizeBytes, 4_000_001); // live values still win
    // no matching sha in the previous snapshot → no thumbUrl invented.
    assert.equal(b?.thumbUrl, undefined);

    // The incoming live manifest must not have been mutated.
    assert.equal(liveManifest.items[0].thumbUrl, undefined);
    assert.equal(liveManifest.items[0].sizeBytes, 4_000_001);

    // getCurrent() exposes the merged snapshot too.
    assert.equal(loader.getCurrent()?.items[0].thumbUrl, 'thumbs/Frame/a.abc1234.webp');
  });
});

// ---------------------------------------------------------------------------
// mapTreeToManifest: multi-folder filtering (Frame + Raw only)
// ---------------------------------------------------------------------------

const MULTI_FOLDER_TREE = {
  tree: [
    { path: 'Frame/a.png', type: 'blob', sha: 'aaaaaaa111', size: 4_000_000 },
    { path: 'Raw/b.jpg', type: 'blob', sha: 'bbbbbbb222', size: 12_000_000 },
    { path: 'Other/c.png', type: 'blob', sha: 'ccccccc333', size: 100 },
    { path: 'Frame/nested/d.png', type: 'blob', sha: 'ddddddd444', size: 900 },
    { path: 'Raw/nested/e.jpg', type: 'blob', sha: 'eeeeeee555', size: 900 },
  ],
};

describe('mapTreeToManifest multi-folder', () => {
  const ctx = {
    owner: 'darrstv',
    repo: 'GAB-Photobooth-Youth',
    branch: 'main',
    allowedFolders: [...ALLOWED_FOLDERS],
    generatedAt: '2026-12-21T00:00:00.000Z',
  };

  it('keeps only direct children of Frame/ and Raw/, sorted Frame first', () => {
    const manifest = mapTreeToManifest(MULTI_FOLDER_TREE, ctx);

    // `Other/c.png` is outside the allow-list; nested paths have a folder
    // ("nested") that is not allow-listed — both are dropped.
    assert.deepEqual(
      manifest.items.map((i) => i.path),
      ['Frame/a.png', 'Raw/b.jpg'],
    );
    assert.deepEqual([...manifest.source.allowedFolders], ['Frame', 'Raw']);
    assert.equal(manifest.source.mode, 'github-api');
  });

  it('gives the Raw item a canonical rawUrl and no thumbUrl', () => {
    const manifest = mapTreeToManifest(MULTI_FOLDER_TREE, ctx);
    const raw = manifest.items.find((i) => i.path === 'Raw/b.jpg');
    assert.ok(raw);
    assert.equal(raw.folder, 'Raw');
    assert.equal(
      raw.rawUrl,
      'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Raw/b.jpg',
    );
    // The tree knows nothing about build-time thumbnails.
    assert.equal(raw.thumbUrl, undefined);
    assert.equal(raw.isSuspectLfs, false);

    const frame = manifest.items.find((i) => i.path === 'Frame/a.png');
    assert.equal(frame?.folder, 'Frame');
    assert.equal(frame?.thumbUrl, undefined);
  });
});

describe('createTreesClient allowedFolders default', () => {
  it('defaults to both folders (Frame + Raw) when allowedFolders is omitted', async () => {
    const client = createTreesClient({
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'main',
      fetchImpl: (async () =>
        jsonResponse({
          tree: [
            { path: 'Frame/a.png', type: 'blob', sha: 'aaaaaaa111', size: 4_000_000 },
            { path: 'Raw/b.jpg', type: 'blob', sha: 'bbbbbbb222', size: 12_000_000 },
            { path: 'Other/c.png', type: 'blob', sha: 'ccccccc333', size: 100 },
          ],
        })) as unknown as typeof fetch,
    });

    const result = await client.fetchTree();
    assert.equal(result.kind, 'ok');
    if (result.kind !== 'ok') return;

    assert.deepEqual(
      result.manifest.items.map((i) => i.path),
      ['Frame/a.png', 'Raw/b.jpg'],
    );
    assert.deepEqual([...result.manifest.source.allowedFolders], ['Frame', 'Raw']);
    assert.equal(
      result.manifest.items.some((i) => i.path.startsWith('Other/')),
      false,
    );
  });
});
