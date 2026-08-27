import { inScope } from '../core/scope';
import { extractBaseHref, resolveUrl } from '../core/url';

export type SweepSource = 'attr' | 'srcset' | 'css-url' | 'meta-refresh' | 'absolute' | 'js-string';

export interface SweepHit {
  url: string;
  via: SweepSource;
}

const URL_ATTRS =
  'href|src|action|poster|cite|formaction|manifest|ping|longdesc|background|data-src|data-href|data-url';

/**
 * Every URL the bytes *mention*.
 *
 * Runs over raw response text rather than a parsed DOM, and that is the entire
 * point. Chrome will never request:
 *   - the srcset candidates it did not pick
 *   - URLs inside HTML comments, <template>, or <noscript>
 *   - url() inside an @media print block
 *   - lazy-loaded images below the fold
 * A DOM parser would discard or relocate exactly the material we are hunting,
 * which is also why this project has no cheerio/jsdom dependency.
 */
export function staticUrlSweep(text: string, documentUrl: string): SweepHit[] {
  const base = extractBaseHref(text, documentUrl);
  const found = new Map<string, SweepSource>();

  const add = (raw: string | undefined, via: SweepSource): void => {
    if (!raw) return;
    const resolved = resolveUrl(raw, base);
    if (!resolved || !inScope(resolved)) return;
    if (!found.has(resolved)) found.set(resolved, via);
  };

  // 1. Quoted URL-bearing attributes.
  for (const m of text.matchAll(new RegExp(`\\b(?:${URL_ATTRS})\\s*=\\s*"([^"]*)"`, 'gi'))) add(m[1], 'attr');
  for (const m of text.matchAll(new RegExp(`\\b(?:${URL_ATTRS})\\s*=\\s*'([^']*)'`, 'gi'))) add(m[1], 'attr');

  // 2. Unquoted attributes (valid HTML, and easy to overlook).
  for (const m of text.matchAll(new RegExp(`\\b(?:${URL_ATTRS})\\s*=\\s*([^\\s"'<>\`]+)`, 'gi'))) add(m[1], 'attr');

  // 3. srcset / imagesrcset: the browser fetches exactly one candidate. Take all.
  for (const m of text.matchAll(/\b(?:image)?srcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    for (const candidate of (m[1] ?? m[2] ?? '').split(',')) {
      add(candidate.trim().split(/\s+/)[0], 'srcset');
    }
  }

  // 4. CSS url(...), including @media print blocks never fetched on screen.
  for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]+))\s*\)/gi)) {
    add(m[1] ?? m[2] ?? m[3], 'css-url');
  }

  // 5. <meta http-equiv="refresh" content="0; url=...">
  for (const m of text.matchAll(/content\s*=\s*["'][^"']*?\burl\s*=\s*([^"';]+)/gi)) add(m[1], 'meta-refresh');

  // 6. Bare absolute URLs anywhere — comments, JS, JSON, plain text.
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>()\\]+/gi)) add(m[0], 'absolute');

  // 7. Root-relative path literals inside JS/JSON strings.
  for (const m of text.matchAll(/["'](\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{1,200})["']/g)) add(m[1], 'js-string');

  return [...found].map(([url, via]) => ({ url, via }));
}
