import type { Channel, ChannelResult, WorkItem, WorkSelection } from '../core/channel';
import { extract } from '../core/extract';
import { fileFrontier, type FrontierStore } from '../core/frontier';
import { shouldEnqueue } from '../core/scope';
import { fetchRaw } from './http';
import { appendFetchRecord, readFetchLog, sha256, writeCache, type FetchRecord } from './store';
import { staticUrlSweep } from './sweep';

/**
 * Channel A. Reads raw bytes over plain HTTP and sweeps them for URLs.
 *
 * Owns byte capture for the whole project — the browser channel deliberately
 * does not duplicate it, which is what keeps the two channels from producing
 * near-identical datasets.
 */
export function createFetchChannel(frontier: FrontierStore = fileFrontier): Channel {
  return {
    name: 'fetch',
    open: () => Promise.resolve(),
    close: () => Promise.resolve(),

    /**
     * Everything in the shared frontier that has no fetch record yet.
     *
     * shouldEnqueue is re-applied here rather than trusted from write time: the
     * frontier still holds thousands of paginator URLs appended before that rule
     * existed, and re-filtering on read retires them without editing any log.
     */
    async selectWork(): Promise<WorkSelection> {
      const [queued, done] = await Promise.all([frontier.read(), readFetchLog()]);
      const visited = new Set(done.map((r) => r.url));
      const pending = new Map<string, WorkItem>();
      let blocked = 0;
      for (const row of queued) {
        if (visited.has(row.url) || pending.has(row.url)) continue;
        if (!shouldEnqueue(row.url)) {
          blocked++;
          continue;
        }
        pending.set(row.url, row);
      }
      // This channel needs no budget: shouldEnqueue excludes trapped shapes
      // outright, so the universe never contains them in the first place.
      return {
        work: [...pending.values()],
        ...(blocked > 0 ? { skipped: new Map([['infinite-paginator', blocked]]) } : {}),
      };
    },

    async visit(item: WorkItem): Promise<ChannelResult> {
      const base = {
        url: item.url,
        depth: item.depth,
        referrer: item.referrer,
        discoveredBy: item.discoveredBy,
        fetchedAt: new Date().toISOString(),
      };

      try {
        const res = await fetchRaw(item.url);
        const contentType = res.headers['content-type'] ?? '';
        const cacheFile = await writeCache(item.url, res.body);

        const record: FetchRecord = {
          ...base,
          finalUrl: res.finalUrl,
          status: res.status,
          contentType,
          size: res.body.length,
          bodyHash: sha256(res.body),
          cacheFile,
          redirectChain: res.redirectChain.map((hop) => ({
            status: hop.status,
            location: hop.location,
            bodySize: hop.body.length,
          })),
          headers: res.headers,
          setCookie: res.setCookie,
        };

        const findings = extract({
          url: item.url,
          contentType,
          body: res.body,
          headers: res.headers,
          setCookie: res.setCookie,
          redirectBodies: res.redirectChain.map((hop) => hop.body),
        });

        // latin1 is byte-preserving and URLs are ASCII, so sweeping latin1 is a
        // strict superset of sweeping utf8 — and it works on binary bodies too
        // (a URL in a PNG tEXt chunk is still discoverable).
        const discovered = staticUrlSweep(res.body.toString('latin1'), res.finalUrl);

        return {
          findings,
          discovered,
          note: `${String(res.status)} ${contentType.split(';')[0] ?? '?'} ${String(res.body.length)}b`,
          commit: () => appendFetchRecord(record),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const record: FetchRecord = {
          ...base,
          finalUrl: item.url,
          status: 0,
          contentType: '',
          size: 0,
          bodyHash: '',
          cacheFile: null,
          redirectChain: [],
          headers: {},
          setCookie: [],
          error: message,
        };
        return {
          findings: [],
          discovered: [],
          note: `ERR ${message}`,
          commit: () => appendFetchRecord(record),
        };
      }
    },
  };
}
