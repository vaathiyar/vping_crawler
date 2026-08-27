import { createHash } from 'node:crypto';

/**
 * A readable, greppable filename for a URL.
 *
 * Shared by every channel so that one URL maps to the same stem everywhere —
 * out/fetch/cache/about.html, out/pptr/dom/about.html, out/pptr/shots/about.html.png
 * all line up, which makes the per-URL join across channels obvious by eye.
 *
 * Deliberately not a content hash: you need to browse these directories by hand
 * while exploring a site.
 */
export function safeFileNameFor(url: string): string {
  const u = new URL(url);
  let name = u.pathname.replace(/^\/+/, '');
  if (name === '' || name.endsWith('/')) name += '_index';
  name = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '');
  if (!name) name = '_root';
  if (u.search) {
    const q = createHash('sha1').update(u.search).digest('hex').slice(0, 6);
    const dot = name.lastIndexOf('.');
    name = dot > 0 ? `${name.slice(0, dot)}.q${q}${name.slice(dot)}` : `${name}.q${q}`;
  }
  return name.slice(0, 180);
}
