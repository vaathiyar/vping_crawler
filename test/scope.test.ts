import { describe, expect, it } from 'vitest';
import { blacklistRuleFor, capByRule, inScope, shouldEnqueue } from '../src/core/scope';

const H = 'http://54.214.7.161';
const page = (n: number): { url: string } => ({ url: `${H}/report/?page=${String(n)}` });

describe('inScope', () => {
  it('accepts the sandbox host', () => {
    expect(inScope(`${H}/anything`)).toBe(true);
  });

  it('rejects every other host — this is the credential boundary', () => {
    expect(inScope('http://evil.example.com/')).toBe(false);
    expect(inScope('http://54.214.7.162/')).toBe(false);
  });

  it('rejects non-HTTP schemes', () => {
    expect(inScope('file:///etc/passwd')).toBe(false);
  });
});

describe('blacklist', () => {
  it('recognises the infinite paginator', () => {
    expect(blacklistRuleFor(`${H}/report/?page=3398`)?.name).toBe('infinite-paginator');
  });

  it('leaves ordinary URLs alone', () => {
    expect(blacklistRuleFor(`${H}/report/`)).toBeUndefined();
    expect(blacklistRuleFor(`${H}/about.html`)).toBeUndefined();
  });

  it('never enqueues a trapped shape, however deep the crawl gets', () => {
    expect(shouldEnqueue(`${H}/report/?page=1`)).toBe(false);
    expect(shouldEnqueue(`${H}/report/?page=99999`)).toBe(false);
  });

  it('still enqueues normal in-scope URLs', () => {
    expect(shouldEnqueue(`${H}/about.html`)).toBe(true);
  });
});

describe('capByRule', () => {
  const trapped = Array.from({ length: 20 }, (_, i) => page(i + 1));

  it('keeps only the configured sample count', () => {
    const { kept } = capByRule(trapped);
    expect(kept).toHaveLength(5);
  });

  it('keeps the numerically lowest pages, not the lexically lowest', () => {
    const { kept } = capByRule(trapped);
    expect(kept.map((k) => k.url)).toEqual([1, 2, 3, 4, 5].map((n) => page(n).url));
  });

  it('reports what it pruned instead of dropping it silently', () => {
    const { skipped } = capByRule(trapped);
    expect(skipped.get('infinite-paginator')).toBe(15);
  });

  it('is independent of arrival order, so resume behaves like an uninterrupted run', () => {
    const shuffled = [...trapped].reverse();
    expect(capByRule(shuffled).kept).toEqual(capByRule(trapped).kept);
  });

  it('passes through everything that matches no rule', () => {
    const normal = [{ url: `${H}/a` }, { url: `${H}/b` }];
    const { kept, skipped } = capByRule(normal);
    expect(kept).toEqual(normal);
    expect(skipped.size).toBe(0);
  });
});
