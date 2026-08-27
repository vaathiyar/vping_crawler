TL;DR: Built the bytes-only crawl channel, recovered 5 of 8 passwords, and hit a deliberate infinite-paginator trap that reshaped how we handle crawl termination.

# crawl/fetch — Session (2026-08-26)

## Why two discovery channels, and what each is for

The task's hint that "not everything a browser sees is an <a> tag" cuts both ways, and
that shaped the whole design. A browser's network log is what was *loaded*; a raw-byte
sweep is what was *mentioned*. Neither is a superset. Chrome will never request srcset
candidates it didn't pick, URLs in comments, <template>/<noscript> contents, @media print
url()s, or lazy assets below the fold — but only a browser sees JS-injected links. So both
channels are permanent and co-equal, not "naive version then real version". The diff
between their URL sets is the completeness argument.

An early framing error worth not repeating: I initially described this as "Puppeteer vs
curl", implying two tools. It's one program with two mechanisms. Puppeteer *can* do almost
everything curl can via the CDP Fetch domain; what Chrome's renderer cannot do is fetch
things it decided not to fetch. That's the real, irreducible limitation.

## Decisions and the reasoning behind them

**Double-fetch over CDP Fetch interception.** One plain HTTP request for bytes, a separate
browser visit for rendering. Costs an extra cheap request per URL but avoids a known
conflict: the CDP Fetch domain and page.authenticate() both claim the same domain, so
mixing them would have forced hand-rolled Basic Auth. Also keeps the pure functions
testable with no network. CDP interception stays available as a later swap behind the same
seam — the interface is identical either way.

**BFS over DFS.** Chosen so recorded depth equals shortest-path distance from the homepage
(the metric crawl-graph layouts key off) and because it mirrors the task's own reachability
guarantee. This paid off in a way I didn't predict: BFS finished every shallow page before
descending, which is the only reason 5 passwords surfaced before the trap took over. Under
DFS we'd have fallen into the paginator immediately and found close to nothing.

**No depth cap.** A depth limit is a silent way to fail the completeness claim. I paired
that with a global visit breaker and asserted it was sufficient — that was half wrong. A
global stop strands every legitimate URL still queued; a trap needs a *local* prune. The
blacklist is the correction, and it reports what it pruned rather than failing quietly,
which was my original objection to depth caps in the first place.

**Blacklist with sample retention over automatic trap detection.** User's call, and the
right one for a 2-3 hour budget. Sample count set to 5 — user judged nothing further is
learned past that. Retaining samples rather than blacklisting outright matters because the
paginator pages have genuinely *different* content (bodies varied 3723-3769 bytes), so they
aren't identical decoys and a blanket exclusion could have discarded a real placement.

**The cap is a pure function of the input set, not a running counter.** Matching URLs get
sorted numerically and the first N kept. A counter would have made results depend on how
many times the crawl was interrupted; this way a resumed run decides identically to an
uninterrupted one.

**Enqueue policy is re-applied on read, not trusted from write time.** The frontier holds
thousands of paginator URLs appended before the rule existed. Re-filtering when reading
retires them without editing any log — no migration, no data loss.

**Crash-safety ordering is centralised, not per-channel.** Discovered mid-refactor that
letting a channel persist its own visit record inverts the guarantee: discoveries must be
durable *before* a visit is marked complete, so a crash leaves the item pending and it's
simply redone. Redoing work is safe; losing work isn't. The driver now owns that ordering
and a test enforces it, because it's the kind of invariant that silently rots if every
channel has to remember it.

**Findings have a single writer.** The crawl never writes them; the offline extractor
regenerates them from cache every time. A resumed run only holds in-memory findings for
what *that* run saw, so writing from the crawl would produce a partial file that looks
complete.

**Search for encodings of the known prefix, not decodings of every blob.** Derive the hex,
three base64 byte alignments, rot13, reversed, URL-encoded and entity forms of the marker
programmatically, then only pay for a decode where there's positive evidence. Far more
precise than decoding everything and hoping; a generic fallback stays available.

## Discovered constraints

The Google Form contains a required question the invitation email never mentions: which of
the passwords looks like a *genuine* real-world credential leak rather than a deliberate
puzzle placement. One of the eight is therefore planted somewhere that would be a real
audit finding. This is why every finding must carry full provenance — surface, decoder, and
surrounding context. Recording only the 16 hex characters would make the question
unanswerable without re-crawling.

The infinite paginator was observed running past depth 3,398 with no new passwords. We
have *not* verified whether it's actually unbounded — the single-request probe that would
settle it was proposed but never run.

## Open questions

Are the remaining 3 passwords a *discovery* problem (they need JS execution) or an
*extraction* problem (already sitting in cached bytes, in a surface or encoding the
extractor doesn't cover)? Re-running the offline extractor answers this and should happen
before any browser work. It decides where the next effort goes.

Is the paginator bounded? One request settles it, and it's the only thing standing between
"we pruned a trap" and "we pruned a region we never fully explored".

A transient network failure currently marks a URL permanently complete, so one blip can
silently cost a page — and possibly a password — with no retry and no warning. A remedy was
designed (re-queue error records on demand) but the user deferred it. This is the weakest
point in any completeness claim we make right now.

## Preferences that shaped the work

User submits the form personally; the agent never does. Plan and agree before implementing.
User is learning crawling from first principles and wants sequential, step-by-step
explanations rather than finished artefacts. Output layout should mirror source layout, with
per-channel separation, and a flat directory of many files is unwanted. Offered tooling for
log integrity and error retry was declined as not worth the time right now.

## Note for sibling branches

A safety classifier blocked the agent's shell tool partway through this session and stayed
blocked. Every command had to be run by the user directly. Not a project constraint, but it
changes the working rhythm if it recurs.
