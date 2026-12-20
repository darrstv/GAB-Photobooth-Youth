// src/services/download/assetDownloader.ts
// Owns every download side effect: URL validation, filename sanitisation,
// fetch -> Blob -> object URL -> <a download> trigger -> deferred revoke,
// AbortSignal handling, and the sequential batch queue. No React, no top-level DOM.

export const MAX_BATCH_DOWNLOAD = 20;
export const DEFAULT_REVOKE_DELAY_MS = 5000;
export const DEFAULT_BATCH_DELAY_MS = 450;

const DEFAULT_ALLOWED_HOSTS: readonly string[] = ['raw.githubusercontent.com'];

export interface DownloadableAsset {
  id: string;
  name: string;
  rawUrl: string;
  sizeBytes?: number;
}

export interface DownloadDeps {
  fetchImpl?: (input: string, init?: { signal?: AbortSignal }) => Promise<Response>;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  triggerSave?: (objectUrl: string, filename: string) => void;
  revokeDelayMs?: number; // default DEFAULT_REVOKE_DELAY_MS; <= 0 => revoke synchronously, no timer
  delayMs?: number; // default DEFAULT_BATCH_DELAY_MS; <= 0 => no wait at all
  allowedHosts?: readonly string[]; // default ['raw.githubusercontent.com']
}

export type SingleDownloadFailureReason = 'aborted' | 'invalid-url' | 'http-error' | 'network-error';

export type SingleDownloadResult =
  | { ok: true; filename: string }
  | { ok: false; reason: SingleDownloadFailureReason; message: string; status?: number };

export interface BatchProgress {
  currentIndex: number; // 1-based index of the item currently being downloaded
  total: number;
  currentAsset: DownloadableAsset;
  completedCount: number; // succeeded so far
  failedCount: number; // failed so far
}

export interface BatchDownloadResult {
  succeededIds: string[];
  failedAssets: DownloadableAsset[];
  aborted: boolean;
  abortedAssetId: string | null;
}

export interface BatchDownloadOptions extends DownloadDeps {
  signal?: AbortSignal;
  onProgress?: (progress: BatchProgress) => void;
}

/** Basename only; strips control chars and Windows-forbidden chars. Never contains `/` or `\`. */
export function sanitizeFileName(name: string): string {
  const segments = name.split(/[/\\]/);
  let base = '';
  for (const segment of segments) {
    if (segment.length > 0) base = segment;
  }
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '')
    .replace(/[. ]+$/, '');
  return cleaned.length > 0 ? cleaned : 'download';
}

/** True only for parseable absolute `https:` URLs whose hostname is allow-listed. Never throws. */
export function isAllowedRawUrl(rawUrl: string, allowedHosts: readonly string[] = DEFAULT_ALLOWED_HOSTS): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  return allowedHosts.includes(parsed.hostname);
}

