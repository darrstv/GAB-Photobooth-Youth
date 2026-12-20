// src/components/gallery/aspect.ts
// Pure aspect policy shared by the gallery grid, asset cards and the lightbox.
// No React, no DOM, no services — safe to import under `node --test`.

export type FolderAspect = 'portrait' | 'landscape' | 'balanced';

/** Map a folder id to the preview aspect that fits its content best. */
export function aspectForFolder(folder: string): FolderAspect {
  if (folder === 'Frame') return 'portrait';
  if (folder === 'Raw') return 'landscape';
  return 'balanced';
}

/** Modifier class applied to the gallery grid for the active folder. */
export function aspectClassForFolder(folder: string): string {
  return `gallery__grid--${aspectForFolder(folder)}`;
}

/**
 * Intrinsic size hint for a card <img> before the real image paints.
 * Frame overlays are 1080x1920; Raw previews are served at 800px wide inside-fit
 * (so their real orientation varies) — 800x533 is the landscape hint. Anything
 * else falls back to a neutral 4:5 ratio that matches the balanced grid.
 */
export function cardDimensionsForFolder(folder: string): { width: number; height: number } {
  const aspect = aspectForFolder(folder);
  if (aspect === 'portrait') return { width: 1080, height: 1920 };
  if (aspect === 'landscape') return { width: 800, height: 533 };
  return { width: 4, height: 5 };
}
