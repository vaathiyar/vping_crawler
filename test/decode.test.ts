import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  base32Needles,
  base64Needles,
  base64UrlNeedles,
  buildNeedles,
  rotate,
  sweepEncodedBlobs,
} from '../src/core/decode';
import { extract } from '../src/core/extract';

const PW = 'VISUALPING{0123456789abcdef}';
const PAGE = 'http://54.214.7.161/page.html';

const passwords = (body: string): string[] =>
  extract({ url: PAGE, contentType: 'text/html', body: Buffer.from(body, 'latin1') }).map(
    (f) => f.password,
  );

describe('base32', () => {
  it('round-trips', () => {
    expect(base32Decode(base32Encode(Buffer.from(PW))).toString()).toBe(PW);
  });
});

describe('rotate', () => {
  it('is reversed by the complementary shift', () => {
    for (let n = 1; n < 26; n++) {
      expect(rotate(rotate(PW, n), 26 - n)).toBe(PW);
    }
  });

  it('leaves digits and braces alone', () => {
    expect(rotate('{019}', 7)).toBe('{019}');
  });
});

describe('needle coverage', () => {
  it('builds an alignment set for every block encoding', () => {
    expect(base64Needles('VISUALPING{')).toHaveLength(3);
    expect(base64UrlNeedles('VISUALPING{')).toHaveLength(3);
    expect(base32Needles('VISUALPING{')).toHaveLength(5);
  });

  it('covers all 25 rotations, not just rot13', () => {
    const rots = buildNeedles().filter((n) => n.decoder.startsWith('rot'));
    expect(rots).toHaveLength(25);
  });
});

describe('rotations beyond rot13', () => {
  // rot13 is only conventional because it is self-inverse. Nothing stops a
  // puzzle using rot7, and the original needle set would have missed it.
  it.each([1, 5, 7, 11, 17, 23, 25])('recovers a rot%i password', (shift) => {
    expect(passwords(`<p>${rotate(PW, shift)}</p>`)).toContain(PW);
  });
});

describe('additional alphabets', () => {
  it('recovers a base32-encoded password', () => {
    expect(passwords(`<p>${base32Encode(Buffer.from(`xx${PW}yy`, 'latin1'))}</p>`)).toContain(PW);
  });

  it('recovers a base64url-encoded password', () => {
    const blob = Buffer.from(`??${PW}??`, 'latin1').toString('base64url');
    expect(passwords(`<p>${blob}</p>`)).toContain(PW);
  });
});

describe('runtime-assembled values', () => {
  it('decodes a JS char-code array, which exists as text nowhere', () => {
    const codes = [...PW].map((c) => c.charCodeAt(0)).join(', ');
    expect(passwords(`<script>var _b = [${codes}];</script>`)).toContain(PW);
  });

  it('rejects arrays holding values outside a byte', () => {
    const codes = [...PW].map((c) => c.charCodeAt(0)).join(', ');
    expect(passwords(`<script>var _b = [${codes}, 99999];</script>`)).toEqual([]);
  });

  it('decodes \\u escape runs', () => {
    const esc = [...PW].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
    expect(passwords(`<script>var s = "${esc}";</script>`)).toContain(PW);
  });

  it('decodes CSS escapes, which render visibly but never enter the DOM', () => {
    const esc = [...PW].map((c) => `\\${c.charCodeAt(0).toString(16)} `).join('');
    expect(passwords(`<style>.x::before { content: "${esc}"; }</style>`)).toContain(PW);
  });
});

describe('UTF-16 text', () => {
  // How EXIF stores a UserComment tagged UNICODE. Interleaved nulls mean neither
  // a utf8 nor a latin1 read of the bytes ever matches the marker.
  it('recovers a UTF-16LE password embedded in binary', () => {
    const utf16 = [...PW].map((c) => `${c}\0`).join('');
    expect(passwords(`\xff\xd8\xff\xe1UNICODE\0${utf16}\xff\xd9`)).toContain(PW);
  });

  it('recovers a UTF-16BE password', () => {
    const utf16 = [...PW].map((c) => `\0${c}`).join('');
    expect(passwords(`\xff\xd8${utf16}\xff\xd9`)).toContain(PW);
  });
});

describe('blind blob sweep — the recall net', () => {
  it('finds a password in a blob no needle anticipated', () => {
    // Payload padded so no needle alignment lines up, forcing the generic sweep.
    const blob = Buffer.from(`prefix-${PW}-suffix`, 'latin1').toString('base64');
    expect(passwords(`<script>var d="${blob}";</script>`)).toContain(PW);
  });

  it('unwraps double encoding: base64(hex(password))', () => {
    const inner = Buffer.from(PW, 'latin1').toString('hex');
    const outer = Buffer.from(inner, 'latin1').toString('base64');
    expect(passwords(`<div data-x="${outer}"></div>`)).toContain(PW);
  });

  it('unwraps hex(base64(password))', () => {
    const inner = Buffer.from(PW, 'latin1').toString('base64');
    const outer = Buffer.from(inner, 'latin1').toString('hex');
    expect(passwords(`<div data-x="${outer}"></div>`)).toContain(PW);
  });

  it('stops recursing rather than looping forever', () => {
    const noise = 'A'.repeat(4000);
    expect(() => sweepEncodedBlobs(noise)).not.toThrow();
  });

  it('ignores runs too short to be a payload', () => {
    expect(sweepEncodedBlobs('deadbeef')).toEqual([]);
  });

  it('does not invent passwords from random blobs', () => {
    const junk = Buffer.from('nothing to see here at all, move along'.repeat(4)).toString('base64');
    expect(passwords(`<p>${junk}</p>`)).toEqual([]);
  });
});
