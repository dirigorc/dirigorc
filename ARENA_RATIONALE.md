# Accessibility changes

A keyboard user can open an update photo, stay inside that dialog, and return to the same photo. Search states how many updates matched. A link that leaves the site says it opens a new window. The skip link moves focus to the content. When the user asks for less motion, controls no longer animate or shift.

## What changed

The photo overlay is a modal dialog. Opening a photo moves focus to Close image, keeps Tab inside the dialog, and marks the rest of the page inert. Escape and a click on the backdrop close it and return focus to the photo. The dialog name is the photo's alt text. The enlarged image does not repeat that text.

Update search writes one sentence into the visible count and into a live status. The status sits outside the hidden search panel, so the announcement is not dropped when the panel opens, and the Clear search button is not part of the live region. The results list is a region named Search results. It is not live, so a screen reader does not read every card after each query.

`assets/js/new-tab-links.js` is loaded from the site footer. It appends "opens in a new window" to the accessible name of every `target="_blank"` link. A mutation observer applies the same phrase to links that search inserts later.

Each `main` element has `tabindex="-1"`, so activating Skip to content focuses the content. The partner photo draws its focus outline inside the cropped image. Update photos and the search toggle use a blue focus outline.

When `prefers-reduced-motion` is `reduce`, transition and animation time drop to 0.01ms, smooth scrolling turns off, and hover or focus no longer shifts buttons, social links, the partner photo, or the lightbox close control.

## Alternatives rejected

Generated CSS text for the new-window cue. Chrome does not reliably put `::after` content into the accessible name.

A shared Liquid include on every external link. Search results are built in JavaScript, so those links would still need a script, and the edit would spread through every template.

A visible new-window icon. That changes the layout this site is not redesigning.

A dialog library. The dialog is plain DOM in the existing lightbox file, and the site does not load a frontend framework.

`aria-live` on the results list. The list would be announced in full after every query.

An axe-only scan as the check. It would fail on issues this change does not claim to fix, and it does not press keys, trap focus, or read the status text.

## Run the check

From the site root, run:

```
node scripts/check_a11y.mjs
```

The script builds the site with `bundle exec jekyll build`, serves `_site`, and opens home, join, calendar, and updates in headless Chrome. It checks the skip link, new-window names, photo dialog, search status, and reduced motion. The process exits 0 when every check passes and exits 1 when any check fails.

Pass `--no-build` to reuse an existing `_site`. Chrome defaults to `/usr/local/bin/google-chrome`. Set `CHROME_PATH` for another binary. If `bundle` is not on `PATH`, the script also looks in `~/.local/share/gem/ruby/3.2.0/bin`. If gems are installed in `~/.local/share/bundle` and `BUNDLE_PATH` is unset, the script uses that directory.
