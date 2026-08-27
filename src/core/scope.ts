import { BLACKLIST, SCOPE_HOSTS, type BlacklistRule } from './config';
import { compareUrlsNaturally, isCrawlableScheme } from './url';

/**
 * Crawl *policy* — "should I visit this?" Kept apart from url.ts, which answers
 * the identity question, because these two change for different reasons.
 *
 * Both functions below are pure. Nothing here counts across runs, so a resumed
 * crawl makes exactly the same decisions as an uninterrupted one.
 */

/**
 * The security boundary, not just a crawl limit. A blanket Authorization header
 * would ship the sandbox credentials to any third-party host the site happens
 * to reference.
 */
export function inScope(url: string): boolean {
  try {
    const u = new URL(url);
    return isCrawlableScheme(u.protocol) && SCOPE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function blacklistRuleFor(
  url: string,
  rules: BlacklistRule[] = BLACKLIST,
): BlacklistRule | undefined {
  return rules.find((rule) => rule.match.test(url));
}

/**
 * Enqueue-time policy: in scope, and not part of a known trap.
 *
 * Blacklisted shapes are never added to the frontier at all. The samples we
 * keep come from URLs already recorded by earlier runs, which capByRule selects
 * from — so nothing is lost by refusing to grow the frontier further.
 */
export function shouldEnqueue(url: string, rules: BlacklistRule[] = BLACKLIST): boolean {
  return inScope(url) && blacklistRuleFor(url, rules) === undefined;
}

export interface CapResult<T> {
  kept: T[];
  /** Rule name -> how many URLs it pruned. Reported, never silent. */
  skipped: Map<string, number>;
}

/**
 * Work-selection policy: keep at most `keepFirst` URLs per blacklist rule.
 *
 * A pure function of the input set — matching URLs are sorted naturally and the
 * first N kept — so it is deterministic regardless of arrival order or how many
 * times the crawl was interrupted. That is what lets the already-recorded 3,400
 * paginator pages be filtered out of a work queue without editing any log.
 */
export function capByRule<T extends { url: string }>(
  items: T[],
  rules: BlacklistRule[] = BLACKLIST,
): CapResult<T> {
  const matched = new Map<string, T[]>();
  const kept: T[] = [];

  for (const item of items) {
    const rule = blacklistRuleFor(item.url, rules);
    if (!rule) {
      kept.push(item);
      continue;
    }
    const bucket = matched.get(rule.name);
    if (bucket) bucket.push(item);
    else matched.set(rule.name, [item]);
  }

  const skipped = new Map<string, number>();
  for (const [name, bucket] of matched) {
    const rule = rules.find((r) => r.name === name);
    const limit = rule?.keepFirst ?? 0;
    bucket.sort((a, b) => compareUrlsNaturally(a.url, b.url));
    kept.push(...bucket.slice(0, limit));
    if (bucket.length > limit) skipped.set(name, bucket.length - limit);
  }

  return { kept, skipped };
}

export function formatSkipReport(skipped: Map<string, number>): string[] {
  return [...skipped].map(
    ([name, count]) =>
      `blacklist '${name}': kept ${String(BLACKLIST.find((r) => r.name === name)?.keepFirst ?? 0)}, skipped ${String(count)}`,
  );
}
