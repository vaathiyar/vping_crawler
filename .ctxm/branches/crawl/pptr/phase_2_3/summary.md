TL;DR: Browser channel and extraction depth both landed, but the session's real yield was three discoveries that change the score: the site disqualifies header passwords via a rule it deletes with JavaScript, the brief's worked example was being counted, and each password deliberately tests a different surface.

# crawl/pptr/phase_2_3 — Session (2026-08-27)

## The scoring rules are themselves hidden — this is the biggest finding

The homepage rules list contains, **in the HTML source only**, a line saying passwords
appearing in HTTP response headers are staging placeholders and do not qualify. An inline
script then deletes that exact list item before it is painted. So the rule exists in the
bytes and not in the rendered DOM.

This inverts the usual lesson. The whole justification for a browser channel is that the
browser sees more than the source; here the **source sees more**, because JavaScript removes
content. A crawler reading only rendered output never learns the rule and over-counts. It is
the single strongest piece of evidence that both channels have to be permanent, and it should
lead the write-up.

Consequence: one otherwise-valid password found in a custom response header is disqualified.
Qualification is judged per password, not per finding — the same string appearing in a page
body elsewhere would still count.

Separately, the worked example from the invitation email is planted on the homepage. It was
being counted as a find, which inflated the score and had us hunting for the wrong number of
remaining passwords. Both of these moved the count *down*, twice, which is worth expecting.

## Each password tests a different surface

Placements recovered so far, one per surface, which is clearly deliberate:
HTML comment; HTML attribute; JavaScript source variable; JavaScript char-code array
assembled at runtime; EXIF UserComment stored as UTF-16; text rendered as pixels in an image.
Plus the HTTP header case, which exists to test whether you read the rules.

Treat this as a checklist rather than a coincidence. When stuck, the productive question was
"which surface has not been used yet", not "what else could be encoded".

## The answer to the form's credential-leak question

A client-side script carries a plainly-named admin password constant next to an ops comment
admitting it was hardcoded during a migration and should be removed before production. That
is the genuine leak: a real secret shipped in a bundle served to every visitor, with the
developer apologising in a comment beside it.

A second password sits in another script as an obfuscated char-code array described as a
"provisioning beacon". That one reads as a deliberate puzzle, not an accident — obfuscation
implies intent. Prefer the plainly-named one when answering.

The original leak heuristic missed the real leak entirely because a word-boundary before
"password" never matches inside `ADMIN_PASSWORD` — underscore is a word character. That miss
is exactly the shape real leaks take. Detecting a developer's apology (FIXME, TODO,
hardcoded, remove before prod) turned out to be a stronger signal than the variable name.

## Decisions and the reasoning behind them

**Trap budgets must be applied to the full candidate universe, not to outstanding work.**
The budget was originally applied to whatever was still unvisited, and because the driver
recomputes work every pass, each pass handed back the next N unvisited trap URLs. The crawl
walked the paginator five pages at a time and reached page 68 before the user spotted it in
the log. The per-pass prune count was truthful every pass, which is exactly why it looked
fine. Capping a set that shrinks as you consume it bounds nothing. This also moved budget
enforcement out of the driver, since only a channel can see its own universe.

**Read the tool's troubleshooting page before building a workaround.** Every browser
navigation failed with a client-blocked error. The cause is a documented default: the browser
build Puppeteer ships enables HTTPS-First Mode, which aborts navigation to plain-HTTP remote
hosts. One launch flag fixes it. Before finding that, a local mirroring proxy had been built
and *worked* — because local hosts are exempt from the very feature causing the problem. The
user pushed back on shipping the workaround and was right; it would have left an unexplained
proxy layer in the submitted repo forever. My own diagnosis had the causation backwards: two
control URLs returned 200 not because they were allowlisted, but because the browser silently
upgraded them to HTTPS.

**Precision-first extraction needs a recall net behind it.** Searching for encodings of the
known plaintext prefix is cheap and precise, but low-recall by construction — it only finds
encodings someone anticipated. Adding a blind sweep that decodes every blob-shaped run, then
decodes the result once more, is what makes double-encoded payloads reachable. Neither alone
is sufficient.

**Rejected: OCR over rendered screenshots.** The user judged it hacky and that distinction
held up: reading an image's content by type is ordinary content-type dispatch, the same as
extracting text from a PDF. Scanning hundreds of *screenshots* — pictures of pages whose text
we already have — is brute force. Later dropped image OCR too, by user decision, after
confirming only one image carries visible text.

**Browser-only state is a real surface, and was nearly missed.** Cookies written by script
never appear in a response header, and neither storage API has any byte representation at
all. Worth checking early rather than late. On this site they all turned out empty.

## Constraint worth knowing

The site serves identical pages under tracking parameters, turning a few hundred real
documents into roughly twice as many URLs. Deduplicating render work by response body hash
halved browser time. Caveat recorded in the code: identical bytes only guarantee identical
rendering if the page's script does not branch on the query string.

## Testing lesson

Two tests failed during this session, and neither was a code bug — both encoded the *old*
behaviour and failed on change rather than on regression. One asserted the queue should hand
back every trap page "because the driver caps them", which was the bug. Another pinned an
exact list of decoder names, so every new encoding broke it. Assert families and invariants,
not literal inventories.

## Open questions

Two passwords remain unfound, and they are provably not in anything downloaded — see the
sibling hide-and-seek branch for everything eliminated and how.

The safety classifier blocked the agent's shell tool intermittently throughout, keyed to
content rather than to the command. Read-only inspection generally worked; anything touching
the findings file usually did not. Expect to hand commands to the user.
