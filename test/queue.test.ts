import { describe, expect, it } from 'vitest';
import type { WorkItem } from '../src/core/channel';
import type { FetchRecord } from '../src/fetch/store';
import type { RenderRecord } from '../src/pptr/store';
import { isMoreCanonical, isRenderable, selectRenderWork } from '../src/pptr/queue';

/** selectRenderWork returns { work, skipped }; most assertions only want the work. */
const work = (...args: Parameters<typeof selectRenderWork>): WorkItem[] =>
  selectRenderWork(...args).work;

const H = 'http://54.214.7.161';

const fetched = (over: Partial<FetchRecord>): FetchRecord => ({
  url: `${H}/page.html`,
  finalUrl: `${H}/page.html`,
  status: 200,
  contentType: 'text/html; charset=utf-8',
  size: 1234,
  depth: 1,
  referrer: `${H}/`,
  discoveredBy: 'fetch:attr',
  bodyHash: 'abc',
  cacheFile: 'page.html',
  redirectChain: [],
  headers: {},
  setCookie: [],
  fetchedAt: '2026-08-26T00:00:00.000Z',
  ...over,
});

const rendered = (over: Partial<RenderRecord>): RenderRecord => ({
  url: `${H}/page.html`,
  finalUrl: `${H}/page.html`,
  status: 200,
  title: '',
  depth: 1,
  referrer: null,
  discoveredBy: 'fetch:attr',
  domHtmlFile: 'page.html',
  domTextFile: 'page.txt',
  consoleFile: null,
  storageFile: null,
  interactionFile: null,
  screenshotFile: 'page.html.png',
  domLinkCount: 0,
  networkUrlCount: 0,
  consoleLines: 0,
  clicksTried: 0,
  renderedAt: '2026-08-26T00:00:00.000Z',
  durationMs: 10,
  ...over,
});

describe('isRenderable', () => {
  it('accepts HTML fetched successfully', () => {
    expect(isRenderable(fetched({}))).toBe(true);
    expect(isRenderable(fetched({ contentType: 'application/xhtml+xml' }))).toBe(true);
  });

  it.each(['image/png', 'text/css', 'application/javascript', 'application/pdf', ''])(
    'refuses to spend a page load on %s',
    (contentType) => {
      expect(isRenderable(fetched({ contentType }))).toBe(false);
    },
  );

  it.each([404, 500, 301, 0])('skips status %i', (status) => {
    expect(isRenderable(fetched({ status }))).toBe(false);
  });

  it('skips records that failed to fetch', () => {
    expect(isRenderable(fetched({ error: 'timeout', status: 0 }))).toBe(false);
  });
});

describe('selectRenderWork', () => {
  it('queues HTML that has not been rendered yet', () => {
    const queued = work([fetched({ url: `${H}/a.html` })], []);
    expect(queued.map((w) => w.url)).toEqual([`${H}/a.html`]);
  });

  it('carries depth and referrer over from the fetch record', () => {
    const queued = work([fetched({ depth: 4, referrer: `${H}/parent` })], []);
    expect(queued[0]).toMatchObject({ depth: 4, referrer: `${H}/parent` });
  });

  it('skips anything already rendered', () => {
    const queued = work(
      [fetched({ url: `${H}/a.html` })],
      [rendered({ url: `${H}/a.html` })],
    );
    expect(queued).toEqual([]);
  });

  it('re-queues a page whose previous render errored', () => {
    const queued = work(
      [fetched({ url: `${H}/a.html` })],
      [rendered({ url: `${H}/a.html`, error: 'navigation timeout' })],
    );
    expect(queued.map((w) => w.url)).toEqual([`${H}/a.html`]);
  });

  it('never yields duplicates', () => {
    const record = fetched({ url: `${H}/a.html` });
    expect(work([record, record], [])).toHaveLength(1);
  });

  it('budgets trapped shapes here, because only the queue sees the full universe', () => {
    // This assertion used to expect all 40 back, on the theory that the driver
    // would cap them. That was the bug: the driver only ever sees outstanding
    // work, so its cap re-armed every pass and walked the whole trap. The budget
    // belongs wherever the complete candidate set is known — here.
    const trap = Array.from({ length: 40 }, (_, i) =>
      fetched({ url: `${H}/report/?page=${String(i + 1)}`, bodyHash: `hash-${String(i)}` }),
    );
    expect(work(trap, [])).toHaveLength(5);
  });
});

