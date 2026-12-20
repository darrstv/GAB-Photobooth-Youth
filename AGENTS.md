# AGENTS.md — GAB Photobooth Youth

Local repository rules. Read this before touching any file.

## Repository layout

- `Frame/` — 49 PNG overlays, 1080x1920. **READ-ONLY.**
- `Raw/` — 137 source JPGs, 6240x4160. **READ-ONLY.**
- `public/manifest.json` — generated artifact (committed, regenerable).
- `public/thumbs/Frame/`, `public/thumbs/Raw/` — generated thumbnails
  (`<stem>.<sha7>.webp`), owned by `scripts/generate-thumbs.ts`. **Never** create
  `Frame/thumbs/` or `Raw/thumbs/`: thumbnails live ONLY under `public/thumbs/<folder>/`,
  and `Frame/`/`Raw/` stay untouched.
- Indexed folders: `ALLOWED_FOLDERS = ['Frame', 'Raw'] as const` in
  `src/contracts/manifest.ts`. `Raw/` is indexed for the gallery but never committed as
  raw source into `public/` or `dist/`.
- `src/` — application code.
- `scripts/` — build helpers (zero dependencies except `sharp`).
- `tests/` — `node:test` suites.

**Never** modify, move, rename, copy, delete or `git add` anything under `Frame/` or `Raw/`.
**Never** copy `Frame/` or `Raw/` into `public/` or `dist/`. **Never** run `git gc`, never write
into `.git/objects`, never introduce Git LFS.

## Three-layer separation (mandatory)

| Layer | Path | Owns | Must never contain |
|---|---|---|---|
| Contracts | `src/contracts/` | schema, types, pure parsers/validators | network calls, cache, DOM |
| Services | `src/services/github/`, `src/services/download/` | fetch, cache, rate-limit, GitHub URL building, blob download + sequential queue | React/JSX, DOM reads (download triggers DOM lazily inside its default deps only) |
| Components | `src/components/` | UI only | `api.github.com`, rate-limit header reads, `fetch(`, `URL.createObjectURL`, `URL.revokeObjectURL` |

Cross-layer imports flow one way: `components → services → contracts`. Never the reverse.

`src/services/download/assetDownloader.ts` owns every download side effect: URL validation
(`https:` + `raw.githubusercontent.com`), filename sanitisation, `fetch` → `Blob` →
object URL → `<a download>` trigger → deferred `revokeObjectURL`, `AbortSignal` handling, and
the sequential (never parallel, never ZIP) batch queue capped at `MAX_BATCH_DOWNLOAD = 20`.
Components call it and render its state; they never touch blob URLs or `fetch` directly.

## Dependencies

- `dependencies`: `react`, `react-dom` **only**.
- `devDependencies`: `vite` (**>= 7.3.8**, stay on the v7 line — no Vite 8),
  `@vitejs/plugin-react` (^4.7.0), `typescript`, `@types/react`,
  `@types/react-dom`, `sharp` **only**.
- `sharp` is a devDependency and may be imported **only** from `scripts/`
  (currently `scripts/generate-thumbs.ts`). **Never** import `sharp` from `src/` —
  it must never reach the browser bundle.
- No `@types/node`, no testing libraries, no CSS frameworks. Tests use `node:test` +
  `node:assert/strict`. Scripts use Node built-ins + `sharp`.

## Node 22 native TypeScript constraints

Tests and scripts run through Node 22's built-in type stripping, so:

- **No** `enum` (use `type` / `as const`).
- **No** `namespace` (use ES modules).
- **No** parameter properties (`constructor(private x)` is a syntax error under stripping).
- Use `type`, `interface`, `as const`, and type-only imports where needed.

## Import style

Internal imports **must** carry the explicit extension so `node --test`, `tsc --noEmit` and
`vite build` all resolve the same files:

```ts
import { buildRawUrl } from '../services/github/urlBuilder.ts';
import type { RateLimitGuard } from '../services/github/rateLimitGuard.ts';
```

