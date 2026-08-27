import type { Browser, Page } from 'puppeteer';
import {
  ACCEPT_LANGUAGE,
  CLICK_SETTLE_MS,
  MAX_CLICKS_PER_PAGE,
  REQUEST_TIMEOUT_MS,
  USER_AGENT,
  getCredentials,
} from '../core/config';
import { inScope } from '../core/scope';
import { resolveUrl } from '../core/url';

export interface RenderOutcome {
  finalUrl: string;
  status: number | null;
  title: string;
  domHtml: string;
  domText: string;
  consoleText: string;
  storageText: string;
  interactionText: string;
  discovered: Array<{ url: string; via: string }>;
  domLinkCount: number;
  networkUrlCount: number;
  consoleLines: number;
  clicksTried: number;
  durationMs: number;
}

interface RawHarvest {
  html: string;
  text: string;
  attrUrls: string[];
  onclickText: string[];
  storage: string;
}

/**
 * Runs inside the page. Walks the live DOM *and* every open shadow root, and
 * reads browser-only state: JS-written cookies plus both storage APIs, none of
 * which has any byte representation the fetch channel could ever see.
 */
function harvestFromPage(): RawHarvest {
  const attrs = ['href', 'src', 'action', 'data-href', 'data-src', 'data-url', 'formaction', 'poster'];
  const urls = new Set<string>();
  const onclicks: string[] = [];
  const shadowText: string[] = [];

  const walk = (root: Document | ShadowRoot): void => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      for (const attr of attrs) {
        const value = el.getAttribute(attr);
        if (value) urls.add(value);
      }
      const onclick = el.getAttribute('onclick');
      if (onclick) onclicks.push(onclick);

      const shadow = (el as Element & { shadowRoot: ShadowRoot | null }).shadowRoot;
      if (shadow) {
        shadowText.push(shadow.textContent ?? '');
        walk(shadow);
      }
    }
  };
  walk(document);

  const dumpStore = (store: Storage | null, label: string): string => {
    if (!store) return '';
    const lines: string[] = [];
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key !== null) lines.push(`${label}.${key} = ${store.getItem(key) ?? ''}`);
      }
    } catch {
      /* storage can be blocked by policy */
    }
    return lines.join('\n');
  };

  let storage = '';
  try {
    storage = [
      `document.cookie = ${document.cookie}`,
      dumpStore(window.localStorage, 'localStorage'),
      dumpStore(window.sessionStorage, 'sessionStorage'),
    ]
      .filter(Boolean)
      .join('\n');
  } catch {
    /* ignore */
  }

  const bodyText = document.body instanceof HTMLElement ? document.body.innerText : '';
  return {
    html: document.documentElement.outerHTML,
    text: [bodyText, ...shadowText].filter(Boolean).join('\n'),
    attrUrls: [...urls],
    onclickText: onclicks,
    storage,
  };
}

const CLICKABLE =
  'button, [onclick], [role="button"], [role="link"], summary, [aria-expanded], a[href^="javascript:"]';

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The brief says a real browser "can click its way to every page on the site",
 * so clicking is discovery, not decoration. Navigation triggered from a JS
 * handler — rather than an href — is reachable no other way.
 *
 * Defensive throughout: elements go stale as the DOM mutates, clicks can open
 * dialogs or downloads, and a click may navigate away mid-loop. Every failure is
 * swallowed per element; one uncooperative button must not lose the page.
 */
async function interactionPass(
  page: Page,
  homeUrl: string,
): Promise<{ urls: Map<string, string>; text: string[]; tried: number }> {
  const urls = new Map<string, string>();
  const text: string[] = [];
  let tried = 0;

  if (MAX_CLICKS_PER_PAGE <= 0) return { urls, text, tried };

  let total = 0;
  try {
    total = await page.$$eval(CLICKABLE, (els) => els.length);
  } catch {
    return { urls, text, tried };
  }

  const limit = Math.min(total, MAX_CLICKS_PER_PAGE);
  for (let index = 0; index < limit; index++) {
    try {
      // Re-query every iteration: a previous click may have replaced the DOM.
      const handles = await page.$$(CLICKABLE);
      const element = handles[index];
      if (!element) break;

      tried++;
      const before = page.url();
      await element.click({ delay: 10 });
      await settle(CLICK_SETTLE_MS);
      const after = page.url();

      if (after !== before) {
        // A handler navigated us. Record it, then return to keep clicking here.
        urls.set(after, 'click-nav');
        await page.goto(before, { waitUntil: 'networkidle2', timeout: REQUEST_TIMEOUT_MS });
        await settle(CLICK_SETTLE_MS);
      } else {
        // Same URL, but the DOM may have revealed content or links.
        const raw = await page.evaluate(harvestFromPage);
        text.push(raw.text);
        for (const candidate of raw.attrUrls) urls.set(candidate, 'click-dom');
      }
    } catch {
      /* stale handle, not clickable, dialog, download — skip this element */
    }
  }

  // Leave the page where we found it so the caller's harvest is consistent.
  if (page.url() !== homeUrl) {
    try {
      await page.goto(homeUrl, { waitUntil: 'networkidle2', timeout: REQUEST_TIMEOUT_MS });
    } catch {
      /* best effort */
    }
  }

  return { urls, text, tried };
}

