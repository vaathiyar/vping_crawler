import { describe, expect, it } from 'vitest';
import { fetchRaw } from '../src/fetch/http';

/**
 * The scope check runs before the Authorization header is ever constructed, so
 * these assertions make no network calls. This is the security boundary the job
 * posting's "security best practices" bullet is really about: a blanket
 * Authorization header would ship the sandbox credentials to any third-party
 * host the site happens to reference.
 */
describe('fetchRaw scope guard', () => {
  it.each([
    'http://evil.example.com/',
    'https://accounts.google.com/',
    'http://54.214.7.162/lookalike',
  ])('refuses to send credentials to %s', async (url) => {
    await expect(fetchRaw(url)).rejects.toThrow(/out-of-scope/);
  });
});
