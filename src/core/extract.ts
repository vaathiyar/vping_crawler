import { Buffer } from 'node:buffer';
import {
  MARKER,
  PASSWORD_PATTERN,
  base32Decode,
  buildNeedles,
  rotate,
  sweepEncodedBlobs,
  type Decoder,
  type Needle,
} from './decode';

export { PASSWORD_PATTERN, type Decoder } from './decode';

/**
 * The worked example printed in the invitation email, which states outright that
 * it "is not one of the eight". It appears on the site itself, so counting it
 * would silently inflate the score by one and send us hunting for seven more
 * passwords instead of eight. Flagged rather than dropped: seeing where the
 * example is planted is itself useful.
 */
export const KNOWN_EXAMPLE = 'VISUALPING{0000deadbeef0000}';

export type Surface =
  | 'body-utf8'
  | 'body-latin1'
  | 'headers'
  | 'set-cookie'
  | 'redirect-body'
  | 'data-uri'
  | 'dom-text'
  | 'dom-html'
  | 'console'
  | 'storage'
  | 'interaction';

export interface Finding {
  password: string;
  url: string;
  surface: Surface;
  decoder: Decoder;
  /** Surrounding source lines, post-decode. */
  context: LineContext;
  /** Surrounding lines in the raw bytes, when a decoder was involved. */
  sourceContext?: LineContext;
  contentType: string;
  /** True for the brief's worked example, which does not count toward the eight. */
  example: boolean;
}

/**
 * The homepage rules list contains, in the HTML source only:
 *
 *   "Passwords that appear in HTTP response headers are staging placeholders
 *    and are not qualified — ignore them."
 *
 * An inline script then deletes that very list item before it is ever painted,
 * so the rule exists in the bytes and not in the rendered DOM. It is the inverse
 * of the usual lesson: normally the browser sees more than the source, but here
 * the source sees more because JavaScript removes content. A crawler that only
 * read the rendered DOM would never learn the rule and would over-count.
 *
 * Qualification is judged per *password*, not per finding: the same string
 * appearing in a page body somewhere else would still count.
 */
export const HEADER_ONLY_SURFACES = new Set<Surface>(['headers', 'set-cookie']);

export function isQualified(findings: Finding[]): boolean {
  return findings.some((f) => !HEADER_ONLY_SURFACES.has(f.surface));
}

export interface ExtractInput {
  url: string;
  contentType: string;
  body?: Buffer;
  headers?: Record<string, string>;
  setCookie?: string[];
  redirectBodies?: Buffer[];
  domText?: string;
  domHtml?: string;
  /** Browser console output. A logged password exists in no response body. */
  consoleText?: string;
  /**
   * document.cookie, localStorage and sessionStorage. A cookie written by JS
   * never appears in a Set-Cookie header, and neither storage API has any byte
   * representation at all — these exist only in a live browser.
   */
  storageText?: string;
  /** DOM text that only appeared after clicking something. */
  interactionText?: string;
}

/**
 * data: URIs are content, not destinations — never fetched, so they are scanned
 * here rather than queued by a channel.
 */
export function extractDataUris(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/data:[a-z0-9.+-]*(?:\/[a-z0-9.+-]*)?;base64,([A-Za-z0-9+/=]{16,})/gi)) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scanning happens in two passes, and both are needed.
//
// 1. Needles — encodings of the known prefix "VISUALPING{". Precise, and only
//    pays for a decode where there is positive evidence. But low recall by
//    construction: it can only find encodings someone thought to build a needle
//    for.
// 2. Blind blob sweep (see decode.ts) — decodes every blob-shaped run with no
//    prior evidence, then decodes the result once more. This is the recall net
//    behind pass 1, and it is what makes double-encoded payloads reachable.
// ---------------------------------------------------------------------------

const NEEDLES = buildNeedles();

// ---------------------------------------------------------------------------
// Decoding at a hit site
// ---------------------------------------------------------------------------

