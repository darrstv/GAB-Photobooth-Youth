// scripts/generate-manifest.ts
// Builds public/manifest.json from git-tracked files under Frame/ and Raw/.
// Deterministic for a fixed MANIFEST_GENERATED_AT. Zero dependencies.
//
// Run with: node scripts/generate-manifest.ts   (Node 22 native TS type stripping)

import { execSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALLOWED_FOLDERS,
  assetId,
  IMAGE_EXTENSIONS,
  isImagePath,
  isLfsPointerHeader,
  isSuspectLfsSize,
  thumbRelativePath,
  type GalleryManifest,
  type OverlayAsset,
} from '../src/contracts/manifest.ts';
import { buildRawUrl, GITHUB_BRANCH, GITHUB_OWNER, GITHUB_REPO } from '../src/services/github/urlBuilder.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUTPUT_PATH = join(ROOT, 'public', 'manifest.json');

const LFS_HEADER_BYTES = 64;

function readFirstBytes(filePath: string, count: number): Uint8Array {
  const buffer = new Uint8Array(count);
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const read = readSync(fd, buffer, 0, count, 0);
    return buffer.subarray(0, read);
  } catch {
    return new Uint8Array(0);
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

function isLfsPointerFile(filePath: string, sizeBytes: number): boolean {
  if (isSuspectLfsSize(sizeBytes)) return true;
  const header = readFirstBytes(filePath, LFS_HEADER_BYTES);
  return isLfsPointerHeader(header);
}

interface TrackedLine {
  sha: string;
  path: string;
}

/**
 * `generatedAt` fallback chain:
 *   1. `MANIFEST_GENERATED_AT` env var (deterministic / CI override)
 *   2. last commit date touching `Frame/` or `Raw/` via
 *      `git log -1 --format=%cI -- Frame/ Raw/`
 *   3. current time (only when git is unavailable — never throws)
 */
function resolveGeneratedAt(): string {
  const fromEnv = process.env.MANIFEST_GENERATED_AT;
  if (fromEnv !== undefined && fromEnv.trim().length > 0) return fromEnv;
  try {
    const stdout = execSync('git log -1 --format=%cI -- Frame/ Raw/', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const value = stdout.trim();
    if (value.length > 0) return value;
  } catch {
    /* git missing / not a repo / no commits: fall through */
  }
  return new Date().toISOString();
}

/**
 * `thumbUrl` for a tracked asset, or `undefined` when the thumbnail has not
 * been generated yet (`scripts/generate-thumbs.ts`). Always relative (no leading
 * slash): `thumbs/<folder>/<stem>.<sha7>.webp`, from `thumbRelativePath`.
 */
function thumbUrlFor(path: string, sha: string): string | undefined {
  const segments = path.split('/');
  const name = segments[segments.length - 1];
  const folder = segments.length > 1 ? segments[segments.length - 2] : '';
  const rel = thumbRelativePath(folder, name, sha);
  if (!existsSync(join(ROOT, 'public', rel))) return undefined;
  return rel;
}

function listTrackedImages(): TrackedLine[] {
  const allowed = new Set(ALLOWED_FOLDERS);
  const out: TrackedLine[] = [];
  for (const folder of ALLOWED_FOLDERS) {
    let stdout: string;
    try {
      stdout = execSync(`git ls-files -s -- "${folder}/"`, {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`git ls-files failed for ${folder}/: ${message}`);
    }
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      const tab = line.indexOf('\t');
      if (tab === -1) continue;
      const meta = line.slice(0, tab).trim().split(/\s+/);
      const path = line.slice(tab + 1);
      if (meta.length < 2) continue;
      const sha = meta[1];
      const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (!allowed.has(parent)) continue;
      if (!isImagePath(path)) continue;
      out.push({ sha, path });
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

function buildManifest(): GalleryManifest {
  const generatedAt = resolveGeneratedAt();
  const tracked = listTrackedImages();
  const items: OverlayAsset[] = [];

  for (const entry of tracked) {
    const absPath = join(ROOT, entry.path);
    const sizeBytes = statSync(absPath).size;
    const segments = entry.path.split('/');
    const name = segments[segments.length - 1];
    const folder = segments.length > 1 ? segments[segments.length - 2] : '';
    const dot = name.lastIndexOf('.');
    const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
    const thumbUrl = thumbUrlFor(entry.path, entry.sha);

    items.push({
      id: assetId(folder, name, entry.sha),
      name,
      path: entry.path,
      folder,
      ext,
      sha: entry.sha,
      sizeBytes,
      rawUrl: buildRawUrl({
        owner: GITHUB_OWNER,
        repo: GITHUB_REPO,
        branch: GITHUB_BRANCH,
        path: entry.path,
      }),
      // Omitted entirely when the thumbnail has not been generated yet.
      ...(thumbUrl !== undefined ? { thumbUrl } : {}),
      tags: [],
      isSuspectLfs: isLfsPointerFile(absPath, sizeBytes),
    });
  }

  return {
    version: 1,
    source: {
      mode: 'static',
      owner: GITHUB_OWNER,
      repo: GITHUB_REPO,
      branch: GITHUB_BRANCH,
      allowedFolders: [...ALLOWED_FOLDERS],
      generatedAt,
    },
    items,
  };
}

function main(): void {
  const manifest = buildManifest();
  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  const suspect = manifest.items.filter((i) => i.isSuspectLfs).length;
  const totalBytes = manifest.items.reduce((sum, i) => sum + i.sizeBytes, 0);
  const withThumb = manifest.items.filter((i) => i.thumbUrl !== undefined).length;
  const breakdown = ALLOWED_FOLDERS.map(
    (folder) => `${folder}: ${manifest.items.filter((i) => i.folder === folder).length}`,
  ).join(', ');
  console.log(
    `Wrote ${OUTPUT_PATH} — ${manifest.items.length} items (${breakdown}), ` +
      `${suspect} suspect-LFS, ${totalBytes} bytes total, ` +
      `${withThumb}/${manifest.items.length} with thumbUrl, ` +
      `extensions: ${IMAGE_EXTENSIONS.join(',')}`,
  );
}

main();
