import { FRONTIER_LOG } from './config';
import { appendJsonlMany, readJsonl } from './jsonl';

export interface FrontierRecord {
  url: string;
  depth: number;
  referrer: string | null;
  discoveredBy: string;
}

/**
 * The frontier is shared by every channel — that is the whole point. The byte
 * sweep finds a srcset URL whose page has JS-injected links, so the browser has
 * to render it, and the browser's discoveries feed back to the byte channel.
 * Separate per-channel frontiers would cap discovery at one alternation.
 *
 * Expressed as a port so the driver can be tested without touching disk.
 */
export interface FrontierStore {
  read(): Promise<FrontierRecord[]>;
  add(rows: FrontierRecord[]): Promise<void>;
}

export const fileFrontier: FrontierStore = {
  read: () => readJsonl<FrontierRecord>(FRONTIER_LOG),
  add: (rows) => appendJsonlMany(FRONTIER_LOG, rows),
};

export function inMemoryFrontier(seed: FrontierRecord[] = []): FrontierStore {
  const rows: FrontierRecord[] = [...seed];
  return {
    read: () => Promise.resolve([...rows]),
    add: (added) => {
      rows.push(...added);
      return Promise.resolve();
    },
  };
}
