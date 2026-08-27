import { mkdir, writeFile } from 'node:fs/promises';
import { DOM_DIR, RENDER_LOG, SHOTS_DIR } from '../core/config';
import { appendJsonl, readJsonl } from '../core/jsonl';
import { safeFileNameFor } from '../core/naming';

export interface RenderRecord {
  url: string;
  finalUrl: string;
  status: number | null;
  title: string;
  depth: number;
  referrer: string | null;
  discoveredBy: string;
  /** Filenames only, relative to their directories — keeps the log portable. */
  domHtmlFile: string | null;
  domTextFile: string | null;
  consoleFile: string | null;
  storageFile: string | null;
  interactionFile: string | null;
  screenshotFile: string | null;
  /** Counts rather than payloads: artefacts live on disk, the log stays scannable. */
  domLinkCount: number;
  networkUrlCount: number;
  consoleLines: number;
  clicksTried: number;
  renderedAt: string;
  durationMs: number;
  error?: string;
}

export const readRenderLog = (): Promise<RenderRecord[]> => readJsonl<RenderRecord>(RENDER_LOG);
export const appendRenderRecord = (record: RenderRecord): Promise<void> =>
  appendJsonl(RENDER_LOG, record);

export interface RenderArtifacts {
  htmlFile: string;
  textFile: string;
  consoleFile: string | null;
  storageFile: string | null;
  interactionFile: string | null;
}

export interface RenderPayload {
  html: string;
  text: string;
  consoleText: string;
  storageText: string;
  interactionText: string;
}

/**
 * Everything the browser produced goes to disk, not just what we happened to
 * scan during the run. The offline extractor is the single writer of findings
 * and re-reads these, so anything not persisted here would be silently dropped
 * from findings.jsonl on the next extract.
 */
export async function writeRenderArtifacts(
  url: string,
  payload: RenderPayload,
): Promise<RenderArtifacts> {
  const stem = safeFileNameFor(url);
  await mkdir(DOM_DIR, { recursive: true });

  const htmlFile = `${stem}.html`;
  const textFile = `${stem}.txt`;
  await writeFile(`${DOM_DIR}/${htmlFile}`, payload.html, 'utf8');
  await writeFile(`${DOM_DIR}/${textFile}`, payload.text, 'utf8');

  // Written only when non-empty, so `ls` shows at a glance which pages actually
  // had console output, browser storage, or click-revealed content.
  const optional = async (content: string, suffix: string): Promise<string | null> => {
    if (!content) return null;
    const name = `${stem}.${suffix}.txt`;
    await writeFile(`${DOM_DIR}/${name}`, content, 'utf8');
    return name;
  };

  return {
    htmlFile,
    textFile,
    consoleFile: await optional(payload.consoleText, 'console'),
    storageFile: await optional(payload.storageText, 'storage'),
    interactionFile: await optional(payload.interactionText, 'interaction'),
  };
}

export async function shotPathFor(url: string): Promise<string> {
  await mkdir(SHOTS_DIR, { recursive: true });
  return `${SHOTS_DIR}/${safeFileNameFor(url)}.png`;
}
