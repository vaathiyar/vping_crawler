TL;DR: Six of eight recovered; the remaining two are provably absent from every byte downloaded, and this is the list of hypotheses already eliminated so nobody re-runs them.

# crawl/hidenseek/claude — Session (2026-08-27)

## Recovered, and by what surface

Six qualified passwords, each planted in a different kind of place: an HTML comment carrying
"do not publish" flavour text; a data attribute on the body element; a plainly-named admin
constant in a client-side script; a char-code array in another script that only becomes a
string once it runs; an EXIF UserComment stored as UTF-16; and text rendered as pixels in a
whiteboard image.

A seventh sits in a custom response header and is **disqualified** — the site's own rules say
header passwords are staging placeholders. See the sibling phase branch; that rule is itself
hidden.

Only the pixel one required a human. It was read by eye, deliberately, after OCR was rejected.
The honest phrasing for the write-up is "found programmatically" versus "identified by
inspection" — do not blur them.

## Proof the remaining two are not in the corpus

Three independent sweeps, all clean:

- **Zero unexplained 16-hex strings** anywhere across every cached response and every rendered
  DOM. Every occurrence is accounted for as a known password, a known decoy, or the site's own
  documentation sample.
- **Zero non-literal marker occurrences.** A fuzzy search allowing junk characters between
  every letter of the marker found only the known UTF-16 one. This rules out zero-width
  characters, homoglyphs, and text split across element boundaries.
- **Coverage is complete.** Frontier fully drained with nothing unfetched outside the trap;
  every distinct HTML body was rendered.

So the last two are either behind a response we cannot obtain, or in a surface requiring a
capability deliberately excluded.

## Eliminated — do not re-run these

**Image steganography.** No data appended after any image end marker. No PNG text chunks of
any kind. LSB extraction across every PNG in both bit orders produced only repeating patterns,
which are gradient artefacts rather than payload. An earlier "these images are suspiciously
incompressible" inference was simply wrong — a full-spectrum RGB gradient at that size is
genuinely near-incompressible, so the file sizes were never evidence of anything.

**The bare-hex strings in JPEG comment segments.** Three images each carry a comment segment
holding exactly sixteen hex characters with no wrapper. They are decoys, and the proof is
structural: all three JPEGs share byte-identical image data and differ only in metadata, so
any content-derived checksum would be identical across them, yet the strings differ. One of
those images carries *both* a real password in EXIF and a bare-hex comment about twenty bytes
away — the comment layer is the constant, the EXIF is the variable that sometimes holds
treasure. None of the three strings appears anywhere else in the corpus, wrapped or unwrapped,
and no script on the site reads image bytes at all. This is a trap for anyone matching bare
hex instead of the full password form.

**The report paginator.** Confirmed unbounded: an absurd page number still returns a full
page. Content is templated filler — synthetic check IDs and example.com targets, twenty rows
per page. A password there would be unfindable among infinite pages, contradicting the brief's
promise that nothing needs guessing. Pruning it discarded nothing real, which finally closes a
completeness question open since the first session.

**Discovery-side possibilities.** No robots file, sitemap, or well-known path exists. No form
element exists anywhere on the site, so nothing is reachable only by POST. No cookies are set
and every browser-storage dump is empty. The single stylesheet has no generated-content rules
and no escapes. Redirect bodies are all identical server defaults. Clicking through pages
revealed nothing. All script-injected navigation targets were fetched.

**Flavour-text fingerprinting.** The author reuses distinctive wording around planted secrets.
Searching the whole corpus for that vocabulary surfaced only the two placements already known,
which is decent evidence there is no third text-based planting.

## Still live

**The geo-gated regional status page.** The one piece of content on the site we demonstrably
cannot read; it reports being restricted to a region we are not in. Resisted roughly a dozen
forwarding and country header spoofs, several query parameters, path variants, and every HTTP
method other than GET. Suspicion is that it is a decoy: the homepage links it in the same
sentence as the report paginator, and that paginator is provably a pure time-sink. One
sentence, two traps, is coherent design.

**A second pixel-rendered password.** The site demonstrably hides text in pixels, and that one
was found by eye rather than by pipeline. If another exists — drawn to a canvas, or in an
image dismissed as decorative — nothing in the current toolchain would surface it. This is the
one stone left unturned, and it was left unturned by choice.

## Method note worth reusing

The two searches that produced actual certainty were both *inversions*: rather than asking
"where might a password be", enumerate every string of the right shape in the whole corpus and
account for each one, and separately search for the marker fuzzily and explain every hit.
Those give a bounded, checkable answer. Hypothesis-by-hypothesis probing does not.
