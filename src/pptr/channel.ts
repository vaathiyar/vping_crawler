import type { Browser } from 'puppeteer';
import type { Channel, ChannelResult, WorkItem, WorkSelection } from '../core/channel';
import { extract } from '../core/extract';
import { readFetchLog } from '../fetch/store';
import { launchBrowser } from './browser';
import { selectRenderWork } from './queue';
import { renderPage } from './render';
import {
  appendRenderRecord,
  readRenderLog,
  shotPathFor,
  writeRenderArtifacts,
  type RenderRecord,
} from './store';

/**
 * Channel B. Drives a real browser and reports what only a browser can see:
 * JS-injected links, onclick navigation, shadow DOM, XHR/fetch traffic, and
 * console output.
 *
 * Deliberately does not capture response bodies — byte capture belongs to the
 * fetch channel, exclusively. That is what keeps the two channels from producing
 * near-duplicate datasets, and it is why extract() below is handed only rendered
 * artefacts.
 */
export function createPptrChannel(): Channel {
  let browser: Browser | null = null;

  return {
    name: 'pptr',

    async open(): Promise<void> {
      browser = await launchBrowser();
    },

    async close(): Promise<void> {
      await browser?.close();
      browser = null;
    },

    async selectWork(): Promise<WorkSelection> {
      const [fetched, rendered] = await Promise.all([readFetchLog(), readRenderLog()]);
      return selectRenderWork(fetched, rendered);
    },

    async visit(item: WorkItem): Promise<ChannelResult> {
      if (!browser) throw new Error('pptr channel visited before open()');

      const base = {
        url: item.url,
        depth: item.depth,
        referrer: item.referrer,
        discoveredBy: item.discoveredBy,
        renderedAt: new Date().toISOString(),
      };

      try {
        const screenshotPath = await shotPathFor(item.url);
        const outcome = await renderPage(browser, item.url, { screenshotPath });
        const artifacts = await writeRenderArtifacts(item.url, {
          html: outcome.domHtml,
          text: outcome.domText,
          consoleText: outcome.consoleText,
          storageText: outcome.storageText,
          interactionText: outcome.interactionText,
        });

        const record: RenderRecord = {
          ...base,
          finalUrl: outcome.finalUrl,
          status: outcome.status,
          title: outcome.title,
          domHtmlFile: artifacts.htmlFile,
          domTextFile: artifacts.textFile,
          consoleFile: artifacts.consoleFile,
          storageFile: artifacts.storageFile,
          interactionFile: artifacts.interactionFile,
          screenshotFile: screenshotPath.split('/').pop() ?? null,
          domLinkCount: outcome.domLinkCount,
          networkUrlCount: outcome.networkUrlCount,
          consoleLines: outcome.consoleLines,
          clicksTried: outcome.clicksTried,
          durationMs: outcome.durationMs,
        };

        const findings = extract({
          url: item.url,
          contentType: 'text/html',
          domText: outcome.domText,
          domHtml: outcome.domHtml,
          consoleText: outcome.consoleText,
          storageText: outcome.storageText,
          interactionText: outcome.interactionText,
        });

        return {
          findings,
          discovered: outcome.discovered,
          note:
            `${String(outcome.status ?? '?')} "${outcome.title}" ` +
            `dom=${String(outcome.domLinkCount)} net=${String(outcome.networkUrlCount)} ` +
            `clicks=${String(outcome.clicksTried)} ${String(outcome.durationMs)}ms`,
          commit: () => appendRenderRecord(record),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const record: RenderRecord = {
          ...base,
          finalUrl: item.url,
          status: null,
          title: '',
          domHtmlFile: null,
          domTextFile: null,
          consoleFile: null,
          storageFile: null,
          interactionFile: null,
          screenshotFile: null,
          domLinkCount: 0,
          networkUrlCount: 0,
          consoleLines: 0,
          clicksTried: 0,
          durationMs: 0,
          error: message,
        };
        return {
          findings: [],
          discovered: [],
          note: `ERR ${message}`,
          commit: () => appendRenderRecord(record),
        };
      }
    },
  };
}
