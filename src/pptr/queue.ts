import type { WorkItem, WorkSelection } from '../core/channel';
import { capByRule } from '../core/scope';
import type { FetchRecord } from '../fetch/store';
import type { RenderRecord } from './store';

/**
 * Only HTML is worth handing to a browser. Rendering a PNG or a stylesheet
 * costs a page load and teaches us nothing the byte channel did not capture.
 */
export function isRenderable(record: FetchRecord): boolean {
  if (record.error) return false;
  if (record.status < 200 || record.status >= 300) return false;
  if (!record.cacheFile) return false;
  return /^\s*(?:text\/html|application\/xhtml\+xml)/i.test(record.contentType);
}

/**
 * Which of two URLs better represents a group of identical responses. Prefers a
 * bare URL over one carrying query parameters, then the shorter, then
 * lexicographic order so the choice is deterministic across runs.
 */
export function isMoreCanonical(candidate: string, incumbent: string): boolean {
  const candidateHasQuery = candidate.includes('?');
  const incumbentHasQuery = incumbent.includes('?');
  if (candidateHasQuery !== incumbentHasQuery) return !candidateHasQuery;
  if (candidate.length !== incumbent.length) return candidate.length < incumbent.length;
  return candidate < incumbent;
}

/**
 * The render queue derives from the *fetch channel's output*, not from the
 * shared frontier — you only render what you know is HTML, and content type is
 * only known after fetching.
 *
 * Bodies are deduplicated by hash first. The site serves the same pages under
 * tracking parameters (utm_source, ref, hl, v), inflating 361 distinct documents
 * into 703 URLs; rendering all of them would spend half the browser budget on
 * byte-identical HTML. This is a queue optimisation, not a change to URL
 * identity — every URL keeps its own fetch record.
 *
 * Caveat: identical bytes only guarantee identical *rendering* if the page's
 * JavaScript does not branch on location.search. Pass dedupeByBody: false to
 * render every variant if that ever looks likely.
 *
 * The blacklist budget is then applied to the **full candidate universe**, and
 * only afterwards is completed work subtracted. Order matters: capping the
 * outstanding set instead would hand back the next 5 unrendered paginator pages
 * on every pass and walk the entire trap 5 at a time. Capping the universe means
 * the same 5 are chosen forever, and the queue empties once they are done.
 */
export function selectRenderWork(
  fetched: FetchRecord[],
  rendered: RenderRecord[],
  options: { dedupeByBody?: boolean } = {},
): WorkSelection {
  const dedupeByBody = options.dedupeByBody ?? true;
  const alreadyRendered = new Set(rendered.filter((r) => !r.error).map((r) => r.url));

  // One representative per distinct body (or per URL when dedup is off).
  const representatives = new Map<string, FetchRecord>();
  for (const record of fetched) {
    if (!isRenderable(record)) continue;
    const key = dedupeByBody && record.bodyHash ? record.bodyHash : record.url;
    const incumbent = representatives.get(key);
    if (!incumbent || isMoreCanonical(record.url, incumbent.url)) {
      representatives.set(key, record);
    }
  }

  const universe: WorkItem[] = [...representatives.values()].map((record) => ({
    url: record.url,
    depth: record.depth,
    referrer: record.referrer,
    discoveredBy: record.discoveredBy,
  }));

  const { kept, skipped } = capByRule(universe);
  return { work: kept.filter((item) => !alreadyRendered.has(item.url)), skipped };
}