/** Lazy DOM: build a temporary <a download> and click it. Only ever runs inside a download. */
function defaultTriggerSave(objectUrl: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function defaultFetch(input: string, init?: { signal?: AbortSignal }): Promise<Response> {
  return globalThis.fetch(input, init);
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

export async function downloadSingleAsset(
  asset: DownloadableAsset,
  deps: DownloadDeps & { signal?: AbortSignal } = {},
): Promise<SingleDownloadResult> {
  if (!isAllowedRawUrl(asset.rawUrl, deps.allowedHosts)) {
    return {
      ok: false,
      reason: 'invalid-url',
      message: 'URL unduhan tidak valid atau host tidak diizinkan.',
    };
  }
  if (deps.signal?.aborted) {
    return { ok: false, reason: 'aborted', message: 'Unduhan dibatalkan.' };
  }

  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  let response: Response;
  try {
    response = await fetchImpl(asset.rawUrl, { signal: deps.signal });
  } catch (error) {
    if (isAbortError(error, deps.signal)) {
      return { ok: false, reason: 'aborted', message: 'Unduhan dibatalkan.' };
    }
    return {
      ok: false,
      reason: 'network-error',
      message: 'Gagal mengunduh: koneksi jaringan bermasalah.',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      reason: 'http-error',
      status: response.status,
      message: `Gagal mengunduh (HTTP ${response.status}).`,
    };
  }

  let blob: Blob;
  try {
    blob = await response.blob();
  } catch (error) {
    if (isAbortError(error, deps.signal)) {
      return { ok: false, reason: 'aborted', message: 'Unduhan dibatalkan.' };
    }
    return {
      ok: false,
      reason: 'network-error',
      message: 'Gagal mengunduh: koneksi jaringan bermasalah.',
    };
  }

  const safeName = sanitizeFileName(asset.name);
  const createObjectUrl = deps.createObjectUrl ?? ((b: Blob) => URL.createObjectURL(b));
  const triggerSave = deps.triggerSave ?? defaultTriggerSave;
  const revokeObjectUrl = deps.revokeObjectUrl ?? ((u: string) => URL.revokeObjectURL(u));
  const revokeDelayMs = deps.revokeDelayMs ?? DEFAULT_REVOKE_DELAY_MS;

  const objectUrl = createObjectUrl(blob);
  triggerSave(objectUrl, safeName);

  try {
    if (revokeDelayMs <= 0) {
      revokeObjectUrl(objectUrl);
    } else {
      const handle = setTimeout(() => {
        try {
          revokeObjectUrl(objectUrl);
        } catch {
          // revoking must never surface as a download failure
        }
      }, revokeDelayMs);
      // Do not keep the Node process alive just for a revoke timer.
      (handle as unknown as { unref?: () => void }).unref?.();
    }
  } catch {
    // revoking must never surface as a download failure
  }

  return { ok: true, filename: safeName };
}

/** Abort-aware sleep. Resolves immediately if the signal aborts; timer never fires afterwards. */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
  });
}

/** Sequential (one at a time) batch download. Per-item failures never throw. */
export async function downloadBatchAssets(
  assets: readonly DownloadableAsset[],
  options: BatchDownloadOptions = {},
): Promise<BatchDownloadResult> {
  const { signal, onProgress, ...deps } = options;
  const succeededIds: string[] = [];
  const failedAssets: DownloadableAsset[] = [];
  let aborted = false;
  let abortedAssetId: string | null = null;

  if (assets.length === 0) {
    return { succeededIds, failedAssets, aborted, abortedAssetId };
  }
  if (assets.length > MAX_BATCH_DOWNLOAD) {
    throw new Error(`Maksimal ${MAX_BATCH_DOWNLOAD} foto per sekali unduh`);
  }

  const delayMs = deps.delayMs ?? DEFAULT_BATCH_DELAY_MS;

  for (let i = 0; i < assets.length; i++) {
    if (signal?.aborted) {
      aborted = true;
      abortedAssetId = assets[i].id;
      break;
    }
    onProgress?.({
      currentIndex: i + 1,
      total: assets.length,
      currentAsset: assets[i],
      completedCount: succeededIds.length,
      failedCount: failedAssets.length,
    });
    const result = await downloadSingleAsset(assets[i], { ...deps, signal });
    if (result.ok) {
      succeededIds.push(assets[i].id);
    } else if (result.reason === 'aborted' || signal?.aborted) {
      aborted = true;
      abortedAssetId = assets[i].id;
      break;
    } else {
      failedAssets.push(assets[i]);
    }

    const hasNext = i < assets.length - 1;
    if (hasNext && !aborted && delayMs > 0) {
      await abortableSleep(delayMs, signal);
    }
  }

  if (signal?.aborted && !aborted) {
    aborted = true;
    abortedAssetId = abortedAssetId ?? null;
  }

  return { succeededIds, failedAssets, aborted, abortedAssetId };
}
