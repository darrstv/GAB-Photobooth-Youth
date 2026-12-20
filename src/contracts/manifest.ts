// src/contracts/manifest.ts
// Schema + parser ONLY. No network, no cache, no UI.

export type ManifestSourceMode = 'static' | 'github-api';

export interface ManifestSource {
  mode: ManifestSourceMode;
  owner: string;
  repo: string;
  branch: string;
  allowedFolders: string[];
  generatedAt: string;
}

export interface OverlayAsset {
  id: string;
  name: string;
  path: string;
  folder: string;
  ext: string;
  sha: string;
  sizeBytes: number;
  rawUrl: string;
  thumbUrl?: string;
  tags: string[];
  isSuspectLfs: boolean;
}

export interface GalleryManifest {
  version: 1;
  source: ManifestSource;
  items: OverlayAsset[];
}

export const MANIFEST_VERSION = 1;

export const IMAGE_EXTENSIONS: readonly string[] = [
  '.png',
  '.webp',
  '.jpg',
  '.jpeg',
  '.svg',
];

export const ALLOWED_FOLDERS = ['Frame', 'Raw'] as const;

/** Files above this size are opt-in in the lightbox: never auto-downloaded. */
export const LARGE_FILE_BYTES = 8_388_608;

/** Relative, base-agnostic thumbnail path: `thumbs/<folder>/<stem>.<sha7>.webp`. */
export function thumbRelativePath(folder: string, name: string, sha: string): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `thumbs/${folder}/${stem}.${sha.slice(0, 7)}.webp`;
}

/** True when `path` points at a file whose extension is a known image extension. */
export function isImagePath(path: string): boolean {
  const lower = path.toLowerCase();
  return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** A blob this small (or empty) cannot be a real 1080x1920 PNG: suspect LFS pointer. */
export function isSuspectLfsSize(sizeBytes: number): boolean {
  return !Number.isFinite(sizeBytes) || sizeBytes === 0 || sizeBytes < 512;
}

/** First 7 characters of a git object sha. */
export function shortSha(sha: string): string {
  return typeof sha === 'string' ? sha.slice(0, 7) : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

/**
 * Human readable byte size, e.g. `formatBytes(4_000_000)` -> `"3.8 MB"`.
 */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unitIndex]}`;
}

function validateSource(value: unknown): string | null {
  if (!isRecord(value)) return 'source must be an object';
  const { mode, owner, repo, branch, allowedFolders, generatedAt } = value;
  if (mode !== 'static' && mode !== 'github-api') {
    return 'source.mode must be "static" or "github-api"';
  }
  if (typeof owner !== 'string' || owner.length === 0) return 'source.owner must be a non-empty string';
  if (typeof repo !== 'string' || repo.length === 0) return 'source.repo must be a non-empty string';
  if (typeof branch !== 'string' || branch.length === 0) return 'source.branch must be a non-empty string';
  if (!isStringArray(allowedFolders)) return 'source.allowedFolders must be an array of strings';
  if (typeof generatedAt !== 'string') return 'source.generatedAt must be a string';
  return null;
}

function validateItem(value: unknown, index: number): string | null {
  if (!isRecord(value)) return `items[${index}] must be an object`;
  const requiredStrings = ['id', 'name', 'path', 'folder', 'ext', 'sha', 'rawUrl'] as const;
  for (const key of requiredStrings) {
    if (typeof value[key] !== 'string') return `items[${index}].${key} must be a string`;
  }
  if (typeof value.sizeBytes !== 'number' || !Number.isFinite(value.sizeBytes)) {
    return `items[${index}].sizeBytes must be a number`;
  }
  if (!Array.isArray(value.tags) || !value.tags.every((t) => typeof t === 'string')) {
    return `items[${index}].tags must be an array of strings`;
  }
  if (typeof value.isSuspectLfs !== 'boolean') {
    return `items[${index}].isSuspectLfs must be a boolean`;
  }
  if (value.thumbUrl !== undefined && typeof value.thumbUrl !== 'string') {
    return `items[${index}].thumbUrl must be a string when present`;
  }
  return null;
}

/** Strict parser. Throws `Error` when `value` is not a valid `GalleryManifest`. */
export function parseManifest(value: unknown): GalleryManifest {
  if (!isRecord(value)) throw new Error('manifest must be an object');
  if (value.version !== MANIFEST_VERSION) {
    throw new Error(`manifest.version must be ${MANIFEST_VERSION}`);
  }
  const sourceError = validateSource(value.source);
  if (sourceError) throw new Error(sourceError);
  if (!Array.isArray(value.items)) throw new Error('manifest.items must be an array');
  for (let i = 0; i < value.items.length; i += 1) {
    const itemError = validateItem(value.items[i], i);
    if (itemError) throw new Error(itemError);
  }
  const source = value.source as Record<string, unknown>;
  const rawItems = value.items as Array<Record<string, unknown>>;
  return {
    version: MANIFEST_VERSION,
    source: {
      mode: source.mode as ManifestSourceMode,
      owner: source.owner as string,
      repo: source.repo as string,
      branch: source.branch as string,
      allowedFolders: [...(source.allowedFolders as string[])],
      generatedAt: source.generatedAt as string,
    },
    items: rawItems.map((item) => ({
      id: item.id as string,
      name: item.name as string,
      path: item.path as string,
      folder: item.folder as string,
      ext: item.ext as string,
      sha: item.sha as string,
      sizeBytes: item.sizeBytes as number,
      rawUrl: item.rawUrl as string,
      ...(typeof item.thumbUrl === 'string' ? { thumbUrl: item.thumbUrl } : {}),
      tags: [...(item.tags as string[])],
      isSuspectLfs: item.isSuspectLfs as boolean,
    })),
  };
}

/** Non-throwing parser. */
export function safeParseManifest(
  value: unknown,
): { ok: true; manifest: GalleryManifest } | { ok: false; error: string } {
  try {
    return { ok: true, manifest: parseManifest(value) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

/** Detects the Git LFS pointer magic in the first bytes of a file header. */
export const LFS_POINTER_HEADER = 'version https://git-lfs.github.com/spec/v1';

export function isLfsPointerHeader(bytes: Uint8Array): boolean {
  const magic = LFS_POINTER_HEADER;
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i += 1) {
    if (bytes[i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Stable, collision-resistant asset id derived from folder, file name and blob sha. */
export function assetId(folder: string, name: string, sha: string): string {
  return `${slugify(folder)}-${slugify(name)}-${sha.slice(0, 7)}`;
}
