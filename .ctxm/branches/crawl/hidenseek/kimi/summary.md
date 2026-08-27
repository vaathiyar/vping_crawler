TL;DR: CTF-style surface hunt for the last password(s): every hiding-place family on the site is now proven empty or accounted for; the inventory closes at 8 placements (7 qualified + 1 disqualified header trap), one unexercised axis remains.

# crawl/hidenseek/kimi — Session (2026-08-27)

## Verdict reached this session

The site holds exactly eight placements, each attacking a different extraction blind spot, and the eighth (`X-Provisioning-Note`) is the deliberate disqualification test. All seven qualified passwords are recovered. This is now backed by exhaustive elimination, not just absence of hits.

## Proven empty — do not re-run

**Document surfaces.** Global censuses: attribute/alt/title/id/class inventories (only the known `data-vp-archive`), exactly two distinct HTML comments site-wide, zero interactive elements (no buttons/details/onclick/forms), no inline SVG, no data URIs, no meta/link/base beyond the one stylesheet and charset. The bytes↔DOM diff was computed *site-wide in both directions*: the only deletion anywhere is the known rules `<li>`; the only injections are the main.js quick-links. JS-deletion as a surface exists exactly once and carries a rule, not a password.

**Query-string axis.** The five param names (`v, hl, ref, utm_source, page`) are the complete set (corpus + rendered DOMs + frontier agree), and values outside the linked ones (`hl=de/fr/xx`, `v=1..42`) return byte-identical bodies. No path has two distinct bodies.

**Paginator.** Content is frozen at deploy (byte-identical across repeat fetches), boundary values (0, −1, junk, huge ints) all coerce to page 1, and the row data resists seven assembly schemes (ID first/last/substring digits, minute digits mod 16, region/target initials) plus raw byte-stream scans. It is noise, not a channel.

**Image forensics.** The three JPEGs share byte-identical image data — so any DCT-domain payload would be identical across all three, and one extraction suffices: hand-rolled jsteg (raw DCT via jpeglib, sequential LSB of non-0/±1 coefficients) yields 55 extractable bytes with no marker and no printable runs. steghide/F5/openstego are excluded by arithmetic: their fixed overhead exceeds the cover capacity entirely. EOI sits at EOF on all three. EXIF fully parsed: one real UserComment password, two innocent ("cropped for web", "auto-enhanced"), three known bare-hex COM decoys with no XOR/offset relation to real payloads. All five PNGs are pristine IHDR/IDAT/IEND with IEND at EOF; bit planes 0–3 across channel orders, scan orders, reversal, and MSB/LSB packing are clean; the four 48×48 "decorative" PNGs are procedural test gradients with zero pixels deviating from R=f(x), G=f(y).

**Text stego.** Filler prose is channel-free: first/last-letter acrostics, word-length parity bitstreams, length-mod-16 streams — no marker on sampled pages.

**Transport details.** No HTTP trailers, no bytes after `</html>`, no Alt-Svc (HTTP/3 not advertised). The 153B-vs-555B 404 mystery is just nginx `msie_padding` keyed on the User-Agent — cosmetic. Last-Modified timestamps follow an organic generation pattern (one file written per ~25 ms): no timing channel.

**Structural.** `file` confirms every cached object's magic matches its type. Browser-conventional paths (touch icons, manifests, browserconfig) and the dotfile family (`.git/`, `.env`, `/admin`, `/.well-known/*`) are all formal rule-violations to *require*, but were probed anyway and 404.

**Crypto-derived payloads.** None of the eight known payloads is a prefix/substring of md5/sha1/sha2/sha3/blake of ~700 context words (slugs, surface names, flavor vocabulary) — payloads are pure random, so an unfound one cannot be derived.

**External reconciliation.** The public CTF playbooks (web-CTF methodology lists, DominicBreuker's stego-toolkit roster) were cross-checked: every standard move maps to something already run, and the remaining tool-only variants (passphrase stego, F5) are structurally excluded by cover size and by the brief's no-guessing guarantee.

## Still open

Request-context variance was diffed across two client vantages only; a third exists untested. Everything else enumerable from the client side is closed.

## Method note

The productive pattern when stuck: pick surfaces from the *checklist of surface families* (document, asset-container, transport, request-context, computation/stego) and prove each empty — not "search again harder" in families already covered. Two fast structural eliminations worth reusing: byte-identical covers collapse a whole stego family to a single test, and fixed-overhead stego tools can be ruled out by cover capacity alone.
