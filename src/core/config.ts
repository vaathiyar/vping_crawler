import { Buffer } from 'node:buffer';

// Node 20.12+ built-in; no dotenv dependency. A missing .env is fine — the vars
// may already be exported, and the pure modules must import without it.
try {
  process.loadEnvFile('.env');
} catch {
  /* optional */
}

export const BASE_URL = 'http://54.214.7.161/';

/** The only hosts we will fetch. Credentials are never sent anywhere else. */
export const SCOPE_HOSTS = new Set(['54.214.7.161']);

/**
 * Both channels must present identical request headers. If the server varies
 * its response by User-Agent or Accept, mismatched headers would turn the
 * bytes-vs-browser diff — our completeness signal — into noise. pptr/browser.ts
 * pins Puppeteer to this same UA.
 */
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8';
export const ACCEPT_LANGUAGE = 'en-US,en;q=0.9';

// --- Layout: out/ mirrors src/ ---------------------------------------------
export const OUT_DIR = 'out';
export const FRONTIER_LOG = `${OUT_DIR}/frontier.jsonl`;
export const FINDINGS_LOG = `${OUT_DIR}/findings.jsonl`;

export const FETCH_DIR = `${OUT_DIR}/fetch`;
export const FETCH_LOG = `${FETCH_DIR}/crawl.jsonl`;
export const CACHE_DIR = `${FETCH_DIR}/cache`;

export const PPTR_DIR = `${OUT_DIR}/pptr`;
export const RENDER_LOG = `${PPTR_DIR}/render.jsonl`;
export const DOM_DIR = `${PPTR_DIR}/dom`;
export const SHOTS_DIR = `${PPTR_DIR}/shots`;

// --- Limits ----------------------------------------------------------------
/**
 * Circuit breaker per pass, not a correctness knob. There is deliberately no
 * depth cap: the task guarantees everything is reachable from the homepage, so
 * a depth limit would be a silent way to fail the completeness claim. Traps are
 * handled by BLACKLIST below, which prunes locally instead of stopping globally.
 */
export const MAX_VISITS = Number(process.env.MAX_VISITS ?? 2000);
export const REQUEST_DELAY_MS = Number(process.env.REQUEST_DELAY_MS ?? 150);
export const REQUEST_TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS ?? 20_000);
export const MAX_REDIRECTS = 5;

/**
 * How many elements the browser channel clicks per page. The brief says a real
 * browser "can click its way to every page on the site", so clicking is part of
 * discovery rather than a nicety — but every click costs a settle delay, so it
 * is bounded. Set to 0 to skip the interaction pass entirely.
 */
export const MAX_CLICKS_PER_PAGE = Number(process.env.MAX_CLICKS_PER_PAGE ?? 10);
export const CLICK_SETTLE_MS = Number(process.env.CLICK_SETTLE_MS ?? 250);

// --- Trap handling ---------------------------------------------------------
export interface BlacklistRule {
  /** Shows up in the skip report, so make it descriptive. */
  name: string;
  match: RegExp;
  /** How many matching URLs to keep as samples. The rest are pruned. */
  keepFirst: number;
}

/**
 * /report/?page=N links to ?page=N+1 without end, so every URL is distinct and
 * URL dedup never fires — the classic infinite-paginator crawler trap. Observed
 * running past depth 3,398 with no new passwords.
 *
 * Pruned rather than depth-capped: a depth cap would stop the whole crawl and
 * strand legitimate URLs still queued. This prunes one shape and lets the rest
 * of the frontier drain.
 */
export const BLACKLIST: BlacklistRule[] = [
  { name: 'infinite-paginator', match: /\/report\/\?page=\d+$/, keepFirst: 5 },
];

// --- Credentials -----------------------------------------------------------
/** Resolved lazily so tests can import the pure modules without credentials. */
export function getCredentials(): { username: string; password: string } {
  const username = process.env.CRAWL_USERNAME;
  const password = process.env.CRAWL_PASSWORD;
  if (!username || !password) {
    throw new Error('CRAWL_USERNAME and CRAWL_PASSWORD must be set — see .env.example');
  }
  return { username, password };
}

export function getAuthHeader(): string {
  const { username, password } = getCredentials();
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}
