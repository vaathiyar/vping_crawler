import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { base64Needles, buildNeedles } from '../src/core/decode';
import { extract, extractDataUris, KNOWN_EXAMPLE, type ExtractInput } from '../src/core/extract';

const PW = 'VISUALPING{0123456789abcdef}';
const PAGE = 'http://54.214.7.161/page.html';

const passwords = (input: Partial<ExtractInput>): string[] =>
  extract({ url: PAGE, contentType: 'text/html', ...input }).map((f) => f.password);

const bodyOf = (s: string): Buffer => Buffer.from(s, 'latin1');

describe('surfaces', () => {
  it('finds a password in visible body text', () => {
    expect(passwords({ body: bodyOf(`<p>${PW}</p>`) })).toContain(PW);
  });

  it('finds a password inside an HTML comment', () => {
    expect(passwords({ body: bodyOf(`<!-- ${PW} -->`) })).toContain(PW);
  });

  it('finds a password in a response header', () => {
    expect(passwords({ headers: { 'x-flag': PW } })).toContain(PW);
  });

  it('finds a password in Set-Cookie', () => {
    expect(passwords({ setCookie: [`session=${PW}; Path=/`] })).toContain(PW);
  });

  it('finds a password in a 3xx body the browser would discard', () => {
    expect(passwords({ redirectBodies: [bodyOf(`<html>${PW}</html>`)] })).toContain(PW);
  });

  it('finds a password inside a data: URI payload', () => {
    const b64 = Buffer.from(`secret=${PW}`, 'latin1').toString('base64');
    expect(passwords({ body: bodyOf(`<img src="data:text/plain;base64,${b64}">`) })).toContain(PW);
  });

  it('finds a password in rendered DOM text that is absent from the source', () => {
    expect(passwords({ domText: `Injected by JS: ${PW}` })).toContain(PW);
  });

  it('finds a password in a JS-written cookie, which no Set-Cookie header carries', () => {
    expect(passwords({ storageText: `document.cookie = hint=${PW}` })).toContain(PW);
  });

  it('finds a password in localStorage, which has no byte representation at all', () => {
    expect(passwords({ storageText: `localStorage.recovery = ${PW}` })).toContain(PW);
  });

  it('finds a password revealed only after a click', () => {
    expect(passwords({ interactionText: `Expanded panel: ${PW}` })).toContain(PW);
  });

  it('attributes each browser-only surface distinctly, for provenance', () => {
    const found = extract({
      url: PAGE,
      contentType: 'text/html',
      storageText: `localStorage.a = ${PW}`,
      interactionText: `panel ${PW}`,
      consoleText: `log: ${PW}`,
    });
    expect(new Set(found.map((f) => f.surface))).toEqual(
      new Set(['storage', 'interaction', 'console']),
    );
  });

  it('finds a password embedded in binary content, via the latin1 surface', () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from(`tEXtComment\0${PW}`, 'latin1'),
      Buffer.from([0xff, 0xfe, 0xfd]),
    ]);
    const findings = extract({ url: PAGE, contentType: 'image/png', body: png });
    expect(findings.map((f) => f.password)).toContain(PW);
    expect(findings.some((f) => f.surface === 'body-latin1')).toBe(true);
  });
});

describe('decoders', () => {
  it('recovers a hex-encoded password', () => {
    const hex = Buffer.from(PW, 'latin1').toString('hex');
    const found = extract({ url: PAGE, contentType: 'text/html', body: bodyOf(`<p> ${hex} </p>`) });
    expect(found.map((f) => f.password)).toContain(PW);
    expect(found.find((f) => f.password === PW)?.decoder).toBe('hex');
  });

  it.each([0, 1, 2])('recovers a base64-encoded password at byte alignment %i', (pad) => {
    const blob = Buffer.from(`${'x'.repeat(pad)}${PW}yyyy`, 'latin1').toString('base64');
    expect(passwords({ body: bodyOf(`<div data-blob> ${blob} </div>`) })).toContain(PW);
  });

  it('recovers a rot13-encoded password', () => {
    expect(passwords({ body: bodyOf('<p>IVFHNYCVAT{0123456789nopqrs}</p>') })).toContain(PW);
  });

  it('recovers a reversed password', () => {
    const reversed = [...PW].reverse().join('');
    expect(passwords({ body: bodyOf(`<p>${reversed}</p>`) })).toContain(PW);
  });

  it('recovers a URL-encoded password', () => {
    expect(passwords({ body: bodyOf(`<p>${encodeURIComponent(PW)}</p>`) })).toContain(PW);
  });

  it('recovers an HTML-entity-encoded password', () => {
    const entities = PW.replace('{', '&#123;').replace('}', '&#125;');
    expect(passwords({ body: bodyOf(`<p>${entities}</p>`) })).toContain(PW);
  });

  it('reports decoder "none" for a plaintext hit', () => {
    const found = extract({ url: PAGE, contentType: 'text/html', body: bodyOf(PW) });
    expect(found[0]?.decoder).toBe('none');
  });
});

