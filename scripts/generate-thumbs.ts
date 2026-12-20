// scripts/generate-thumbs.ts
// Builds public/thumbs/<folder>/<stem>.<sha7>.webp from the git-tracked images in
// every folder of ALLOWED_FOLDERS (Frame/ + Raw/). Deterministic (the name is keyed
// by the blob sha) and idempotent: an existing, non-empty target is never re-encoded.
// Zero dependencies except `sharp`.
//
// HARD RULES:
//   * `Frame/` and `Raw/` are READ-ONLY. This script only READS from them.
//   * Thumbnails are written ONLY to `public/thumbs/<folder>/` — never into `Frame/`
//     or `Raw/`.
//   * `sharp` is a devDependency and may be imported only from `scripts/`.
//   * Encoding is bounded to 3 parallel sharp jobs — never Promise.all over all files.
//
// Run with: node scripts/generate-thumbs.ts   (Node 22 native TS type stripping)

import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { ALLOWED_FOLDERS, isImagePath, thumbRelativePath } from '../src/contracts/manifest.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const THUMBS_ROOT = join(ROOT, 'public', 'thumbs');

/** At most this many `sharp` encodes run at the same time. */
const MAX_PARALLEL_ENCODES = 3;

interface TrackedLine {
  sha: string;
  path: string;
}

interface EncodeJob {
  folder: string;
  src: string;
  dest: string;
}

interface FolderStats {
  folder: string;
  encoded: number;
  skipped: number;
  pruned: number;
  bytes: number;
}

/**
 * Source of truth for ONE folder: `git ls-files -s -- <folder>/`, filtered to image
 * extensions that are DIRECT children of that folder (exactly like
 * `generate-manifest.ts`). A folder outside `ALLOWED_FOLDERS` never gets here.
 */
function listTrackedImages(folder: string): TrackedLine[] {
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

  const out: TrackedLine[] = [];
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
    if (parent !== folder) continue;
    if (!isImagePath(path)) continue;
    out.push({ sha, path });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/**
 * Per-folder sharp pipeline. `.rotate()` (EXIF auto-orient, NO argument) MUST run
 * BEFORE `.resize()` so camera JPGs in Raw/ come out upright. `.rotate()` is a no-op
 * for the already-upright Frame/ PNGs, so it is applied there too.
 */
function encodeOne(job: EncodeJob): Promise<void> {
  const pipeline = sharp(job.src).rotate();
  if (job.folder === 'Raw') {
    return pipeline
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toFile(job.dest);
  }
  return pipeline
    .resize({ width: 400, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(job.dest);
}

/**
 * Run `worker` over `jobs` with at most `limit` in flight (simple worker loop).
 * Skips never reach here — they are decided synchronously before the pool starts.
 */
async function runPool(
  jobs: EncodeJob[],
  limit: number,
  worker: (job: EncodeJob) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  async function runOne(): Promise<void> {
    for (;;) {
      const i = nextIndex;
      nextIndex += 1;
      if (i >= jobs.length) return;
      await worker(jobs[i]);
    }
  }
  const lanes = Math.max(1, Math.min(limit, jobs.length));
  const running: Promise<void>[] = [];
  for (let i = 0; i < lanes; i += 1) running.push(runOne());
  await Promise.all(running);
}

function existsNonEmpty(filePath: string): boolean {
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

/** Total bytes of every regular file under `dir` (flat or nested). */
function directoryBytes(dir: string): number {
  let total = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    try {
      const st = statSync(join(dir, name));
      if (st.isDirectory()) total += directoryBytes(join(dir, name));
      else if (st.isFile()) total += st.size;
    } catch {
      /* vanished mid-scan: ignore */
    }
  }
  return total;
}

async function processFolder(folder: string): Promise<FolderStats> {
  const outputDir = join(THUMBS_ROOT, folder);
  mkdirSync(outputDir, { recursive: true });

  const tracked = listTrackedImages(folder);
  const expected = new Set<string>();
  const jobs: EncodeJob[] = [];
  let skipped = 0;

  for (const entry of tracked) {
    const name = basename(entry.path);
    if (!isImagePath(name)) continue;
    // Target path ALWAYS comes from the contracts helper: thumbs/<folder>/<stem>.<sha7>.webp
    const rel = thumbRelativePath(folder, name, entry.sha);
    const targetName = rel.slice(rel.lastIndexOf('/') + 1);
    expected.add(targetName);
    const targetPath = join(ROOT, 'public', rel);

    // Idempotent: a real, non-empty thumbnail is never re-encoded (synchronous skip).
    if (existsNonEmpty(targetPath)) {
      skipped += 1;
      continue;
    }
    jobs.push({ folder, src: join(ROOT, entry.path), dest: targetPath });
  }

  let encoded = 0;
  await runPool(jobs, MAX_PARALLEL_ENCODES, async (job) => {
    await encodeOne(job);
    encoded += 1;
  });

  // Prune orphans: anything in this folder's output dir that is not expected.
  let pruned = 0;
  let names: string[] = [];
  try {
    names = readdirSync(outputDir);
  } catch {
    names = [];
  }
  for (const name of names) {
    if (extname(name).toLowerCase() !== '.webp') continue;
    if (expected.has(name)) continue;
    const target = join(outputDir, name);
    try {
      if (!statSync(target).isFile()) continue;
    } catch {
      continue;
    }
    rmSync(target, { force: true });
    pruned += 1;
  }

  return { folder, encoded, skipped, pruned, bytes: directoryBytes(outputDir) };
}

async function main(): Promise<void> {
  const stats: FolderStats[] = [];
  for (const folder of ALLOWED_FOLDERS) {
    stats.push(await processFolder(folder));
  }

  let totalEncoded = 0;
  let totalSkipped = 0;
  let totalPruned = 0;
  for (const s of stats) {
    totalEncoded += s.encoded;
    totalSkipped += s.skipped;
    totalPruned += s.pruned;
    console.log(
      `${s.folder} — encoded ${s.encoded}, skipped ${s.skipped}, pruned ${s.pruned}, bytes ${s.bytes}`,
    );
  }

  const totalBytes = directoryBytes(THUMBS_ROOT);
  console.log(
    `Total — encoded ${totalEncoded}, skipped ${totalSkipped}, pruned ${totalPruned}, ` +
      `bytes ${totalBytes} across public/thumbs/`,
  );
}

await main();
