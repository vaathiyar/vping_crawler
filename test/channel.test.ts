import { describe, expect, it } from 'vitest';
import { drive, type Channel, type WorkItem } from '../src/core/channel';
import { inMemoryFrontier, type FrontierStore } from '../src/core/frontier';

const H = 'http://54.214.7.161';

interface FakeOptions {
  /** Which URLs this channel cares about. Defaults to all. */
  wants?: (url: string) => boolean;
  /** url -> URLs this channel reveals when it visits that url. */
  discovers?: Record<string, string[]>;
}

/**
 * A channel with no network and no browser. The driver's contract is small
 * enough that a fake is ten lines, which is the point of putting the seam here.
 */
function fakeChannel(
  name: string,
  frontier: FrontierStore,
  options: FakeOptions = {},
): Channel & { order: string[] } {
  const seen = new Set<string>();
  const order: string[] = [];
  return {
    name,
    order,
    open: () => Promise.resolve(),
    close: () => Promise.resolve(),
    async selectWork() {
      const queued = await frontier.read();
      return {
        work: queued.filter((row) => !seen.has(row.url) && (options.wants?.(row.url) ?? true)),
      };
    },
    visit(item: WorkItem) {
      seen.add(item.url);
      order.push(item.url);
      return Promise.resolve({
        findings: [],
        discovered: (options.discovers?.[item.url] ?? []).map((url) => ({ url, via: 'test' })),
      });
    },
  };
}

const seed = (url: string): FrontierStore =>
  inMemoryFrontier([{ url, depth: 0, referrer: null, discoveredBy: 'seed' }]);

describe('drive', () => {
  it('alternates channels so each one picks up what the other discovered', async () => {
    const frontier = seed(`${H}/`);
    // A finds /from-a but cannot process it; B can. B then reveals /from-b,
    // which only A will take. Reaching all three proves the channels interleave
    // rather than running as two independent passes.
    const a = fakeChannel('a', frontier, {
      wants: (url) => url !== `${H}/from-a`,
      discovers: { [`${H}/`]: [`${H}/from-a`] },
    });
    const b = fakeChannel('b', frontier, {
      wants: (url) => url === `${H}/from-a`,
      discovers: { [`${H}/from-a`]: [`${H}/from-b`] },
    });

    const summary = await drive([a, b], { frontier, delayMs: 0 });

    expect(a.order).toEqual([`${H}/`, `${H}/from-b`]);
    expect(b.order).toEqual([`${H}/from-a`]);
    expect(summary.visits).toBe(3);
  });

  it('terminates with every channel drained — this is the completeness claim', async () => {
    const frontier = seed(`${H}/`);
    const a = fakeChannel('a', frontier, { discovers: { [`${H}/`]: [`${H}/next`] } });
    const summary = await drive([a], { frontier, delayMs: 0 });

    expect(summary.stoppedEarly).toBe(false);
    expect(summary.pendingByChannel['a']).toBe(0);
    expect(Object.values(summary.pendingByChannel).every((n) => n === 0)).toBe(true);
  });

  it('records discoveries in the frontier with depth and referrer', async () => {
    const frontier = seed(`${H}/`);
    const a = fakeChannel('a', frontier, { discovers: { [`${H}/`]: [`${H}/child`] } });
    await drive([a], { frontier, delayMs: 0 });

    const child = (await frontier.read()).find((r) => r.url === `${H}/child`);
    expect(child).toMatchObject({ depth: 1, referrer: `${H}/`, discoveredBy: 'a:test' });
  });

  it('does not re-cap channel work, so a channel budget cannot march per pass', async () => {
    // Regression: the driver used to apply the blacklist budget to each pass's
    // pending set. Because a channel recomputes work every pass, that handed
    // back the next N unvisited trap URLs each time and walked the whole trap.
    const frontier = inMemoryFrontier(
      [1, 2, 3].map((n) => ({
        url: `${H}/report/?page=${String(n)}`,
        depth: 0,
        referrer: null,
        discoveredBy: 'seed',
      })),
    );
    const a = fakeChannel('a', frontier);
    const summary = await drive([a], { frontier, delayMs: 0 });

    // The channel offered all three; the driver must visit exactly those and
    // invent no budget of its own.
    expect(a.order).toHaveLength(3);
    expect(summary.visits).toBe(3);
  });

  it('refuses to enqueue blacklisted shapes no matter who discovers them', async () => {
    const frontier = seed(`${H}/`);
    const a = fakeChannel('a', frontier, {
      discovers: { [`${H}/`]: [`${H}/report/?page=1`, `${H}/report/?page=2`, `${H}/real.html`] },
    });
    await drive([a], { frontier, delayMs: 0 });

    const urls = (await frontier.read()).map((r) => r.url);
    expect(urls).toContain(`${H}/real.html`);
    expect(urls.some((u) => u.includes('?page='))).toBe(false);
  });

  it('drops out-of-scope discoveries', async () => {
    const frontier = seed(`${H}/`);
    const a = fakeChannel('a', frontier, {
      discovers: { [`${H}/`]: ['http://evil.example.com/x'] },
    });
    await drive([a], { frontier, delayMs: 0 });

    expect((await frontier.read()).map((r) => r.url)).not.toContain('http://evil.example.com/x');
  });

  it('flags stoppedEarly when the visit breaker trips', async () => {
    const frontier = inMemoryFrontier(
      [1, 2, 3, 4].map((n) => ({
        url: `${H}/p${String(n)}`,
        depth: 0,
        referrer: null,
        discoveredBy: 'seed',
      })),
    );
    const a = fakeChannel('a', frontier);
    const summary = await drive([a], { frontier, delayMs: 0, maxVisits: 2 });

    expect(summary.visits).toBe(2);
    expect(summary.stoppedEarly).toBe(true);
    expect(summary.pendingByChannel['a']).toBe(2);
  });

  it('commits a visit only after its discoveries are durable', async () => {
    const frontier = seed(`${H}/`);
    const events: string[] = [];
    const spied: Channel = {
      name: 'spy',
      open: () => Promise.resolve(),
      close: () => Promise.resolve(),
      selectWork: async () => ({
        work: (await frontier.read()).filter((r) => !events.includes(`commit:${r.url}`)),
      }),
      visit: (item) =>
        Promise.resolve({
          findings: [],
          discovered: [{ url: `${H}/child`, via: 'test' }],
          commit: () => {
            events.push(`commit:${item.url}`);
            return Promise.resolve();
          },
        }),
    };

    const wrapped: FrontierStore = {
      read: () => frontier.read(),
      add: async (rows) => {
        events.push('frontier-add');
        await frontier.add(rows);
      },
    };

    await drive([spied], { frontier: wrapped, delayMs: 0, maxVisits: 1 });

    expect(events.indexOf('frontier-add')).toBeLessThan(events.indexOf(`commit:${H}/`));
  });
});
