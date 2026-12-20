// tests/imageFallback.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  imageStageOnRetry,
  initialImageStage,
  nextImageStageOnError,
} from '../src/components/gallery/imageFallback.ts';

describe('initialImageStage', () => {
  it('starts at thumb when a thumbnail exists', () => {
    assert.equal(initialImageStage(true), 'thumb');
  });

  it('starts at raw when there is no thumbnail', () => {
    assert.equal(initialImageStage(false), 'raw');
  });
});

describe('nextImageStageOnError', () => {
  it('escalates thumb → raw', () => {
    assert.equal(
      nextImageStageOnError({ stage: 'thumb', hasThumb: true, isSuspectLfs: false }),
      'raw',
    );
  });

  it('escalates raw → failed', () => {
    assert.equal(
      nextImageStageOnError({ stage: 'raw', hasThumb: false, isSuspectLfs: false }),
      'failed',
    );
  });

  it('stays failed once failed', () => {
    assert.equal(
      nextImageStageOnError({ stage: 'failed', hasThumb: true, isSuspectLfs: false }),
      'failed',
    );
  });

  it('never burns a fallback request on an LFS pointer (thumb → failed)', () => {
    assert.equal(
      nextImageStageOnError({ stage: 'thumb', hasThumb: true, isSuspectLfs: true }),
      'failed',
    );
  });

  it('never burns a fallback request on an LFS pointer (raw → failed)', () => {
    assert.equal(
      nextImageStageOnError({ stage: 'raw', hasThumb: false, isSuspectLfs: true }),
      'failed',
    );
  });

  it('hasThumb does not change the thumb → raw rule', () => {
    assert.equal(
      nextImageStageOnError({ stage: 'thumb', hasThumb: false, isSuspectLfs: false }),
      'raw',
    );
  });
});

describe('imageStageOnRetry', () => {
  it('restarts at thumb when a thumbnail exists', () => {
    assert.equal(imageStageOnRetry({ hasThumb: true }), 'thumb');
  });

  it('restarts at raw when there is no thumbnail', () => {
    assert.equal(imageStageOnRetry({ hasThumb: false }), 'raw');
  });
});

describe('stage walk', () => {
  it('walks thumb → raw → failed and retries back to thumb', () => {
    let stage = initialImageStage(true);
    assert.equal(stage, 'thumb');

    stage = nextImageStageOnError({ stage, hasThumb: true, isSuspectLfs: false });
    assert.equal(stage, 'raw');

    stage = nextImageStageOnError({ stage, hasThumb: true, isSuspectLfs: false });
    assert.equal(stage, 'failed');

    stage = imageStageOnRetry({ hasThumb: true });
    assert.equal(stage, 'thumb');
  });
});
