// src/services/github/urlBuilder.ts
// Pure URL construction. No network calls, no rate-limit state.

export const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com';

export const GITHUB_OWNER = 'darrstv';
export const GITHUB_REPO = 'GAB-Photobooth-Youth';
export const GITHUB_BRANCH = 'main';
export const GITHUB_TREE_URL =
  'https://api.github.com/repos/darrstv/GAB-Photobooth-Youth/git/trees/main?recursive=1';

/**
 * Percent-encode every path/branch segment individually, preserving `/` separators.
 * Safer than `encodeURIComponent(path)` for the whole string, which would escape slashes.
 */
export function encodePathSegments(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function stripSlashes(value: string): string {
  return value.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** Canonical raw URL for a file. No cache-buster. */
export function buildRawUrl(o: {
  owner: string;
  repo: string;
  branch: string;
  path: string;
}): string {
  const owner = stripSlashes(o.owner);
  const repo = stripSlashes(o.repo);
  const branch = encodePathSegments(stripSlashes(o.branch));
  const path = encodePathSegments(stripSlashes(o.path));
  return `${GITHUB_RAW_BASE}/${owner}/${repo}/${branch}/${path}`;
}

/**
 * Append `?v=<sha8>` (or `&v=` when a query already exists).
 * Returns the URL unchanged when `sha` is falsy.
 */
export function withCacheBust(rawUrl: string, sha?: string): string {
  if (!sha) return rawUrl;
  const version = sha.slice(0, 8);
  const separator = rawUrl.includes('?') ? '&' : '?';
  return `${rawUrl}${separator}v=${encodeURIComponent(version)}`;
}
