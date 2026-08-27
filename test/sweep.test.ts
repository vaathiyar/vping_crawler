import { describe, expect, it } from 'vitest';
import { staticUrlSweep } from '../src/fetch/sweep';

const PAGE = 'http://54.214.7.161/dir/page.html';

/**
 * Every reference below except `visible.html` is something Chrome will NOT
 * request during a normal render. If the browser's network log were our only
 * discovery channel, all of them would be invisible.
 */
const FIXTURE = `<!doctype html>
<html>
<head>
  <base href="/app/">
  <link rel="stylesheet" href="theme.css">
  <meta http-equiv="refresh" content="0; url=/redirected.html">
</head>
<body>
  <a href="visible.html">the one a naive crawler finds</a>
  <!-- <a href="/commented.html">only in a comment</a> -->
  <img src="pic-1x.png" srcset="pic-1x.png 1x, pic-2x.png 2x, pic-3x.png 3x">
  <img data-src="/lazy.png" loading="lazy">
  <template><a href="/in-template.html">inert by spec</a></template>
  <noscript><a href="/no-script.html">skipped when JS is on</a></noscript>
  <style>@media print { body { background: url("/print-only.png"); } }</style>
  <script>const routes = ["/api/items.json"];</script>
  <a href=/unquoted.html>unquoted attribute</a>
  <a href="http://54.214.7.161/absolute.html">absolute</a>
  <a href="http://elsewhere.example.com/off-site.html">out of scope</a>
</body>
</html>`;

describe('staticUrlSweep', () => {
  const found = staticUrlSweep(FIXTURE, PAGE);
  const urls = found.map((d) => d.url);

  it.each([
    ['plain anchor, resolved through <base>', 'http://54.214.7.161/app/visible.html'],
    ['URL inside an HTML comment', 'http://54.214.7.161/commented.html'],
    ['srcset candidate the browser would not pick', 'http://54.214.7.161/app/pic-2x.png'],
    ['third srcset candidate', 'http://54.214.7.161/app/pic-3x.png'],
    ['lazy-loaded data-src below the fold', 'http://54.214.7.161/lazy.png'],
    ['<template> content', 'http://54.214.7.161/in-template.html'],
    ['<noscript> content', 'http://54.214.7.161/no-script.html'],
    ['url() inside @media print', 'http://54.214.7.161/print-only.png'],
    ['path literal in a JS string', 'http://54.214.7.161/api/items.json'],
    ['meta refresh target', 'http://54.214.7.161/redirected.html'],
    ['unquoted attribute', 'http://54.214.7.161/unquoted.html'],
    ['stylesheet via <link href>', 'http://54.214.7.161/app/theme.css'],
    ['absolute in-scope URL', 'http://54.214.7.161/absolute.html'],
  ])('finds %s', (_name, expected) => {
    expect(urls).toContain(expected);
  });

  it('excludes out-of-scope hosts', () => {
    expect(urls).not.toContain('http://elsewhere.example.com/off-site.html');
  });

  it('attributes each discovery to a source', () => {
    const bySource = new Map(found.map((d) => [d.url, d.via]));
    expect(bySource.get('http://54.214.7.161/app/pic-2x.png')).toBe('srcset');
    expect(bySource.get('http://54.214.7.161/print-only.png')).toBe('css-url');
  });

  it('never yields duplicates', () => {
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('does not queue data: URIs — those are content for the extractor', () => {
    const html = '<img src="data:image/png;base64,aGVsbG8gdGhlcmUgd29ybGQ=">';
    expect(staticUrlSweep(html, PAGE)).toEqual([]);
  });
});
