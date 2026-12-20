// src/services/github/treesClient.ts
// Network layer for the GitHub git/trees endpoint. All quota logic goes through the guard.

import {
  ALLOWED_FOLDERS,
  assetId,
  isImagePath,
  isSuspectLfsSize,
  type GalleryManifest,
  type OverlayAsset,
} from '../../contracts/manifest.ts';
import { buildRawUrl, GITHUB_TREE_URL } from './urlBuilder.ts';
import type { RateLimitGuard } from './rateLimitGuard.ts';
import { createRateLimitGuard, isLockoutState } from './rateLimitGuard.ts';

export type TreesFetchResult =
  | {
      kind: 'ok';
      manifest: GalleryManifest;
      etag: string | null;
      remaining: number | null;
      resetAt: number | null;
    }
  | { kind: 'not-modified'; etag: string | null; remaining: number | null; resetAt: number | null }
  | {
      kind: 'rate-limited';
      message: string;
      remaining: number | null;
      resetAt: number | null;
      /** Snapshot held by the guard, so the UI can keep rendering. */
      manifest?: GalleryManifest | null;
    }
  | { kind: 'error'; message: string; status?: number };

interface TreeEntry {
  path?: unknown;
  type?: unknown;
  sha?: unknown;
  size?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parentFolder(path: string): string {
  const segments = path.split('/');
  return segments.length > 1 ? segments[segments.length - 2] : '';
}

function fileExtension(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

function fileName(path: string): string {
  return path.split('/').pop() ?? path;
}

/**
 * Strictly filter a `git/trees?recursive=1` payload down to overlay assets:
 * `type === 'blob'`, inside an allowed folder, with a known image extension.
 * Only folders present in `allowedFolders` are kept — nothing else can leak
 * through here.
 */
export function mapTreeToManifest(
  tree: unknown,
  ctx: {
    owner: string;
    repo: string;
    branch: string;
    allowedFolders: readonly string[];
    generatedAt: string;
  },
): GalleryManifest {
  const entries: unknown[] = isRecord(tree) && Array.isArray(tree.tree) ? tree.tree : [];
  const allowed = new Set(ctx.allowedFolders);
  const items: OverlayAsset[] = [];

  for (const raw of entries) {
    if (!isRecord(raw)) continue;
    const entry = raw as TreeEntry;
    if (entry.type !== 'blob') continue;
    if (typeof entry.path !== 'string' || entry.path.length === 0) continue;
    const path = entry.path;
    if (!isImagePath(path)) continue;
    const folder = parentFolder(path);
    if (!allowed.has(folder)) continue;

    const sizeBytes = typeof entry.size === 'number' ? entry.size : 0;
    const sha = typeof entry.sha === 'string' ? entry.sha : '';
    const ext = fileExtension(path);
    const name = fileName(path);

    items.push({
      id: assetId(folder, name, sha),
      name,
      path,
      folder,
      ext,
      sha,
      sizeBytes,
      rawUrl: buildRawUrl({ owner: ctx.owner, repo: ctx.repo, branch: ctx.branch, path }),
      tags: [],
      isSuspectLfs: isSuspectLfsSize(sizeBytes),
    });
  }

  items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    version: 1,
    source: {
      mode: 'github-api',
      owner: ctx.owner,
      repo: ctx.repo,
      branch: ctx.branch,
      allowedFolders: [...ctx.allowedFolders],
      generatedAt: ctx.generatedAt,
    },
    items,
  };
}

export function createTreesClient(o: {
  owner: string;
  repo: string;
  branch: string;
  allowedFolders?: readonly string[];
  fetchImpl?: typeof fetch;
  guard?: RateLimitGuard;
  now?: () => number;
  treeUrl?: string;
}): {
  fetchTree(opts?: { force?: boolean }): Promise<TreesFetchResult>;
} {
  const fetchImpl = o.fetchImpl ?? fetch;
  const guard = o.guard ?? createRateLimitGuard({ now: o.now });
  const now = o.now ?? (() => Date.now());
  const allowedFolders = o.allowedFolders ?? ALLOWED_FOLDERS;
  const treeUrl = o.treeUrl ?? GITHUB_TREE_URL;

  return {
    async fetchTree(opts?: { force?: boolean }): Promise<TreesFetchResult> {
      const force = opts?.force === true;
      const gate = guard.canFetchLive(now(), force);
      if (!gate.allowed) {
        const state = guard.getState();
        // A real lockout (403/429 or near-exhausted quota) must surface as
        // `rate-limited` even when we hold a snapshot. Inside an ordinary
        // minimum cooldown, "nothing to fetch" is the honest answer instead.
        const lockout = isLockoutState(state) || gate.reason === 'low-quota';
        if (!lockout && (state.etag !== null || guard.getCachedManifest() !== null)) {
          return {
            kind: 'not-modified',
            etag: state.etag,
            remaining: state.remaining,
            resetAt: state.resetAt,
          };
        }
        const reason =
          gate.reason === 'cooldown'
            ? `Cooldown active until ${new Date(gate.until ?? state.cooldownUntil).toISOString()}`
            : `GitHub API quota nearly exhausted (${state.remaining ?? 0} remaining)`;
        return {
          kind: 'rate-limited',
          message: reason,
          remaining: state.remaining,
          resetAt: state.resetAt,
          manifest: guard.getCachedManifest(),
        };
      }

      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'gab-photobooth-youth-client',
      };
      const etag = guard.getEtag();
      if (!force && etag) headers['If-None-Match'] = etag;

      let response: Response;
      try {
        response = await fetchImpl(treeUrl, { headers });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { kind: 'error', message: `Network error: ${message}` };
      }

      const read = guard.readHeaders(response.headers);
      const responseEtag = response.headers.get('ETag');

      if (response.status === 304) {
        // Not modified: no quota consumed, but the guard must still learn that
        // the endpoint answered (304 is 3xx → healthy → minimum cooldown), so
        // the next non-forced call is throttled instead of hitting the network.
        guard.noteResponse({
          status: 304,
          remaining: read.remaining,
          resetAt: read.resetAt,
          now: now(),
        });
        return {
          kind: 'not-modified',
          etag: responseEtag ?? etag,
          remaining: read.remaining,
          resetAt: read.resetAt,
        };
      }

      if (response.status === 403 || response.status === 429) {
        guard.noteResponse({
          status: response.status,
          remaining: read.remaining,
          resetAt: read.resetAt,
          now: now(),
        });
        const state = guard.getState();
        return {
          kind: 'rate-limited',
          message:
            response.status === 429
              ? 'GitHub API rate limit exceeded (429)'
              : `GitHub API refused the request (403): ${state.lastStatus ?? 'forbidden'}`,
          remaining: state.remaining,
          resetAt: state.resetAt,
          manifest: guard.getCachedManifest(),
        };
      }

      if (!response.ok) {
        guard.noteResponse({
          status: response.status,
          remaining: read.remaining,
          resetAt: read.resetAt,
          now: now(),
        });
        return {
          kind: 'error',
          message: `GitHub trees request failed with status ${response.status}`,
          status: response.status,
        };
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { kind: 'error', message: `Invalid JSON in trees response: ${message}` };
      }

      guard.noteResponse({
        status: response.status,
        etag: responseEtag,
        remaining: read.remaining,
        resetAt: read.resetAt,
        now: now(),
      });

      const manifest = mapTreeToManifest(payload, {
        owner: o.owner,
        repo: o.repo,
        branch: o.branch,
        allowedFolders,
        generatedAt: new Date(now()).toISOString(),
      });
      guard.saveManifest(manifest, responseEtag, now());

      return {
        kind: 'ok',
        manifest,
        etag: responseEtag,
        remaining: read.remaining,
        resetAt: read.resetAt,
      };
    },
  };
}