const HEX_CHAR = /[0-9a-fA-F]/;
const B64_CHAR = /[A-Za-z0-9+/=]/;
const B64URL_CHAR = /[A-Za-z0-9_-]/;
const B32_CHAR = /[A-Z2-7=]/;
const NAMED_ENTITIES: Record<string, string> = {
  lbrace: '{', rbrace: '}', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
};

/**
 * Characters either side of a hit handed to a whole-text decoder. Comfortably
 * larger than a password so the match cannot sit at the edge of the window.
 */
const DECODE_WINDOW = 400;

function windowAround(text: string, index: number, radius: number): string {
  return text.slice(Math.max(0, index - radius), Math.min(text.length, index + radius));
}

/** Grow left and right from index while characters stay in the given class. */
function expandRun(text: string, index: number, allowed: RegExp): string {
  let start = index;
  let end = index;
  while (start > 0 && allowed.test(text[start - 1] ?? '')) start--;
  while (end < text.length && allowed.test(text[end] ?? '')) end++;
  return text.slice(start, end);
}

function safeCodePoint(n: number): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (m, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

function decodeBlockAt(
  text: string,
  index: number,
  charClass: RegExp,
  groupChars: number,
  decode: (s: string) => Buffer,
): string | null {
  const run = expandRun(text, index, charClass);
  let best: string | null = null;
  for (let offset = 0; offset < groupChars; offset++) {
    const stripped = run.slice(offset).replace(/=+$/, '');
    const aligned = stripped.slice(0, stripped.length - (stripped.length % groupChars));
    if (aligned.length < groupChars * 2) continue;
    let decoded: string;
    try {
      decoded = decode(aligned).toString('latin1');
    } catch {
      continue;
    }
    if (decoded.includes(MARKER)) return decoded;
    if (!best || decoded.length > best.length) best = decoded;
  }
  return best;
}

function decodeAround(text: string, index: number, needle: Needle): string | null {
  const decoder = needle.decoder;
  if (decoder.startsWith('rot')) {
    return rotate(windowAround(text, index, DECODE_WINDOW), needle.shift ?? 13);
  }
  switch (decoder) {
    case 'hex': {
      const run = expandRun(text, index, HEX_CHAR);
      const even = run.length % 2 === 0 ? run : run.slice(0, -1);
      if (even.length < 16) return null;
      return Buffer.from(even, 'hex').toString('latin1');
    }
    case 'base64':
      return decodeBlockAt(text, index, B64_CHAR, 4, (s) => Buffer.from(s, 'base64'));
    case 'base64url':
      return decodeBlockAt(text, index, B64URL_CHAR, 4, (s) => Buffer.from(s, 'base64url'));
    case 'base32':
      return decodeBlockAt(text, index, B32_CHAR, 8, base32Decode);
    case 'reversed':
      return [...windowAround(text, index, DECODE_WINDOW)].reverse().join('');
    case 'url-encoded':
      try {
        return decodeURIComponent(windowAround(text, index, DECODE_WINDOW));
      } catch {
        return null;
      }
    case 'html-entity':
      return decodeEntities(windowAround(text, index, DECODE_WINDOW));
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

/** Longest single line we will quote, so a minified or binary blob cannot flood the report. */
const MAX_SNIPPET_LINE = 240;
/** Lines of surrounding source kept either side of a match. */
const CONTEXT_LINES = 5;

export interface LineContext {
  /** 1-based line of the match. */
  line: number;
  /** 1-based line the snippet starts at. */
  startLine: number;
  /** The surrounding lines, verbatim. */
  snippet: string;
}

/**
 * The lines around a match, quoted as-is.
 *
 * This replaced a heuristic that guessed whether a hit "looked like" a real leak
 * by regexing for credential-shaped words nearby. It scored a page that plainly
 * announces its own password in prose, because it matched the word "password:"
 * and could not tell an accident from a label. Showing the actual source and
 * letting a human read it is both simpler and more honest.
 */
export function linesAround(text: string, index: number, radius: number): LineContext {
  const line = text.slice(0, index).split('\n').length;
  const all = text.split('\n');
  const startLine = Math.max(1, line - radius);
  const snippet = all
    .slice(startLine - 1, Math.min(all.length, line + radius))
    .map((l) => (l.length > MAX_SNIPPET_LINE ? `${l.slice(0, MAX_SNIPPET_LINE)}…` : l))
    .join('\n');
  return { line, startLine, snippet };
}

function makeFinding(
  password: string,
  matchIndex: number,
  matchedIn: string,
  surface: Surface,
  decoder: Decoder,
  ctx: { url: string; contentType: string },
  rawText?: string,
  rawIndex?: number,
): Finding {
  const context = linesAround(matchedIn, matchIndex, CONTEXT_LINES);
  const sourceContext =
    rawText !== undefined && rawIndex !== undefined
      ? linesAround(rawText, rawIndex, CONTEXT_LINES)
      : undefined;
  return {
    password,
    url: ctx.url,
    surface,
    decoder,
    context,
    ...(sourceContext !== undefined ? { sourceContext } : {}),
    contentType: ctx.contentType,
    example: password === KNOWN_EXAMPLE,
  };
}

function scanText(text: string, surface: Surface, ctx: { url: string; contentType: string }): Finding[] {
  const findings: Finding[] = [];

  for (const m of text.matchAll(PASSWORD_PATTERN)) {
    findings.push(makeFinding(m[0], m.index, text, surface, 'none', ctx));
  }

  const lowered = text.toLowerCase();
  for (const needle of NEEDLES) {
    const haystack = needle.caseInsensitive ? lowered : text;
    const target = needle.caseInsensitive ? needle.text.toLowerCase() : needle.text;
    for (let from = 0; ; ) {
      const at = haystack.indexOf(target, from);
      if (at === -1) break;
      from = at + 1;
      const decoded = decodeAround(text, at, needle);
      if (!decoded) continue;
      for (const m of decoded.matchAll(PASSWORD_PATTERN)) {
        findings.push(makeFinding(m[0], m.index, decoded, surface, needle.decoder, ctx, text, at));
      }
    }
  }

  // Recall net. The needles above only match encodings we anticipated; this
  // decodes every blob-shaped run blindly, and once more on the result, so
  // double-encoded payloads are still reachable.
  for (const blob of sweepEncodedBlobs(text)) {
    for (const m of blob.text.matchAll(PASSWORD_PATTERN)) {
      findings.push(
        makeFinding(m[0], m.index, blob.text, surface, blob.decoder, ctx, text, blob.index),
      );
    }
  }

  return findings;
}

export function extract(input: ExtractInput): Finding[] {
  const found = new Map<string, Finding>();

  const consider = (surface: Surface, text: string): void => {
    for (const finding of scanText(text, surface, input)) {
      const key = `${finding.password}|${finding.surface}|${finding.decoder}`;
      if (!found.has(key)) found.set(key, finding);
    }
  };

  if (input.body) {
    const utf8 = input.body.toString('utf8');
    const latin1 = input.body.toString('latin1');
    consider('body-utf8', utf8);
    // latin1 is byte-preserving, so a password inside a binary container — a PNG
    // tEXt chunk, a JPEG COM segment, a PDF stream — survives here even when
    // utf8 decoding replaces surrounding bytes with U+FFFD.
    if (latin1 !== utf8) consider('body-latin1', latin1);
    for (const b64 of extractDataUris(latin1)) {
      try {
        consider('data-uri', Buffer.from(b64, 'base64').toString('latin1'));
      } catch {
        /* not valid base64 */
      }
    }
  }

  for (const body of input.redirectBodies ?? []) consider('redirect-body', body.toString('latin1'));

  if (input.headers) {
    consider(
      'headers',
      Object.entries(input.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n'),
    );
  }
  if (input.setCookie?.length) consider('set-cookie', input.setCookie.join('\n'));
  if (input.domText) consider('dom-text', input.domText);
  if (input.domHtml) consider('dom-html', input.domHtml);
  if (input.consoleText) consider('console', input.consoleText);
  if (input.storageText) consider('storage', input.storageText);
  if (input.interactionText) consider('interaction', input.interactionText);

  return [...found.values()];
}
