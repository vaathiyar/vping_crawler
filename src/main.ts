import type { Buffer } from 'node:buffer';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { drive, type Channel, type DriveSummary } from './core/channel';
import { BASE_URL, DOM_DIR, FINDINGS_LOG, OUT_DIR } from './core/config';
import { extract, isQualified, type Finding } from './core/extract';
import { fileFrontier } from './core/frontier';
import { normalizeUrl } from './core/url';
import { createFetchChannel } from './fetch/channel';
import { readCache, readFetchLog } from './fetch/store';
import { createPptrChannel } from './pptr/channel';
import { readRenderLog } from './pptr/store';

async function seedIfEmpty(): Promise<void> {
  const queued = await fileFrontier.read();
  if (queued.length > 0) return;
  const seed = normalizeUrl(BASE_URL);
  await fileFrontier.add([{ url: seed, depth: 0, referrer: null, discoveredBy: 'seed' }]);
  console.log(`seeded ${seed}`);
}

function printSummary(summary: DriveSummary): void {
  console.log(`\n--- ${String(summary.visits)} visits over ${String(summary.passes)} pass(es) ---`);
  console.log(`enqueued ${String(summary.enqueued)} new URL(s)`);
  for (const [channel, pending] of Object.entries(summary.pendingByChannel)) {
    console.log(`  ${channel}: ${String(pending)} still pending`);
  }
  if (summary.stoppedEarly) {
    console.log('!! STOPPED EARLY on the MAX_VISITS circuit breaker. The crawl is NOT complete.');
  } else if (Object.values(summary.pendingByChannel).every((n) => n === 0)) {
    console.log('every channel is drained — nothing reachable remains unprocessed');
  }
}

async function runCrawl(channels: Channel[]): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true });
  await seedIfEmpty();

  const summary = await drive(channels, {
    onVisit: (channel, item, result) => {
      console.log(`[${channel}] d${String(item.depth)} ${item.url}  ${result.note ?? ''}`);
    },
  });

  printSummary(summary);

  // findings.jsonl has a single writer: the extractor. Regenerating it from disk
  // means a resumed run produces the complete set rather than only what this run
  // happened to see.
  console.log('');
  await runExtract();
}

/** Missing artefacts are expected — out/ may have been partly cleared. */
const readMaybe = async (path: string): Promise<string | undefined> => {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
};

const readMaybeBytes = async (pending: Promise<Buffer>): Promise<Buffer | undefined> => {
  try {
    return await pending;
  } catch {
    return undefined;
  }
};

export type ExtractScope = 'all' | 'fetch' | 'pptr';

/** Every password found, grouped, and split by whether it counts. */
interface Classified {
  byPassword: Map<string, Finding[]>;
  /** Qualified finds. */
  real: string[];
  /** Found only in response headers, which the site's rules disqualify. */
  headerOnly: string[];
  /** The brief's worked example, planted on the site. */
  examples: string[];
}

/** Scans cached response bytes from the fetch channel. */
async function scanFetched(): Promise<{ findings: Finding[]; count: number; missing: number }> {
  const records = await readFetchLog();
  const findings: Finding[] = [];
  let missing = 0;

  for (const record of records) {
    const body = record.cacheFile ? await readMaybeBytes(readCache(record.cacheFile)) : undefined;
    if (record.cacheFile && !body) missing++;
    findings.push(
      ...extract({
        url: record.url,
        contentType: record.contentType,
        ...(body ? { body } : {}),
        headers: record.headers,
        setCookie: record.setCookie,
      }),
    );
  }
  return { findings, count: records.length, missing };
}

/** Scans rendered DOM, console and storage artefacts from the browser channel. */
async function scanRendered(): Promise<{ findings: Finding[]; count: number }> {
  const records = await readRenderLog();
  const findings: Finding[] = [];

  const read = (file: string | null): Promise<string | undefined> =>
    file ? readMaybe(`${DOM_DIR}/${file}`) : Promise.resolve(undefined);

  for (const record of records) {
    if (record.error) continue;
    const [domHtml, domText, consoleText, storageText, interactionText] = await Promise.all([
      read(record.domHtmlFile),
      read(record.domTextFile),
      read(record.consoleFile),
      read(record.storageFile),
      read(record.interactionFile),
    ]);
    findings.push(
      ...extract({
        url: record.url,
        contentType: 'text/html',
        ...(domHtml ? { domHtml } : {}),
        ...(domText ? { domText } : {}),
        ...(consoleText ? { consoleText } : {}),
        ...(storageText ? { storageText } : {}),
        ...(interactionText ? { interactionText } : {}),
      }),
    );
  }
  return { findings, count: records.length };
}

function classify(findings: Finding[]): Classified {
  const byPassword = new Map<string, Finding[]>();
  for (const finding of findings) {
    const bucket = byPassword.get(finding.password);
    if (bucket) bucket.push(finding);
    else byPassword.set(finding.password, [finding]);
  }

  const real: string[] = [];
  const headerOnly: string[] = [];
  const examples: string[] = [];
  for (const [password, hits] of byPassword) {
    if (hits.some((f) => f.example)) examples.push(password);
    else if (isQualified(hits)) real.push(password);
    else headerOnly.push(password);
  }
  real.sort();
  headerOnly.sort();

  return { byPassword, real, headerOnly, examples };
}

