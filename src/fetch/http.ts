import { Buffer } from 'node:buffer';
import {
  ACCEPT,
  ACCEPT_LANGUAGE,
  MAX_REDIRECTS,
  REQUEST_TIMEOUT_MS,
  USER_AGENT,
  getAuthHeader,
} from '../core/config';
import { inScope } from '../core/scope';
import { normalizeUrl } from '../core/url';

export interface RedirectHop {
  status: number;
  location: string;
  body: Buffer;
}

export interface RawResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  setCookie: string[];
  body: Buffer;
  redirectChain: RedirectHop[];
}

/**
 * The bytes exactly as the server sent them.
 *
 * Uses redirect: 'manual' so 3xx responses stay observable — a browser follows
 * the Location and throws the redirect body away, but a 3xx can carry a body
 * and that body gets scanned like any other.
 */
export async function fetchRaw(url: string): Promise<RawResponse> {
  // Security boundary, asserted rather than assumed: credentials must never
  // leave the sandbox host.
  if (!inScope(url)) throw new Error(`refusing to fetch out-of-scope URL: ${url}`);

  const redirectChain: RedirectHop[] = [];
  let current = url;

  for (let hop = 0; ; hop++) {
    const res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: getAuthHeader(),
        'User-Agent': USER_AGENT,
        Accept: ACCEPT,
        'Accept-Language': ACCEPT_LANGUAGE,
      },
    });

    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key] = value;
    });
    // Set-Cookie is the one header that can legitimately repeat, and also the
    // one Puppeteer's response.headers() tends to hide. Node exposes all of them.
    const setCookie = res.headers.getSetCookie();
    const body = Buffer.from(await res.arrayBuffer());

    const location = res.headers.get('location');
    const isRedirect = res.status >= 300 && res.status < 400 && location !== null;
    if (!isRedirect || hop >= MAX_REDIRECTS) {
      return { url, finalUrl: current, status: res.status, headers, setCookie, body, redirectChain };
    }

    let next: string;
    try {
      next = normalizeUrl(new URL(location, current).href);
    } catch {
      return { url, finalUrl: current, status: res.status, headers, setCookie, body, redirectChain };
    }

    redirectChain.push({ status: res.status, location, body });

    // Stop at the scope edge rather than following credentials off-host.
    if (!inScope(next)) {
      return { url, finalUrl: current, status: res.status, headers, setCookie, body, redirectChain };
    }
    current = next;
  }
}
