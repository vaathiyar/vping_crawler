import { Buffer } from 'node:buffer';

/**
 * Encoding primitives, kept apart from extract.ts so the "what does an encoded
 * password look like" question has one home and the "where do we look" question
 * has another.
 */

export const MARKER = 'VISUALPING{';
export const PASSWORD_PATTERN = /VISUALPING\{[0-9a-fA-F]{16}\}/g;

export type Decoder =
  | 'none'
  | 'hex'
  | 'base64'
  | 'base64url'
  | 'base32'
  | 'reversed'
  | 'url-encoded'
  | 'html-entity'
  | 'char-codes'
  | 'escapes'
  | 'utf16'
  | 'nested'
  | `rot${number}`;

// --- Alphabets -------------------------------------------------------------

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text.toUpperCase()) {
    const index = B32_ALPHABET.indexOf(char);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function rotate(text: string, shift: number): string {
  const n = ((shift % 26) + 26) % 26;
  return text.replace(/[a-z]/gi, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + n) % 26) + base);
  });
}

// --- Needles ---------------------------------------------------------------

export interface Needle {
  text: string;
  decoder: Decoder;
  caseInsensitive: boolean;
  /** Rotation to reverse, for rotN needles. */
  shift?: number;
}

/**
 * A block encoding's output depends on the payload's byte offset within the
 * stream, so a password embedded in a larger blob has several possible
 * encodings. Build all of them, trimming the leading characters contaminated by
 * the synthetic prefix and the trailing group that straddles the payload edge.
 */
function alignments(
  plain: string,
  groupBytes: number,
  groupChars: number,
  encode: (b: Buffer) => string,
): string[] {
  const out: string[] = [];
  for (let pad = 0; pad < groupBytes; pad++) {
    const encoded = encode(Buffer.from('\0'.repeat(pad) + plain, 'latin1'));
    const needle = encoded.slice(Math.ceil((pad * groupChars) / groupBytes), -groupChars);
    if (needle.length >= 6) out.push(needle);
  }
  return out;
}

export const base64Needles = (plain: string): string[] =>
  alignments(plain, 3, 4, (b) => b.toString('base64'));

export const base64UrlNeedles = (plain: string): string[] =>
  alignments(plain, 3, 4, (b) => b.toString('base64url'));

export const base32Needles = (plain: string): string[] =>
  alignments(plain, 5, 8, base32Encode);

/**
 * Derived from MARKER rather than hardcoded, so the needles stay correct if the
 * marker changes — and so they are testable.
 *
 * Every rotation is covered, not just rot13: rot13 is only conventional because
 * it is self-inverse, and there is no reason a puzzle would stick to it.
 */
export function buildNeedles(marker: string = MARKER): Needle[] {
  const needles: Needle[] = [
    { text: Buffer.from(marker, 'latin1').toString('hex'), decoder: 'hex', caseInsensitive: true },
    { text: [...marker].reverse().join(''), decoder: 'reversed', caseInsensitive: false },
    { text: encodeURIComponent(marker), decoder: 'url-encoded', caseInsensitive: true },
    { text: marker.replace('{', '&#123;'), decoder: 'html-entity', caseInsensitive: true },
    { text: marker.replace('{', '&#x7b;'), decoder: 'html-entity', caseInsensitive: true },
    { text: marker.replace('{', '&lbrace;'), decoder: 'html-entity', caseInsensitive: true },
  ];

  for (let shift = 1; shift < 26; shift++) {
    needles.push({
      text: rotate(marker, shift),
      // Reversing a rotation of n means rotating by 26 - n.
      decoder: `rot${26 - shift}`,
      caseInsensitive: false,
      shift: 26 - shift,
    });
  }

  for (const text of base64Needles(marker)) {
    needles.push({ text, decoder: 'base64', caseInsensitive: false });
  }
  for (const text of base64UrlNeedles(marker)) {
    needles.push({ text, decoder: 'base64url', caseInsensitive: false });
  }
  for (const text of base32Needles(marker)) {
    needles.push({ text, decoder: 'base32', caseInsensitive: false });
  }

  return needles;
}

// --- Blob sweep ------------------------------------------------------------