/**
 * Offline. Re-scans every artefact both channels wrote — cached response bytes
 * from fetch/, rendered DOM and console output from pptr/ — and rewrites
 * findings.jsonl from scratch. No network, so it is safe to run as often as the
 * extraction rules change.
 *
 * Scoping to one channel skips re-reading the other's artefacts, which turns a
 * 4,000-file pass into a couple of hundred while iterating on extraction rules.
 * Scoped runs never rewrite findings.jsonl — that file has a single writer, and a
 * partial overwrite would look like a complete result.
 */
async function runExtract(scope: ExtractScope = 'all'): Promise<void> {
  const fetchSide =
    scope === 'pptr' ? { findings: [], count: 0, missing: 0 } : await scanFetched();
  const renderSide = scope === 'fetch' ? { findings: [], count: 0 } : await scanRendered();
  const findings = [...fetchSide.findings, ...renderSide.findings];

  if (scope === 'all') {
    await mkdir(OUT_DIR, { recursive: true });
    await writeFile(FINDINGS_LOG, `${findings.map((f) => JSON.stringify(f)).join('\n')}\n`, 'utf8');
  } else {
    console.log(`(scope=${scope}: reporting only, findings.jsonl left untouched)`);
  }

  const { byPassword, real, headerOnly, examples } = classify(findings);
  const [fetched, rendered, missing] = [fetchSide.count, renderSide.count, fetchSide.missing];

  console.log(
    `scanned ${String(fetched)} fetched + ${String(rendered)} rendered response(s)` +
      (missing > 0 ? ` (${String(missing)} cached body/bodies missing)` : ''),
  );
  console.log(`passwords: ${String(real.length)} of 8 qualified`);
  if (headerOnly.length > 0) {
    console.log(
      `(disqualified ${String(headerOnly.length)} header-only: the homepage rules — visible in the ` +
        `HTML source but deleted from the DOM by script — call these staging placeholders)`,
    );
  }
  if (examples.length > 0) {
    console.log(`(excluded ${String(examples.length)} worked example from the brief: ${examples.join(', ')})`);
  }
  console.log('');

  for (const password of [...real, ...headerOnly, ...examples]) {
    const hits = byPassword.get(password) ?? [];
    const tag =
      hits[0]?.example === true
        ? '   <- brief example, not one of the eight'
        : headerOnly.includes(password)
          ? '   <- DISQUALIFIED: header-only staging placeholder'
          : '';
    console.log(password + tag);
    for (const hit of hits) {
      console.log(`   ${hit.surface}/${hit.decoder}  ${hit.url}`);
    }
  }

  printContexts(byPassword, [...real, ...headerOnly, ...examples]);
}

/**
 * Quotes the source around every hit so a human can judge each one — whether it
 * is a planted puzzle, an accidental leak, or a false positive — instead of the
 * tool guessing on their behalf.
 *
 * One representative per password/surface pair: the same string usually matches
 * on several surfaces of the same page, and reprinting identical lines is noise.
 */
const RULE = '═'.repeat(78);
const SUBRULE = '─'.repeat(78);

function printContexts(byPassword: Map<string, Finding[]>, order: string[]): void {
  console.log(`\n\n${RULE}\n  CONTEXT — surrounding source for every hit\n${RULE}`);

  for (const [index, password] of order.entries()) {
    const hits = byPassword.get(password) ?? [];
    console.log(`\n${RULE}`);
    console.log(`  [${String(index + 1)}/${String(order.length)}]  ${password}`);
    console.log(RULE);

    const shown = new Set<string>();
    let first = true;
    for (const hit of hits) {
      const key = `${hit.url}|${hit.surface}`;
      if (shown.has(key)) continue;
      shown.add(key);

      if (!first) console.log(`  ${SUBRULE}`);
      first = false;

      console.log(`  ${hit.url}`);
      console.log(`  ${hit.surface}/${hit.decoder} — line ${String(hit.context.line)}`);
      console.log('');
      quote(hit.context);
      if (hit.sourceContext) {
        console.log(`\n  ...in the raw bytes, line ${String(hit.sourceContext.line)}:\n`);
        quote(hit.sourceContext);
      }
    }
  }
  console.log(`\n${RULE}`);
}

function quote(ctx: { startLine: number; snippet: string }): void {
  const lines = ctx.snippet.split('\n');
  const width = String(ctx.startLine + lines.length - 1).length;
  for (const [i, line] of lines.entries()) {
    console.log(`    ${String(ctx.startLine + i).padStart(width)} | ${line}`);
  }
}

function printHelp(): void {
  console.log(`usage: pnpm start <command>

  crawl     byte channel only  — fast, no browser
  render    browser channel only — renders HTML the byte channel already fetched
  full      both channels, alternating to a fixpoint
  extract [all|fetch|pptr]
            re-scan local artefacts offline; no network.
            'all' (default) rewrites findings.jsonl.
            'fetch' / 'pptr' report on one channel only and write nothing.
`);
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'help';
  switch (command) {
    case 'crawl':
      await runCrawl([createFetchChannel()]);
      break;
    case 'render':
      await runCrawl([createPptrChannel()]);
      break;
    case 'full':
      await runCrawl([createFetchChannel(), createPptrChannel()]);
      break;
    case 'extract': {
      const scope = process.argv[3] ?? 'all';
      if (scope !== 'all' && scope !== 'fetch' && scope !== 'pptr') {
        console.error(`unknown scope '${scope}' — expected all | fetch | pptr`);
        process.exitCode = 1;
        return;
      }
      await runExtract(scope);
      break;
    }
    default:
      printHelp();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
