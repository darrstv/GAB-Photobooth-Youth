// src/services/github/manifestLoader.ts
// Orchestrates static manifest fetch + live GitHub refresh. Never throws.

import {
  safeParseManifest,
  type GalleryManifest,
} from '../../contracts/manifest.ts';
import { GITHUB_BRANCH, GITHUB_OWNER, GITHUB_REPO } from './urlBuilder.ts';
import type { TreesFetchResult } from './treesClient.ts';
import { createTreesClient } from './treesClient.ts';

export type ManifestStatus =
  | 'fresh'
  | 'static'
  | 'cached'
  | 'not-modified'
  | 'rate-limited'
  | 'error';

export interface ManifestLoadResult {
  status: ManifestStatus;
  manifest: GalleryManifest;
  message?: string;
}

function emptyManifest(generatedAt?: string): GalleryManifest {
  return {
    version: 1,
    source: {
      mode: 'static',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      branch: GITHUB_BRANCH,
      allowedFolders: ['Frame'],
      generatedAt: generatedAt ?? new Date().toISOString(),
    },
    items: [],
  };
}

export function createManifestLoader(o?: {
  fetchImpl?: typeof fetch;
  manifestUrl?: string;
  treesClient?: ReturnType<typeof createTreesClient>;
}): {
  loadStatic(): Promise<ManifestLoadResult>;
  refreshFromGitHub(force?: boolean): Promise<ManifestLoadResult>;
  getCurrent(): GalleryManifest | null;
} {
  const fetchImpl = o?.fetchImpl ?? fetch;
  const manifestUrl = o?.manifestUrl ?? '/manifest.json';
  const treesClient =
    o?.treesClient ??
    createTreesClient({
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      branch: GITHUB_BRANCH,
      fetchImpl,
    });

  let current: GalleryManifest | null = null;

  function fallback(message: string): ManifestLoadResult {
    const manifest = current ?? emptyManifest();
    return { status: 'error', manifest, message };
  }

  return {
    async loadStatic(): Promise<ManifestLoadResult> {
      try {
        const response = await fetchImpl(manifestUrl, { cache: 'no-cache' });
        if (!response.ok) {
          const manifest = current ?? emptyManifest();
          return {
            status: 'error',
            manifest,
            message: `Static manifest request failed with status ${response.status}`,
          };
        }
        const payload: unknown = await response.json();
        const parsed = safeParseManifest(payload);
        if (!parsed.ok) {
          const manifest = current ?? emptyManifest();
          return {
            status: 'error',
            manifest,
            message: `Static manifest is invalid: ${parsed.error}`,
          };
        }
        current = parsed.manifest;
        return { status: 'static', manifest: parsed.manifest };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (current) {
          return { status: 'cached', manifest: current, message: `Static manifest failed: ${message}` };
        }
        return {
          status: 'static',
          manifest: emptyManifest(),
          message: `Static manifest unavailable, using empty manifest: ${message}`,
        };
      }
    },

    async refreshFromGitHub(force?: boolean): Promise<ManifestLoadResult> {
      let result: TreesFetchResult;
      try {
        result = await treesClient.fetchTree({ force: force === true });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return fallback(`GitHub refresh failed: ${message}`);
      }

      switch (result.kind) {
        case 'ok':
          current = result.manifest;
          return { status: 'fresh', manifest: result.manifest };
        case 'not-modified': {
          const manifest = current ?? emptyManifest();
          return {
            status: 'not-modified',
            manifest,
            message: 'GitHub tree is unchanged since the last fetch',
          };
        }
        case 'rate-limited': {
          const manifest = current ?? emptyManifest();
          return {
            status: 'rate-limited',
            manifest,
            message: result.message || 'GitHub API rate limit reached',
          };
        }
        case 'error':
        default: {
          const manifest = current ?? emptyManifest();
          const message = (result as { kind: 'error'; message: string }).message;
          return { status: 'error', manifest, message };
        }
      }
    },

    getCurrent(): GalleryManifest | null {
      return current;
    },
  };
}
