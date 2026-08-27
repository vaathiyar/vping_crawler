import { MAX_VISITS, REQUEST_DELAY_MS } from './config';
import type { Finding } from './extract';
import { fileFrontier, type FrontierRecord, type FrontierStore } from './frontier';
import { formatSkipReport, shouldEnqueue } from './scope';

export type WorkItem = FrontierRecord;

export interface Discovery {
  url: string;
  /** How this URL was found, e.g. 'srcset', 'dom-anchor', 'network'. */
  via: string;
}

export interface ChannelResult {
  findings: Finding[];
  discovered: Discovery[];
  /** One-line status for the console. */
  note?: string;
  /**
   * Persists this channel's own record of the visit. The driver calls it only
   * *after* the discovered URLs are durable in the frontier, which keeps the
   * invariant that children are never known without their parent being either
   * complete or still pending. A crash in between leaves the item pending and
   * it is simply redone — redoing work is safe, losing work is not.
   */
  commit?: () => Promise<void>;
}

/**
 * A way of looking at the site. Two implementations today: fetch/ reads raw
 * bytes, pptr/ drives a real browser. The driver below knows about neither.
 */
export interface WorkSelection {
  work: WorkItem[];
  /** Rule name -> URLs pruned. Reported by the driver, never dropped silently. */
  skipped?: Map<string, number>;
}

export interface Channel {
  readonly name: string;
  open(): Promise<void>;
  close(): Promise<void>;
  /**
   * URLs this channel still needs. Recomputed every pass.
   *
   * Applying blacklist budgets is the *channel's* job, and it must cap against
   * its full candidate universe rather than against what is still outstanding.
   * Capping the outstanding set looks correct per pass but marches straight
   * through a trap: the driver calls this repeatedly, and each call hands back
   * the next N unvisited URLs of the same shape. Only the channel can see the
   * universe, because only it knows what it has already completed.
   */
  selectWork(): Promise<WorkSelection>;
  visit(item: WorkItem): Promise<ChannelResult>;
}

export interface DriveOptions {
  frontier?: FrontierStore;
  maxVisits?: number;
  delayMs?: number;
  onVisit?: (channel: string, item: WorkItem, result: ChannelResult) => void;
  log?: (message: string) => void;
}

export interface DriveSummary {
  visits: number;
  passes: number;
  findings: Finding[];
  enqueued: number;
  skippedByBlacklist: Map<string, number>;
  stoppedEarly: boolean;
  /** Channel name -> work still outstanding. All zero means the crawl is done. */
  pendingByChannel: Record<string, number>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs every channel to a fixpoint: keep making passes until a whole pass
 * produces no visits. Because each channel recomputes its work each pass,
 * one channel's discoveries become another's work on the next pass.
 *
 * Termination is the completeness claim — when this returns with every
 * pendingByChannel at zero and stoppedEarly false, no channel can see anything
 * it has not already processed.
 */
export async function drive(channels: Channel[], options: DriveOptions = {}): Promise<DriveSummary> {
  const frontier = options.frontier ?? fileFrontier;
  const maxVisits = options.maxVisits ?? MAX_VISITS;
  const delayMs = options.delayMs ?? REQUEST_DELAY_MS;
  const log =
    options.log ??
    ((message: string): void => {
      console.log(message);
    });

  const known = new Set((await frontier.read()).map((r) => r.url));
  const findings: Finding[] = [];
  const skippedByBlacklist = new Map<string, number>();
  let visits = 0;
  let passes = 0;
  let enqueued = 0;
  let stoppedEarly = false;

  for (const channel of channels) await channel.open();

  try {
    for (;;) {
      passes++;
      let progress = 0;

      for (const channel of channels) {
        const selection = await channel.selectWork();
        // Same rule reported every pass, so take the largest figure rather than
        // summing, which would multiply one prune by the number of passes.
        for (const [name, count] of selection.skipped ?? []) {
          skippedByBlacklist.set(name, Math.max(skippedByBlacklist.get(name) ?? 0, count));
        }

        for (const item of selection.work) {
          if (visits >= maxVisits) {
            stoppedEarly = true;
            break;
          }

          const result = await channel.visit(item);
          visits++;
          progress++;

          const fresh: FrontierRecord[] = [];
          for (const found of result.discovered) {
            if (known.has(found.url) || !shouldEnqueue(found.url)) continue;
            known.add(found.url);
            fresh.push({
              url: found.url,
              depth: item.depth + 1,
              referrer: item.url,
              discoveredBy: `${channel.name}:${found.via}`,
            });
          }
          if (fresh.length > 0) {
            await frontier.add(fresh);
            enqueued += fresh.length;
          }

          // Only now is the visit recorded as complete. See ChannelResult.commit.
          await result.commit?.();
          findings.push(...result.findings);

          options.onVisit?.(channel.name, item, result);
          if (delayMs > 0) await sleep(delayMs);
        }

        if (stoppedEarly) break;
      }

      if (stoppedEarly || progress === 0) break;
    }
  } finally {
    for (const channel of channels) await channel.close();
  }

  const pendingByChannel: Record<string, number> = {};
  for (const channel of channels) {
    pendingByChannel[channel.name] = (await channel.selectWork()).work.length;
  }

  for (const line of formatSkipReport(skippedByBlacklist)) log(line);

  return {
    visits,
    passes,
    findings,
    enqueued,
    skippedByBlacklist,
    stoppedEarly,
    pendingByChannel,
  };
}
