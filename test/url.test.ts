import { describe, expect, it } from 'vitest';
import { compareUrlsNaturally, extractBaseHref, normalizeUrl, resolveUrl } from '../src/core/url';

const PAGE = 'http://54.214.7.161/dir/page.html';

describe('normalizeUrl', () => {
  it.each([
    ['drops the fragment (never sent to the server)', 'http://54.214.7.161/a#frag', 'http://54.214.7.161/a'],
    ['strips the default port', 'http://54.214.7.161:80/a', 'http://54.214.7.161/a'],
    ['resolves dot segments', 'http://54.214.7.161/x/../b', 'http://54.214.7.161/b'],
    ['keeps query order verbatim', 'http://54.214.7.161/a?b=2&a=1', 'http://54.214.7.161/a?b=2&a=1'],
    ['lowercases host but not path', 'HTTP://EXAMPLE.COM/PaTh', 'http://example.com/PaTh'],
  ])('%s', (_name, input, expected) => {
    expect(normalizeUrl(input)).toBe(expected);
  });

  it('treats /a and /a/ as distinct resources', () => {
    expect(normalizeUrl('http://54.214.7.161/a')).not.toBe(normalizeUrl('http://54.214.7.161/a/'));
  });
});

describe('resolveUrl', () => {
  it('resolves relative references against the base', () => {
    expect(resolveUrl('sibling.html', PAGE)).toBe('http://54.214.7.161/dir/sibling.html');
    expect(resolveUrl('/root.html', PAGE)).toBe('http://54.214.7.161/root.html');
    expect(resolveUrl('../up.html', PAGE)).toBe('http://54.214.7.161/up.html');
  });

  it('unescapes &amp; so query strings survive the raw-HTML sweep', () => {
    expect(resolveUrl('/q?a=1&amp;b=2', PAGE)).toBe('http://54.214.7.161/q?a=1&b=2');
  });

  it.each(['mailto:a@b.com', 'javascript:void(0)', 'tel:+1234', 'data:text/plain;base64,QQ=='])(
    'rejects non-crawlable scheme %s',
    (raw) => {
      expect(resolveUrl(raw, PAGE)).toBeNull();
    },
  );

  it('rejects empty and fragment-only references', () => {
    expect(resolveUrl('   ', PAGE)).toBeNull();
    expect(resolveUrl('#section', PAGE)).toBeNull();
  });
});

describe('extractBaseHref', () => {
  it('honours <base href> when resolving relative URLs', () => {
    const base = extractBaseHref('<head><base href="/app/"></head>', PAGE);
    expect(base).toBe('http://54.214.7.161/app/');
    expect(resolveUrl('x.html', base)).toBe('http://54.214.7.161/app/x.html');
  });

  it('falls back to the document URL when there is no <base>', () => {
    expect(extractBaseHref('<head></head>', PAGE)).toBe(PAGE);
  });
});

describe('compareUrlsNaturally', () => {
  it('orders ?page=2 before ?page=10', () => {
    const sorted = ['?page=10', '?page=2', '?page=1'].sort(compareUrlsNaturally);
    expect(sorted).toEqual(['?page=1', '?page=2', '?page=10']);
  });
});
