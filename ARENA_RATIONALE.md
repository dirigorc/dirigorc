# Accessibility changes

Keyboard users can skip to content and keep focus inside an open photo. Search announces how many updates matched. External links say when they open a new tab. Reduced motion stops the controls that still moved on hover or focus.

## What changed

The photo viewer is a `dialog`. Enter, Space, and a click open it. Escape, the close button, and a click on the backdrop close it and return focus to the photo. Tab and Shift+Tab stay on the close button.

Every `main` landmark has `tabindex="-1"`. Activating Skip to content moves focus there, and the landmark shows a blue outline.

Buttons use the same focus outline as links. The search toggle gets that outline.

The search count is a polite atomic status. The old live region wrapped the count and the clear button, so showing the button could be announced with the count. The results list is named "Search results" and is not a live region. While the index loads, the list is marked busy.

`assets/js/new-tab-note.js` runs from the footer. It adds " (opens in a new tab)" to each `target="_blank"` link. An existing `aria-label` gets the phrase appended. Other links get a visually hidden span. The script skips a link that already says "new tab" or "new window". It also watches for links that search inserts later.

`prefers-reduced-motion` already stopped some hover motion. It now also stops the lightbox close button scale, the social icon lift on focus, and the transitions on those controls.

## How to run the check

From the repository root, run this command.

```
node scripts/check_a11y.mjs
```

The script builds `_site` with `bundle exec jekyll build`. It serves that folder and drives headless Chrome. It prints one line per contract. Exit code 0 means every contract passed.

Pass `--no-build` to check an existing `_site`. Set `CHROME_PATH` if `google-chrome` is not on `PATH`. On this machine Chrome is `/usr/local/bin/google-chrome`. If gems are installed in a user path, set `BUNDLE_PATH` before the command. The script also uses `~/.local/share/bundle` when that directory exists and `BUNDLE_PATH` is unset.

The check covers home, join, updates, and calendar. It checks these contracts.

- Skip to content is visible, and Enter moves focus to `main`.
- Focused `main` and primary nav links show an outline. The search toggle does too.
- Every `target="_blank"` link name contains "new tab", including links inside search results.
- A home photo opens a modal dialog whose name is the caption. Tab stays inside. Escape and a backdrop click restore the photo button. Space leaves the dialog open.
- With reduced motion, the join button, lightbox close button, and social link have `transform: none` and a `0s` transition.
- A search for marathon exposes a polite atomic status. The number in that status matches the number of result cards.

The last run printed 38 passed, 0 failed. That number is the count of contract lines in this script.

## Alternatives rejected

A `div` with `role="dialog"` would need its own inert background, Escape handler, and focus restore. The `dialog` element already does those. This Chrome still let Tab leave that dialog, so the lightbox script keeps a short Tab cycle.

A visible new-tab icon would change date chips, partner logos, and footer icons. The missing piece is the accessible name.

Writing the phrase into each template would miss links that `update-search.js` builds. One annotator covers both.

A live region on `#search-results` would announce every title when the list renders. The count sentence is the status.

Setting `aria-label` on the count to the same sentence would add a second copy of text that is already the element's contents. Chrome's accessibility tree leaves the status name empty and keeps the sentence in the text child. The check reads the live region and the text.

Wrapping each photo in a `button` would not survive the masonry script. That script reparents the `img` elements on layout. The `img` stays the button.

A reduced-motion rule on every element would be wider than the motion that was left. The query now names the close button, the social link focus shift, and the transitions on the controls that already had a transform reset.
