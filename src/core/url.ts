/**
 * URL *identity* — "are these the same page?"
 *
 * The normalized URL is the primary key for the entire dataset: it joins
 * frontier.jsonl, fetch/crawl.jsonl, pptr/render.jsonl and findings.jsonl.
 * Policy questions ("should I visit this?") live in scope.ts instead.
 */

const CRAWLABLE_SCHEMES = new Set(['http:', 'https:']);

export function isCrawlableScheme(protocol: string): boolean {
  return CRAWLABLE_SCHEMES.has(protocol);
}

/**
 * Deliberately conservative — over-normalising loses real pages:
 *   - fragment dropped: it is never sent to the server
 *   - host lowercased, path NOT: hosts are case-insensitive, paths are not
 *   - default port stripped
 *   - query preserved verbatim and unsorted: parameter order can be meaningful
 *   - trailing slash preserved: /a and /a/ can be different resources
 */
export function normalizeUrl(input: string): string {
  const u = new URL(input);
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
    u.port = '';
  }
  return u.href;
}

/**
 * Resolve a raw reference, as it appeared in markup, against a base URL.
 * Returns null for anything not worth queueing: empty, fragment-only, or a
 * non-HTTP scheme (mailto:, javascript:, tel:, data:).
 *
 * data: URIs are content rather than destinations — core/extract.ts scans them.
 */
export function resolveUrl(raw: string, base: string): string | null {
  const cleaned = raw.trim().replace(/&amp;/gi, '&');
  if (!cleaned || cleaned.startsWith('#')) return null;
  try {
    const u = new URL(cleaned, base);
    if (!isCrawlableScheme(u.protocol)) return null;
    return normalizeUrl(u.href);
  } catch {
    return null;
  }
}

const BASE_HREF = /<base\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** A <base href> rewrites how every relative URL on the page resolves. */
export function extractBaseHref(html: string, documentUrl: string): string {
  const m = BASE_HREF.exec(html);
  const href = m?.[1] ?? m?.[2] ?? m?.[3];
  if (!href) return documentUrl;
  try {
    return new URL(href.trim(), documentUrl).href;
  } catch {
    return documentUrl;
  }
}

/** Natural ordering so ?page=2 sorts before ?page=10. */
export function compareUrlsNaturally(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}
