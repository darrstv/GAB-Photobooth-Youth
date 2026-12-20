// src/components/gallery/imageFallback.ts
// Pure stage machine for an asset image load. No DOM, no React, no services:
// this module runs under `node --test`, so keep it free of browser APIs.
//
// Escalation contract: every image starts at the cheapest available source
// (`thumb` when a local thumbnail exists, otherwise `raw`) and each load error
// escalates exactly one step — thumb → raw → failed. An LFS pointer never
// escalates to `raw` (it would burn a network request on a known-bad file);
// it fails immediately. A user-initiated retry resets to the initial stage
// and bumps a separate attempt counter for cache-busting.

export type ImageStage = 'thumb' | 'raw' | 'failed';

export interface ImageStageInput {
  stage: ImageStage;
  hasThumb: boolean;
  isSuspectLfs: boolean;
}

/** First paint: use the thumbnail when we have one, else go straight to raw. */
export function initialImageStage(hasThumb: boolean): ImageStage {
  return hasThumb ? 'thumb' : 'raw';
}

/** One error → one escalation step (LFS suspects jump straight to `failed`). */
export function nextImageStageOnError(input: ImageStageInput): ImageStage {
  if (input.isSuspectLfs) return 'failed';
  if (input.stage === 'thumb') return 'raw';
  return 'failed'; // 'raw' → 'failed', 'failed' → 'failed'
}

/** A manual retry restarts from the initial stage for this asset. */
export function imageStageOnRetry(input: { hasThumb: boolean }): ImageStage {
  return initialImageStage(input.hasThumb);
}
