// src/components/lightbox/lightboxPolicy.ts
// Pure policy for the lightbox. No React, no DOM — safe under `node --test`.
import { LARGE_FILE_BYTES } from '../../contracts/manifest.ts';
import { aspectForFolder } from '../gallery/aspect.ts';

/**
 * Big files that have a local thumbnail are opt-in: the lightbox must show only
 * the thumbnail until the user explicitly asks for the full-resolution image.
 * Files without a thumbnail have nothing cheap to fall back to, so they keep the
 * automatic progressive load instead.
 */
export function requiresOptInFullRes(asset: { sizeBytes: number; thumbUrl?: string }): boolean {
  return asset.sizeBytes > LARGE_FILE_BYTES && asset.thumbUrl !== undefined;
}

/** Modifier class for the lightbox preview frame based on the asset folder. */
export function lightboxFrameAspectClass(folder: string): string {
  return `lightbox__frame--${aspectForFolder(folder)}`;
}