describe('needle derivation', () => {
  it('derives all three base64 byte alignments', () => {
    const needles = base64Needles('VISUALPING{');
    expect(needles).toHaveLength(3);
    expect(needles[0]).toBe('VklTVUFMUElO');
  });

  it('covers every decoder family', () => {
    // Asserted as families rather than an exact set: the rotation needles alone
    // are 25 entries, and pinning the literal list makes this fail every time a
    // new encoding is added rather than when coverage actually regresses.
    const decoders = [...new Set(buildNeedles().map((n) => n.decoder))];
    for (const family of ['hex', 'base64', 'base64url', 'base32', 'reversed', 'url-encoded', 'html-entity']) {
      expect(decoders).toContain(family);
    }
    expect(decoders.filter((d) => d.startsWith('rot'))).toHaveLength(25);
  });
});

describe('extractDataUris', () => {
  it('pulls inline base64 payloads out as content', () => {
    const html = '<img src="data:image/png;base64,aGVsbG8gdGhlcmUgd29ybGQ=">';
    expect(extractDataUris(html)).toEqual(['aGVsbG8gdGhlcmUgd29ybGQ=']);
  });

  it('ignores non-base64 data URIs', () => {
    expect(extractDataUris('<img src="data:text/plain,hello">')).toEqual([]);
  });
});

describe('source context', () => {
  const file = ['line one', 'line two', '// FIXME: remove', `var K = "${PW}";`, 'line five', 'line six'].join('\n');

  it('reports the 1-based line the password sits on', () => {
    const found = extract({ url: PAGE, contentType: 'text/plain', body: bodyOf(file) });
    expect(found[0]?.context.line).toBe(4);
  });

  it('quotes the surrounding lines verbatim, including the comment above', () => {
    const found = extract({ url: PAGE, contentType: 'text/plain', body: bodyOf(file) });
    expect(found[0]?.context.snippet).toContain('// FIXME: remove');
    expect(found[0]?.context.snippet).toContain('line five');
    expect(found[0]?.context.startLine).toBe(1);
  });

  it('does not run off the start of a file', () => {
    const found = extract({ url: PAGE, contentType: 'text/plain', body: bodyOf(PW) });
    expect(found[0]?.context.startLine).toBe(1);
    expect(found[0]?.context.line).toBe(1);
  });

  it('truncates absurdly long lines so a minified blob cannot flood the report', () => {
    const found = extract({
      url: PAGE,
      contentType: 'text/plain',
      body: bodyOf(`${'x'.repeat(5000)}${PW}`),
    });
    expect(found[0]?.context.snippet.length).toBeLessThan(300);
  });

  it('also quotes the raw bytes when a decoder was involved', () => {
    const codes = [...PW].map((c) => c.charCodeAt(0)).join(', ');
    const found = extract({ url: PAGE, contentType: 'text/plain', body: bodyOf(`var b = [${codes}];`) });
    expect(found[0]?.sourceContext?.snippet).toContain('var b = [');
  });
});

describe('the brief\'s worked example', () => {
  it('is flagged so it never counts toward the eight', () => {
    const found = extract({
      url: PAGE,
      contentType: 'text/html',
      body: bodyOf(`<p>${KNOWN_EXAMPLE}</p>`),
    });
    expect(found[0]?.password).toBe(KNOWN_EXAMPLE);
    expect(found[0]?.example).toBe(true);
  });

  it('is still reported rather than dropped', () => {
    expect(passwords({ body: bodyOf(KNOWN_EXAMPLE) })).toContain(KNOWN_EXAMPLE);
  });

  it('leaves real passwords unflagged', () => {
    const found = extract({ url: PAGE, contentType: 'text/html', body: bodyOf(PW) });
    expect(found[0]?.example).toBe(false);
  });
});

describe('hygiene', () => {
  it('returns nothing for content without a password', () => {
    expect(passwords({ body: bodyOf('<p>VISUALPING{not-hex-and-too-short}</p>') })).toEqual([]);
  });

  it('deduplicates identical password/surface/decoder hits', () => {
    const found = extract({
      url: PAGE,
      contentType: 'text/html',
      body: bodyOf(`${PW} ... ${PW}`),
    });
    expect(found).toHaveLength(1);
  });
});