`.tsx` for JSX files: `import App from './App.tsx';`

## Secrets

No PAT, OAuth token, or `Authorization` header may appear in client code, and no secret goes in
`.env*` (those files are gitignored). The app calls GitHub unauthenticated; rate limits are
handled by `src/services/github/rateLimitGuard.ts`.

## Verification (run before reporting any change as done)

```bash
npm install
npm run generate:thumbs     # regenerates public/thumbs/Frame/*.webp (idempotent, prunes orphans)
npm run generate:manifest   # regenerates public/manifest.json from git-tracked Frame/ files
npm test                    # node --test "tests/*.test.ts"
npm run typecheck           # tsc --noEmit (covers src/ only; scripts/ and tests/ are excluded
                            #  deliberately because @types/node is not permitted)
npm run build               # vite build
```

Run `generate:thumbs` **before** `generate:manifest`: the manifest only gains a `thumbUrl`
when the matching `public/thumbs/Frame/<stem>.<sha7>.webp` already exists.

`npm test` uses the `tests/*.test.ts` glob because Node 22 rejects a bare directory as a
positional `--test` argument (`MODULE_NOT_FOUND`); the glob is expanded by Node itself and
works on Windows and POSIX alike.

Only files reachable from `index.html` enter the Vite bundle; `scripts/` and `tests/` are
excluded from `tsconfig.json` `include` on purpose: they import `node:*` modules and
`@types/node` is not an allowed dependency. They still must run under Node 22 type stripping,
so the Node-22 constraints above apply to them too.

## Notes on scope

- `public/manifest.json` is deterministic for a fixed `MANIFEST_GENERATED_AT`:
  `MANIFEST_GENERATED_AT=2026-01-01T00:00:00.000Z npm run generate:manifest` reproduces the
  same bytes. Without the variable it is still byte-stable because `generatedAt` falls back
  to the last commit date of `Frame/`, then (only if git is unavailable) to
  `new Date().toISOString()` — the chain is:
  `process.env.MANIFEST_GENERATED_AT` → `git log -1 --format=%cI -- Frame/` → current time.
  The git step never throws; it falls through on failure.
- Every manifest item carries a **relative** `thumbUrl` (`thumbs/<folder>/<stem>.<sha7>.webp`,
  no leading slash) whenever that thumbnail exists; the property is omitted otherwise.
  `scripts/generate-thumbs.ts` is idempotent (an existing non-empty `.webp` is never
  re-encoded, so a second run reports `encoded 0`) and deletes orphaned `.webp` files.
  - `Frame/` thumbnails: `resize({ width: 400, withoutEnlargement: true }).webp({ quality: 80 })`.
  - `Raw/` thumbnails: `.rotate()` (EXIF auto-orient, no argument) **before**
    `resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 })`.
  - Encoding is bounded to 3 parallel `sharp` jobs (never `Promise.all` over all files).
  - `thumbUrl` is derived by `thumbRelativePath(folder, name, sha)` in the contracts module.
- `Raw/` files above `LARGE_FILE_BYTES` (8 MiB) are **opt-in** in the lightbox: the modal
  shows the thumbnail only and requires an explicit "Muat Resolusi Penuh" click before
  requesting `rawUrl`. `Frame/` items keep automatic progressive preview.
- Single and multi-file download are direct, sequential blob downloads — **no ZIP, no backend**.
  The lightbox has a per-file `Unduh (X MB)` action with cancel; the gallery has a selection
  mode (`Pilih Banyak`) capped at 20 items whose queue runs one file at a time with a short
  delay, keeps only failed items selected afterwards, and offers `Coba Ulang`.
- The CI guard (`deploy-pages.yml`) validates `dist/` dynamically against `dist/manifest.json`
  (no source `.png/.jpg/.jpeg`, `items.length > 0`, every `thumbUrl` file exists in `dist/`).
- `vite.config.ts` sets `base: './'` so the built app works from any deploy path.