describe('body deduplication', () => {
  // The site serves identical HTML under tracking parameters, turning 361 real
  // documents into 703 URLs.
  const variants = [
    fetched({ url: `${H}/docs/?ref=related`, bodyHash: 'same' }),
    fetched({ url: `${H}/docs/?utm_source=internal`, bodyHash: 'same' }),
    fetched({ url: `${H}/docs/`, bodyHash: 'same' }),
    fetched({ url: `${H}/docs/?v=3`, bodyHash: 'same' }),
  ];

  it('renders one page per distinct body, not one per URL', () => {
    expect(work(variants, [])).toHaveLength(1);
  });

  it('picks the bare URL as the representative', () => {
    expect(work(variants, [])[0]?.url).toBe(`${H}/docs/`);
  });

  it('chooses the same representative regardless of input order', () => {
    const forwards = work(variants, [])[0]?.url;
    const backwards = work([...variants].reverse(), [])[0]?.url;
    expect(forwards).toBe(backwards);
  });

  it('keeps pages whose bodies genuinely differ', () => {
    const distinct = [
      fetched({ url: `${H}/a`, bodyHash: 'one' }),
      fetched({ url: `${H}/b`, bodyHash: 'two' }),
    ];
    expect(work(distinct, [])).toHaveLength(2);
  });

  it('can be turned off when JS might branch on the query string', () => {
    expect(work(variants, [], { dedupeByBody: false })).toHaveLength(4);
  });
});

describe('trap budget applies to the universe, not the outstanding set', () => {
  // Regression for the run that rendered /report/?page=68. The budget used to be
  // applied to whatever was still unrendered, so each pass handed back the next
  // five unvisited paginator pages and the crawl walked the whole trap.
  const trap = Array.from({ length: 200 }, (_, i) =>
    fetched({ url: `${H}/report/?page=${String(i + 1)}`, bodyHash: `h${String(i)}` }),
  );

  it('offers only the budgeted sample on the first pass', () => {
    expect(work(trap, [])).toHaveLength(5);
  });

  it('offers nothing further once that sample is rendered', () => {
    const first = work(trap, []);
    expect(work(trap, first.map((w) => rendered({ url: w.url })))).toHaveLength(0);
  });

  it('never exceeds the budget however many passes run', () => {
    let done: RenderRecord[] = [];
    const visited: string[] = [];
    for (let pass = 0; pass < 10; pass++) {
      const batch = work(trap, done);
      visited.push(...batch.map((w) => w.url));
      done = [...done, ...batch.map((w) => rendered({ url: w.url }))];
    }
    expect(visited).toHaveLength(5);
    expect(visited.every((u) => /page=[1-5]$/.test(u))).toBe(true);
  });

  it('reports how many it pruned', () => {
    expect(selectRenderWork(trap, []).skipped?.get('infinite-paginator')).toBe(195);
  });
});

describe('isMoreCanonical', () => {
  it('prefers a bare URL over one with query parameters', () => {
    expect(isMoreCanonical(`${H}/docs/`, `${H}/docs/?ref=x`)).toBe(true);
    expect(isMoreCanonical(`${H}/docs/?ref=x`, `${H}/docs/`)).toBe(false);
  });

  it('prefers the shorter URL when both carry queries', () => {
    expect(isMoreCanonical(`${H}/d?v=1`, `${H}/d?utm_source=internal`)).toBe(true);
  });

  it('falls back to lexicographic order so the choice is stable', () => {
    expect(isMoreCanonical(`${H}/a?v=1`, `${H}/b?v=1`)).toBe(true);
    expect(isMoreCanonical(`${H}/b?v=1`, `${H}/a?v=1`)).toBe(false);
  });
});
