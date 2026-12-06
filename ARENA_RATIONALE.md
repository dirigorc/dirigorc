# Accessibility candidate rationale

Dirigo already had a skip link, labeled nav, search `aria-expanded`, some `focus-visible` outlines, and a reduced-motion rule. Keyboard users still lost focus in the image overlay, skip activation did not move focus into `main`, search results were not a named region, and `target="_blank"` links were silent about the new window.

## What this change does

The lightbox is a native `dialog`. `showModal()` supplies the dialog role, modal layer, background inertness, and Escape. Close restores focus to the image that opened it. A short Tab handler keeps focus on the close control, because `display: grid` on the overlay lets Tab leave the dialog in Chrome.

`main` is focusable with `tabindex="-1"` so the skip link moves keyboard focus into content, not past the first header link.

Update search keeps a `role="status"` count and a named results region. Escape clears a query, then closes the panel and returns focus to Search.

`a[target="_blank"]::after` adds a visually hidden "opens in a new window" name. Links that already use `aria-label` get the same phrase in the label, because CSS generated content does not join an explicit accessible name.

Reduced motion sets the lightbox close-button transform to none. Zoomable images and the search controls show a focus ring.

## Alternatives considered and rejected

A custom overlay `div` with `inert` versus native `dialog`. The custom overlay would reimplement modal behavior the browser already has. Native `dialog` stays. The Tab cycle is only the wrap that Chrome misses when the overlay is a grid.

Per-link visually hidden `<span>` text versus one CSS `::after` rule. Spans would touch every update card, calendar link, and search result template. CSS covers current and future `target="_blank"` links. The cost is the handful of `aria-label` links that need the phrase written in.

Skip-link JavaScript that calls `main.focus()` versus `tabindex="-1"` on `main`. JS would fail without script and would be a third copy of the skip pattern already inlined on each page. The attribute is the HTML contract.

axe-core or Playwright as the verifier versus a Node script plus the Chrome on this machine. A new test stack is larger than the site change. The script asserts the same contracts a reviewer can rerun: skip focus, modal lightbox, search status, and the new-window cue. It also feeds itself a broken skip href and a stripped `tabindex` so a silent pass is harder.

`aria-live` on the whole results list versus `role="status"` on the count. Reading every result on each keystroke is noise. The count is the status.

FAQ `<details>` and a visual brand pass. Those are not required to close the keyboard, dialog, status, or new-window gaps.

## How to verify

Chrome must be at `/usr/local/bin/google-chrome`, or set `CHROME_PATH`.

From the worktree root:

	make a11y

That runs `bundle exec jekyll build` then `node scripts/verify-a11y.mjs`. It does not regenerate image dimensions, so ImageMagick is not required.

If `_site/` is already built:

	node scripts/verify-a11y.mjs

The script fails if you drop `tabindex="-1"` from `main`, break the skip href, remove the new-window CSS cue, or regress lightbox or search keyboard behavior.
