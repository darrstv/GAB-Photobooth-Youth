// tests/viewPolicy.test.ts
// Pure view-policy checks only — no DOM, no jsdom, no physical Raw/ files.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  aspectClassForFolder,
  aspectForFolder,
  cardDimensionsForFolder,
} from '../src/components/gallery/aspect.ts';
import {
  lightboxFrameAspectClass,
  requiresOptInFullRes,
} from '../src/components/lightbox/lightboxPolicy.ts';
import { LARGE_FILE_BYTES } from '../src/contracts/manifest.ts';

describe('aspectForFolder', () => {
  it('maps Frame to portrait (9:16)', () => {
    assert.equal(aspectForFolder('Frame'), 'portrait');
  });

  it('maps Raw to landscape (3:2)', () => {
    assert.equal(aspectForFolder('Raw'), 'landscape');
  });

  it('maps the all view to balanced (4:5)', () => {
    assert.equal(aspectForFolder('all'), 'balanced');
  });

  it('falls back to balanced for an unknown folder', () => {
    assert.equal(aspectForFolder('Mystery'), 'balanced');
    assert.equal(aspectForFolder(''), 'balanced');
  });
});

describe('aspect class mappers', () => {
  it('builds the gallery grid modifier from the folder', () => {
    assert.equal(aspectClassForFolder('Frame'), 'gallery__grid--portrait');
    assert.equal(aspectClassForFolder('Raw'), 'gallery__grid--landscape');
    assert.equal(aspectClassForFolder('all'), 'gallery__grid--balanced');
  });

  it('builds the lightbox frame modifier from the folder', () => {
    assert.equal(lightboxFrameAspectClass('Frame'), 'lightbox__frame--portrait');
    assert.equal(lightboxFrameAspectClass('Raw'), 'lightbox__frame--landscape');
    assert.equal(lightboxFrameAspectClass('all'), 'lightbox__frame--balanced');
  });
});

describe('cardDimensionsForFolder', () => {
  it('uses the native Frame size', () => {
    assert.deepEqual(cardDimensionsForFolder('Frame'), { width: 1080, height: 1920 });
  });

  it('uses the landscape Raw hint', () => {
    assert.deepEqual(cardDimensionsForFolder('Raw'), { width: 800, height: 533 });
  });

  it('uses a neutral hint for the balanced view', () => {
    assert.deepEqual(cardDimensionsForFolder('all'), { width: 4, height: 5 });
  });
});

describe('requiresOptInFullRes', () => {
  it('opts in a 12 MB Raw file that has a thumbnail', () => {
    assert.equal(requiresOptInFullRes({ sizeBytes: 12 * 1024 * 1024, thumbUrl: 'thumbs/Raw/x.webp' }), true);
  });

  it('does not opt in a 4 MB Frame file even with a thumbnail', () => {
    assert.equal(requiresOptInFullRes({ sizeBytes: 4_000_000, thumbUrl: 'thumbs/Frame/x.webp' }), false);
  });

  it('does not opt in a big file without a thumbnail', () => {
    assert.equal(requiresOptInFullRes({ sizeBytes: 12 * 1024 * 1024 }), false);
  });

  it('does not opt in a file exactly at the 8 MiB threshold', () => {
    assert.equal(requiresOptInFullRes({ sizeBytes: LARGE_FILE_BYTES, thumbUrl: 'thumbs/Raw/x.webp' }), false);
  });

  it('opts in a file one byte above the threshold', () => {
    assert.equal(requiresOptInFullRes({ sizeBytes: LARGE_FILE_BYTES + 1, thumbUrl: 'thumbs/Raw/x.webp' }), true);
  });
});
