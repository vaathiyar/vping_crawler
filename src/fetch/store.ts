import type { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { CACHE_DIR, FETCH_LOG } from '../core/config';
import { appendJsonl, readJsonl } from '../core/jsonl';
import { safeFileNameFor } from '../core/naming';

export interface FetchRecord {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  size: number;
  depth: number;
  referrer: string | null;
  discoveredBy: string;
  bodyHash: string;
  /** Filename only, relative to CACHE_DIR — keeps the log portable if out/ moves. */
  cacheFile: string | null;
  redirectChain: Array<{ status: number; location: string; bodySize: number }>;
  headers: Record<string, string>;
  setCookie: string[];
  fetchedAt: string;
  error?: string;
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * Cache files are keyed by sanitised URL rather than by content hash, because
 * you need to `ls` and `grep` this directory by hand while exploring the site.
 * The body hash still lives in the log, where it earns its keep: soft-404
 * detection, decoy detection, and cross-run change detection.
 *
 * Naming is shared with the browser channel so one URL yields the same stem in
 * every output directory.
 */
export async function writeCache(url: string, bytes: Buffer): Promise<string> {
  const name = safeFileNameFor(url);
  await mkdir(CACHE_DIR, { recursive: true });
  await writeFile(`${CACHE_DIR}/${name}`, bytes);
  return name;
}

/** basename() keeps records written before the out/fetch/ move readable. */
export function readCache(cacheFile: string): Promise<Buffer> {
  return readFile(`${CACHE_DIR}/${basename(cacheFile)}`);
}

export const readFetchLog = (): Promise<FetchRecord[]> => readJsonl<FetchRecord>(FETCH_LOG);
export const appendFetchRecord = (record: FetchRecord): Promise<void> => appendJsonl(FETCH_LOG, record);
