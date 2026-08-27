TL;DR: Hand-off for building the browser channel — plug into the existing core seam, keep byte capture out of the browser, and match the fetch channel's request headers exactly.

# crawl/pptr/handoff — Session (2026-08-26)

## Where you're starting from

5 of 8 passwords are found, all from raw bytes alone. The working assumption is that the
remaining 3 need JavaScript to be discoverable — go straight at the browser channel.

The shared core already exists and should not be rebuilt: configuration (scope host,
credentials, the shared request headers, limits, and the trap blacklist), URL identity and
normalisation, crawl-scope policy, append-only log primitives, the shared frontier behind a
swappable store port, the password extractor with all its surfaces and decoders, and the
channel seam itself — a four-method interface plus a driver that runs every channel to a
fixpoint. The existing fetch channel is the reference implementation; copy its shape. Adding
the browser channel should mean writing one new channel and adding it to an array, with no
change to the driver.

## Contracts the browser channel must honour

**Do not capture response bodies.** Byte capture belongs to the fetch channel, deliberately
and exclusively. This is what stops the two channels producing near-duplicate datasets and
is why they can be reasoned about separately. Wanting raw bytes inside the browser channel
means the design has drifted — get them from the other channel instead.

**Send byte-identical request headers to the fetch channel.** Same User-Agent, same Accept,
both already defined in core config. If the server varies content by client, mismatched
headers turn the bytes-vs-browser diff into noise — and that diff *is* the completeness
signal. Pin the browser's UA to the shared constant rather than accepting its default.

**Use the browser's own Basic Auth path. Do not reach for the CDP Fetch domain.** The two
conflict; both claim the same domain. This was the deciding factor behind the double-fetch
architecture, so re-introducing CDP interception here reopens a question already settled.

**Derive the render queue from the fetch channel's output, not from the shared frontier.**
You only render what you know is HTML, and content type is only known after fetching. But
discoveries still go back into the *shared* frontier — that's what makes the two channels
feed each other rather than running as two independent passes capped at one alternation.

**Persist your visit record through the driver's commit hook, not directly.** Discoveries
must be durable before a visit is marked complete, so a crash leaves the item pending and
it's simply redone. The driver owns that ordering and a test enforces it.

## The trap will bite you if you ignore it

Over 3,400 paginator pages already have fetch records, and every one is text/html. A naive
render queue includes all of them: hours of browser time and thousands of screenshots. The
sample cap in core scope policy is what keeps this sane, but **verify the render queue is
small before pointing a browser at it** — don't discover this by watching it run.

Whether that paginator is genuinely unbounded was never verified; a single request to an
absurd page number would settle it. Worth doing at some point, because until then "we pruned
a trap" and "we pruned a region we never explored" are indistinguishable.

## What the browser is actually for

The things only it can see: links injected by JS after load, navigation via onclick or
button handlers rather than anchors, Shadow DOM content, responses to XHR/fetch, and
anything gated behind interaction (hover menus, load-more, accordions). Waiting only for
DOM-content-loaded misses JS-injected links — wait for network idle plus a short settle.

Take full-page screenshots. Beyond being the report artefact, they're the fastest way to
notice a page that looks unfinished, and comparing a screenshot against that page's DOM text
is how CSS-hidden content reveals itself.

## Preserve provenance

The submission has to name which single password looks like a *genuine* credential leak
rather than a planted puzzle — a required form question the invitation email omits. Anything
the browser channel finds needs the same surface-and-context recording the byte channel
does, or that question becomes unanswerable without re-crawling.

## Settled — don't re-litigate

Breadth-first traversal, no depth cap, prune traps locally while reporting what was pruned,
one shared frontier with multiple producers, and the extractor as the single writer of
findings. Each was argued through, and at least one was revised once already.
