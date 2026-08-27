import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Append-only log primitives.
 *
 * Append-only is the reason there is no locking, no temp file, and no atomic
 * rename anywhere in this project: the worst a crash can cost is the last line,
 * instead of the whole file the way a rewritten state.json would.
 */

export async function appendJsonl(file: string, row: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(row)}\n`, 'utf8');
}

export async function appendJsonlMany(file: string, rows: unknown[]): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''), 'utf8');
}

/**
 * A truncated final line is expected rather than exceptional, so bad lines are
 * skipped — but loudly. Silently dropping a record would mean losing crawl
 * state with no way to notice.
 */
export async function readJsonl<T>(file: string): Promise<T[]> {
  if (!existsSync(file)) return [];
  const raw = await readFile(file, 'utf8');
  const rows: T[] = [];
  let malformed = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch {
      malformed++;
    }
  }
  if (malformed > 0) {
    console.warn(`warn: skipped ${String(malformed)} malformed line(s) in ${file}`);
  }
  return rows;
}
