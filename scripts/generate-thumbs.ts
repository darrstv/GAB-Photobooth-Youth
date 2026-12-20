// scripts/generate-thumbs.ts
// Builds public/thumbs/Frame/<stem>.<sha7>.webp from the git-tracked PNGs in Frame/.
// Deterministic (name is keyed by the blob sha) and idempotent: an existing,
// non-empty target is never re-encoded. Zero dependencies except `sharp`.
//
// HARD RULES:
//   * `Frame/` and `Raw/` are READ-ONLY. This script only READS from them.
//   * Thumbnails are written ONLY to `public/thumbs/Frame/` — never into `Frame/`.
//   * `sharp` is a devDependency and may be imported only from `scripts/`.
//
// Run with: node scripts/generate-thumbs.ts   (Node 22 native TS type stripping)

import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { ALLOWED_FOLDERS, isImagePath } from '../src/contracts/manifest.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUTPUT_DIR = join(ROOT, 'public', 'thumbs', 'Frame');

const THUMB_WIDTH = 400;
const WEBP_QUALITY = 80;
const SHA_PREFIX_LENGTH = 7;

interface TrackedLine {
  sha: string;
  path: string;
}

/**
 * Source of truth: `git ls-files -s -- Frame/`, filtered to image extensions
 * that are DIRECT children of an allowed folder (exactly like
 * `generate-manifest.ts`). `Raw/` can never appear here.
 */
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

/** `Frame/foo.bar.png` -> `foo.bar` (everything before the LAST extension). */
function stemOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

function existsNonEmpty(filePath: string): boolean {
  try {
    return statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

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
      if (st.isFile()) total += st.size;
    } catch {
      /* vanished mid-scan: ignore */
    }
  }
  return total;
}

async function main(): Promise<void> {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  const tracked = listTrackedImages();
  const expected = new Set<string>();

  let encoded = 0;
  let skipped = 0;

  for (const entry of tracked) {
    const fileName = basename(entry.path);
    if (!isImagePath(fileName)) continue;
    const stem = stemOf(fileName);
    const sha7 = entry.sha.slice(0, SHA_PREFIX_LENGTH);
    const targetName = `${stem}.${sha7}.webp`;
    expected.add(targetName);
    const targetPath = join(OUTPUT_DIR, targetName);

    // Idempotent: a real, non-empty thumbnail is never re-encoded.
    if (existsNonEmpty(targetPath)) {
      skipped += 1;
      continue;
    }

    const sourcePath = join(ROOT, entry.path);
    await sharp(sourcePath)
      .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
      .webp({ quality: WEBP_QUALITY })
      .toFile(targetPath);
    encoded += 1;
  }

  // Prune orphans: anything in the output dir that is not in the expected set.
  let pruned = 0;
  let names: string[] = [];
  try {
    names = readdirSync(OUTPUT_DIR);
  } catch {
    names = [];
  }
  for (const name of names) {
    if (extname(name).toLowerCase() !== '.webp') continue;
    if (expected.has(name)) continue;
    rmSync(join(OUTPUT_DIR, name), { force: true });
    pruned += 1;
  }

  const totalBytes = directoryBytes(OUTPUT_DIR);
  const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `Thumbnails in ${OUTPUT_DIR} — encoded ${encoded}, skipped ${skipped}, pruned ${pruned}; ` +
      `total ${totalBytes} bytes (${totalMb} MB) across ${expected.size} expected thumbnail(s).`,
  );
}

await main();