/**
 * The needles only find encodings we thought of. This is the recall net: pull
 * out every long run that *looks* like an encoded blob, decode it blindly, and
 * scan the result — then do it once more on what comes out, so double-encoded
 * payloads like base64(hex(password)) are still reachable.
 *
 * Bounded by the number of blob-shaped runs rather than by text size, which is
 * what keeps it affordable across thousands of cached responses.
 */
const BLOB_PATTERNS: Array<{ re: RegExp; decoder: Decoder; decode: (s: string) => Buffer }> = [
  {
    re: /[A-Za-z0-9+/]{32,}={0,2}/g,
    decoder: 'base64',
    decode: (s) => Buffer.from(s.replace(/=+$/, ''), 'base64'),
  },
  {
    re: /[A-Za-z0-9_-]{32,}/g,
    decoder: 'base64url',
    decode: (s) => Buffer.from(s, 'base64url'),
  },
  {
    re: /[0-9a-fA-F]{32,}/g,
    decoder: 'hex',
    decode: (s) => Buffer.from(s.slice(0, s.length - (s.length % 2)), 'hex'),
  },
  {
    re: /[A-Z2-7]{32,}={0,6}/g,
    decoder: 'base32',
    decode: (s) => base32Decode(s.replace(/=+$/, '')),
  },
  {
    // A JS array of character codes: [86, 73, 83, ...]. The password only exists
    // once String.fromCharCode runs, so it appears nowhere in the source text —
    // but the bytes are right there, just written as decimal.
    re: /\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){15,}\s*\]/g,
    decoder: 'char-codes',
    decode: (s) => {
      const nums = [...s.matchAll(/\d{1,3}/g)].map((m) => Number(m[0]));
      if (nums.some((n) => n > 255)) return Buffer.alloc(0);
      return Buffer.from(nums);
    },
  },
  {
    // VI… and \x56\x49… escape runs.
    re: /(?:\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}){10,}/g,
    decoder: 'escapes',
    decode: (s) =>
      Buffer.from(
        [...s.matchAll(/\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})/g)]
          .map((m) => parseInt(m[1] ?? m[2] ?? '0', 16))
          .filter((n) => n <= 255),
      ),
  },
  {
    // CSS escapes: content: "\56 \49 \53 …" renders as text but is not in the DOM.
    re: /(?:\\[0-9a-fA-F]{2}\s?){10,}/g,
    decoder: 'escapes',
    decode: (s) =>
      Buffer.from([...s.matchAll(/\\([0-9a-fA-F]{2})/g)].map((m) => parseInt(m[1] ?? '0', 16))),
  },
  {
    // UTF-16LE: "V\0I\0S\0U\0…". Neither a utf8 nor a latin1 read of the bytes
    // matches the marker, because of the interleaved nulls. This is how EXIF
    // stores a UserComment tagged UNICODE, and how most Windows-origin metadata
    // is written, so it is a mainstream text encoding rather than an exotic one.
    re: /(?:[\x20-\x7e]\x00){12,}/g,
    decoder: 'utf16',
    decode: (s) => Buffer.from(s.replace(/\x00/g, ''), 'latin1'),
  },
  {
    // UTF-16BE: "\0V\0I\0S\0U…".
    re: /(?:\x00[\x20-\x7e]){12,}/g,
    decoder: 'utf16',
    decode: (s) => Buffer.from(s.replace(/\x00/g, ''), 'latin1'),
  },
];

const MAX_BLOBS_PER_TEXT = 400;

export interface DecodedBlob {
  /** The decoded content, ready to scan. */
  text: string;
  decoder: Decoder;
  /** Index of the encoded run in the original text, for provenance. */
  index: number;
}

export function sweepEncodedBlobs(text: string, depth = 2): DecodedBlob[] {
  if (depth <= 0) return [];
  const out: DecodedBlob[] = [];

  for (const { re, decoder, decode } of BLOB_PATTERNS) {
    for (const match of text.matchAll(re)) {
      if (out.length >= MAX_BLOBS_PER_TEXT) return out;
      let decoded: string;
      try {
        decoded = decode(match[0]).toString('latin1');
      } catch {
        continue;
      }
      if (!decoded || decoded === match[0]) continue;
      out.push({ text: decoded, decoder, index: match.index });

      // One more layer: base64(hex(password)) is invisible to both needle sets.
      for (const nested of sweepEncodedBlobs(decoded, depth - 1)) {
        out.push({ text: nested.text, decoder: 'nested', index: match.index });
      }
    }
  }

  return out;
}
