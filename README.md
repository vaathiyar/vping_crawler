# visualping-crawler

Crawls a site and pulls out every string matching `VISUALPING{<16 hex>}`, recording exactly
where each one was found.

It crawls the same site **two different ways** and merges the results.


#### Note: The repo was written entirely in an AI-Assisted session. 
The repo contains code written at a script-poc level. (i.e. prioritzed task completion and velocity over code-quality).

The code quality and structure can be improved a lot and is no where near production quality (but readable, though).

While I have reviewed the code commited by AI at a LLD/function level, there are portions whose code hasn't been reviewed line-by-line.

Having said that, the final scripts should function properly.

## Why two crawlers

Because each one is blind to things the other can see.

**The `fetch` crawler** downloads raw HTTP responses and scans the bytes. It finds URLs that
are *written down* but that a browser never actually requests — links inside HTML comments,
the `srcset` image variants a browser skips, content in `<template>` and `<noscript>`, images
below the fold. It has no idea what JavaScript would do.

**The `pptr` crawler** loads pages in real Chrome. It finds whatever JavaScript builds at
runtime — injected links, `onclick` navigation, shadow DOM, XHR calls, console output, browser
storage. But it only ever sees the final page, so anything the HTML parser drops or a script
deletes is invisible to it.

Neither is a superset of the other, so we run both. They share one queue, so a URL found by
either gets crawled by both, and the run keeps looping until neither finds anything new.

---

## Setup

Needs **Node 22+** and **pnpm**.

```bash
cp .env.example .env      # fill in CRAWL_USERNAME / CRAWL_PASSWORD
pnpm install              # also downloads Chrome for Puppeteer
```

Already have a Chromium? Point `CHROME_PATH` at it in `.env` and skip the download.

## Commands

```bash
pnpm full             # both crawlers — this is the one you normally want
pnpm crawl            # raw HTTP only. fast, no browser
pnpm render           # browser only, on pages the fetch crawler already downloaded
pnpm extract          # re-scan what's on disk. no network
pnpm test
pnpm typecheck
```

Every crawl command runs `extract` when it finishes.

**`extract` never touches the network.** It re-reads everything already saved in `out/` and
rebuilds the results. So if you change how extraction works, re-run it and get answers in
seconds instead of re-crawling. `pnpm extract:fetch` and `pnpm extract:pptr` report on one
crawler's data only (and don't overwrite the results file).

**Ctrl-C is safe.** Re-run the same command and it picks up where it stopped.

## Config

All optional except the credentials. Set them in `.env`.

| Variable | Default | What it does |
|---|---|---|
| `CRAWL_USERNAME` / `CRAWL_PASSWORD` | — | HTTP Basic Auth, sent on every request |
| `CHROME_PATH` | bundled | Use an existing Chromium instead of Puppeteer's |
| `MAX_VISITS` | 2000 | Safety stop per run. Says so loudly if it trips |
| `REQUEST_DELAY_MS` | 150 | Pause between requests |
| `REQUEST_TIMEOUT_MS` | 20000 | Per-request timeout |
| `MAX_CLICKS_PER_PAGE` | 10 | How many things the browser clicks per page. `0` = don't click |
| `CLICK_SETTLE_MS` | 250 | Wait after each click before re-reading the page |

Which site to crawl, and which URL patterns to avoid, are in `src/core/config.ts`.

---

## Folder structure

```
src/
  core/       shared code. doesn't know about HTTP or browsers
    config    site, credentials, limits, URL patterns to skip
    url       normalizing and resolving URLs
    scope     which URLs we're allowed to visit
    jsonl     reading and writing the log files
    frontier  the shared URL queue
    naming    turns a URL into a filename
    decode    all the encodings we know how to undo
    extract   finds passwords and records where they came from
    channel   the crawler interface, and the loop that runs them
  fetch/      the raw-HTTP crawler
  pptr/       the browser crawler
  main.ts     CLI
```

`out/` mirrors `src/`, and one URL gets the same filename everywhere — so a page's cached
bytes, rendered HTML, and screenshot are easy to line up.

```
out/
  frontier.jsonl        every URL either crawler has discovered
  findings.jsonl        the passwords, with where each came from
  fetch/
    crawl.jsonl         one line per HTTP response
    cache/              the raw response bodies
  pptr/
    render.jsonl        one line per rendered page
    dom/                final HTML, visible text, console, storage
    shots/              full-page screenshots
```

Files in `cache/` and `dom/` are named after their URL rather than a hash, so you can browse
and grep them directly.

---

## How extraction works

Every response gets scanned in every form it exists in: the raw bytes (read two ways, so text
buried in binary files still shows up), response headers, cookies, redirect bodies, inline
`data:` images, the final rendered HTML and visible text, console output, browser storage, and
anything that appeared only after clicking.

Each of those is checked for passwords stored plainly **and** encoded. Two passes:

1. **Targeted** — look for what `VISUALPING{` would look like after encoding: hex, base64,
   base64url, base32, all 25 letter rotations, reversed, URL-encoded, HTML entities.
2. **Blind** — take anything that *looks* like encoded data and just try decoding it:
   base64, hex, base32, JavaScript character-code arrays, `\u`/`\x`/CSS escapes, UTF-16 text.
   Then decode the result once more, in case something was encoded twice.

Every hit records the URL, which surface it came from, which decoder cracked it, and the
surrounding text — enough to tell afterwards whether it looks planted or accidentally leaked.

Some sites have URL patterns that generate pages forever (endless paginators). `BLACKLIST` in
`src/core/config.ts` lists those, keeps a few samples of each, and prints how many it skipped.
The rest of the crawl continues normally.

## Tests

```bash
pnpm test
```

Most of the logic is in plain functions with no network or browser, so the tests cover it
directly. The crawler loop is tested with two fake crawlers standing in for the real ones.
