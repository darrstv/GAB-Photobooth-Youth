// tests/urlBuilder.test.ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildRawUrl,
  encodePathSegments,
  GITHUB_RAW_BASE,
  GITHUB_TREE_URL,
  withCacheBust,
} from '../src/services/github/urlBuilder.ts';

describe('constants', () => {
  it('pins the canonical endpoints', () => {
    assert.equal(GITHUB_RAW_BASE, 'https://raw.githubusercontent.com');
    assert.equal(
      GITHUB_TREE_URL,
      'https://api.github.com/repos/darrstv/GAB-Photobooth-Youth/git/trees/main?recursive=1',
    );
  });
});

describe('encodePathSegments', () => {
  it('encodes each segment and keeps the separators', () => {
    assert.equal(encodePathSegments('Frame/a b.png'), 'Frame/a%20b.png');
    assert.equal(encodePathSegments('Frame/a#b.png'), 'Frame/a%23b.png');
    assert.equal(encodePathSegments('Frame/100%.png'), 'Frame/100%25.png');
    assert.equal(encodePathSegments('Frame/a+b.png'), 'Frame/a%2Bb.png');
  });

  it('does not double-encode existing percent signs as if they were literal', () => {
    // A literal '%' in a file name must become %25, never be left alone.
    assert.equal(encodePathSegments('%'), '%25');
    assert.equal(encodePathSegments('a%b'), 'a%25b');
  });

  it('handles unicode and empty-ish segments', () => {
    assert.equal(encodePathSegments('Frame/café.png'), 'Frame/caf%C3%A9.png');
    assert.equal(encodePathSegments(''), '');
    assert.equal(encodePathSegments('a//b'), 'a//b');
  });
});

describe('buildRawUrl', () => {
  it('builds a clean canonical URL with no cache-buster', () => {
    const url = buildRawUrl({
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'main',
      path: 'Frame/photobooth-20261220-183559.png',
    });
    assert.equal(
      url,
      'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Frame/photobooth-20261220-183559.png',
    );
    assert.equal(url.includes('?'), false);
  });

  it('encodes spaces, hashes and percent signs in the path', () => {
    const url = buildRawUrl({
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'main',
      path: 'Frame/my pic #1 100%.png',
    });
    assert.equal(
      url,
      'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Frame/my%20pic%20%231%20100%25.png',
    );
  });

  it('encodes branch names containing slashes per segment', () => {
    const url = buildRawUrl({
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'feature/x y',
      path: 'Frame/a.png',
    });
    assert.equal(
      url,
      'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/feature/x%20y/Frame/a.png',
    );
  });

  it('tolerates leading/trailing slashes', () => {
    const url = buildRawUrl({
      owner: 'darrstv',
      repo: 'GAB-Photobooth-Youth',
      branch: 'main',
      path: '/Frame/a.png',
    });
    assert.equal(
      url,
      'https://raw.githubusercontent.com/darrstv/GAB-Photobooth-Youth/main/Frame/a.png',
    );
  });
});

describe('withCacheBust', () => {
  it('returns the URL unchanged when sha is falsy', () => {
    const url = 'https://raw.githubusercontent.com/o/r/main/Frame/a.png';
    assert.equal(withCacheBust(url), url);
    assert.equal(withCacheBust(url, ''), url);
    assert.equal(withCacheBust(url, undefined), url);
  });

  it('appends ?v=<first 8 sha chars>', () => {
    const url = 'https://raw.githubusercontent.com/o/r/main/Frame/a.png';
    assert.equal(withCacheBust(url, 'abcdef0123456789'), `${url}?v=abcdef01`);
  });

  it('appends &v= when a query already exists', () => {
    const url = 'https://raw.githubusercontent.com/o/r/main/Frame/a.png?raw=true';
    assert.equal(withCacheBust(url, 'abcdef0123456789'), `${url}&v=abcdef01`);
  });

  it('uses only the first 8 characters of a short sha without crashing', () => {
    const url = 'https://example.test/x';
    assert.equal(withCacheBust(url, 'abc'), `${url}?v=abc`);
  });
});