export async function renderPage(
  browser: Browser,
  url: string,
  options: { screenshotPath?: string } = {},
): Promise<RenderOutcome> {
  const started = Date.now();
  const page = await browser.newPage();
  const networkUrls = new Set<string>();
  const consoleLines: string[] = [];

  try {
    const { username, password } = getCredentials();
    // Puppeteer's own auth path. Deliberately NOT the CDP Fetch domain: the two
    // claim the same domain and conflict, which is why byte capture lives in the
    // fetch channel instead of here.
    await page.authenticate({ username, password });

    // Pinned to the same constants the fetch channel sends. If the server varied
    // content by client, mismatched headers would turn the bytes-vs-browser diff
    // into noise — and that diff is the completeness signal.
    await page.setUserAgent(USER_AGENT);
    await page.setExtraHTTPHeaders({ 'Accept-Language': ACCEPT_LANGUAGE });
    await page.setViewport({ width: 1280, height: 900 });

    // tsx compiles via esbuild with keepNames, which wraps functions in a
    // __name() helper. page.evaluate() serialises the *compiled* source into the
    // browser, where that helper does not exist, so every harvest would die with
    // "__name is not defined". Injected as a raw string so esbuild cannot
    // instrument the shim itself.
    await page.evaluateOnNewDocument('globalThis.__name = globalThis.__name || ((fn) => fn);');

    // A click can open a confirm() that would otherwise hang the pass forever.
    page.on('dialog', (dialog) => {
      consoleLines.push(`dialog(${dialog.type()}): ${dialog.message()}`);
      void dialog.dismiss().catch(() => undefined);
    });
    page.on('request', (request) => networkUrls.add(request.url()));
    // A password logged to the console exists nowhere in the response bytes.
    page.on('console', (message) => consoleLines.push(`${message.type()}: ${message.text()}`));

    const response = await page.goto(url, {
      // domcontentloaded fires before JS has injected anything.
      waitUntil: 'networkidle2',
      timeout: REQUEST_TIMEOUT_MS,
    });
    await settle(300);

    const raw = await page.evaluate(harvestFromPage);
    const title = await page.title();
    const finalUrl = page.url();

    if (options.screenshotPath) {
      await page.screenshot({ path: options.screenshotPath, fullPage: true });
    }

    const interaction = await interactionPass(page, finalUrl);

    const discovered = new Map<string, string>();
    const add = (candidate: string | undefined, via: string): void => {
      if (!candidate) return;
      const resolved = resolveUrl(candidate, finalUrl);
      if (!resolved || !inScope(resolved)) return;
      if (!discovered.has(resolved)) discovered.set(resolved, via);
    };

    for (const candidate of raw.attrUrls) add(candidate, 'dom');
    // Navigation hidden in a handler attribute rather than an href.
    for (const handler of raw.onclickText) {
      for (const m of handler.matchAll(/['"]([^'"]+)['"]/g)) add(m[1], 'onclick');
    }
    // Everything the browser actually requested, including XHR/fetch responses.
    for (const requested of networkUrls) add(requested, 'network');
    // Anything only a real click revealed.
    for (const [candidate, via] of interaction.urls) add(candidate, via);

    return {
      finalUrl,
      status: response?.status() ?? null,
      title,
      domHtml: raw.html,
      domText: raw.text,
      consoleText: consoleLines.join('\n'),
      storageText: raw.storage,
      interactionText: interaction.text.join('\n'),
      discovered: [...discovered].map(([u, via]) => ({ url: u, via })),
      domLinkCount: raw.attrUrls.length,
      networkUrlCount: networkUrls.size,
      consoleLines: consoleLines.length,
      clicksTried: interaction.tried,
      durationMs: Date.now() - started,
    };
  } finally {
    await page.close();
  }
}
