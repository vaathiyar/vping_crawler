import puppeteer, { type Browser } from 'puppeteer';

/**
 * CHROME_PATH lets local runs reuse an already-installed Chromium and skip
 * Puppeteer's ~170 MB download. Left unset — as it will be for a reviewer
 * cloning the repo — Puppeteer uses the browser it bundles, so `pnpm install`
 * is still all that is needed.
 */
export function launchBrowser(): Promise<Browser> {
  const executablePath = process.env.CHROME_PATH;
  return puppeteer.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      // WSL and container sandboxes reject Chrome's default sandbox; /dev/shm is
      // typically too small there for the shared-memory renderer.
      '--no-sandbox',
      '--disable-dev-shm-usage',
      // Chrome for Testing — the build Puppeteer ships — enables HTTPS-First
      // Mode by default, which aborts navigations to plain-HTTP remote hosts
      // with net::ERR_BLOCKED_BY_CLIENT before any request is made. The target
      // is HTTP-only on a bare IP, so every page load fails without this.
      // Documented at https://pptr.dev/troubleshooting (crbug.com/378022921).
      // Local hosts are exempt, which is why localhost testing hides the issue.
      '--disable-features=HttpsFirstBalancedModeAutoEnable',
    ],
  });
}
