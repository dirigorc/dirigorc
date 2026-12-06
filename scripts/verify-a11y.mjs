#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SITE = join(ROOT, "_site");
const CHROME = process.env.CHROME_PATH || "/usr/local/bin/google-chrome";
const NEW_WINDOW = "opens in a new window";
const KEY_PAGES = ["index.html", "join.html", "updates/index.html", "calendar/index.html"];

const failures = [];

const fail = (message) => {
  failures.push(message);
  console.error(`FAIL  ${message}`);
};

const pass = (message) => {
  console.log(`PASS  ${message}`);
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const walkHtml = async (dir) => {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkHtml(path));
    } else if (entry.name.endsWith(".html")) {
      files.push(path);
    }
  }
  return files;
};

const checkDocument = (label, html) => {
  if (!/<html\b[^>]*\blang="en"/i.test(html)) {
    throw new Error(`${label} is missing html lang="en"`);
  }
  if (!/<a\b[^>]*class="[^"]*skip-link[^"]*"[^>]*href="#main"/i.test(html)
    && !/<a\b[^>]*href="#main"[^>]*class="[^"]*skip-link[^"]*"/i.test(html)) {
    throw new Error(`${label} is missing a skip link to #main`);
  }
  if (!/<main\b[^>]*id="main"[^>]*tabindex="-1"/i.test(html)
    && !/<main\b[^>]*tabindex="-1"[^>]*id="main"/i.test(html)) {
    throw new Error(`${label} main#main is missing tabindex="-1"`);
  }

  const blankLinks = html.match(/<a\b[^>]*target="_blank"[^>]*>/gi) || [];
  for (const tag of blankLinks) {
    const labelled = tag.match(/aria-label="([^"]*)"/i);
    if (labelled && !labelled[1].toLowerCase().includes(NEW_WINDOW)) {
      throw new Error(`${label} new-window link aria-label is missing "${NEW_WINDOW}": ${tag}`);
    }
  }
};

const checkCss = (css) => {
  if (!css.includes('a[target="_blank"]::after')) {
    throw new Error("styles.css is missing a[target=\"_blank\"]::after");
  }
  if (!css.includes(`content: " (${NEW_WINDOW})"`)) {
    throw new Error(`styles.css is missing generated content "${NEW_WINDOW}"`);
  }
  if (!css.includes("prefers-reduced-motion")) {
    throw new Error("styles.css is missing prefers-reduced-motion");
  }
  if (!css.includes(".image-lightbox-close") || !css.includes("transform: none")) {
    throw new Error("styles.css does not honor reduced motion on the lightbox close control");
  }
  if (!css.includes(".skip-link:focus")) {
    throw new Error("styles.css is missing .skip-link:focus");
  }
};

const checkUpdatesMarkup = (html) => {
  if (!/id="search-count"[^>]*role="status"|role="status"[^>]*id="search-count"/.test(html)) {
    throw new Error("updates archive search count is missing role=status");
  }
  if (!/id="search-results"[^>]*role="region"|role="region"[^>]*id="search-results"/.test(html)) {
    throw new Error("updates archive search results is missing role=region");
  }
  if (!/aria-label="Search results"/.test(html)) {
    throw new Error("updates archive search results is missing an accessible name");
  }
  if (!/aria-controls="updates-search-panel"/.test(html)) {
    throw new Error("search toggle is missing aria-controls");
  }
};

const expectThrow = (fn, label) => {
  try {
    fn();
  } catch (error) {
    pass(`verifier rejects ${label}`);
    return;
  }
  throw new Error(`verifier did not fail for ${label}`);
};

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const startStaticServer = async () => {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith("/")) {
        pathname += "index.html";
      }
      let filePath = join(SITE, pathname);
      if (!extname(filePath) && existsSync(`${filePath}.html`)) {
        filePath = `${filePath}.html`;
      } else if (!extname(filePath) && existsSync(join(filePath, "index.html"))) {
        filePath = join(filePath, "index.html");
      }
      if (!filePath.startsWith(SITE)) {
        response.writeHead(403);
        response.end();
        return;
      }
      const body = await readFile(filePath);
      response.writeHead(200, { "content-type": mimeTypes[extname(filePath)] || "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, origin: `http://127.0.0.1:${port}` };
};

const waitForHttp = async (url, timeoutMs) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // Chrome is still starting.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
};

const connectCdp = async (wsUrl) => {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", () => reject(new Error(`CDP socket failed: ${wsUrl}`)), { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (!message.id || !pending.has(message.id)) {
      return;
    }
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) {
      reject(new Error(message.error.message || JSON.stringify(message.error)));
      return;
    }
    resolve(message.result);
  });

  const send = (method, params = {}) => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(details.exception?.description || details.text || "Runtime.evaluate failed");
    }
    return result.result?.value;
  };

  const waitFor = async (expression, timeoutMs = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const value = await evaluate(expression);
      if (value) {
        return value;
      }
      await delay(100);
    }
    throw new Error(`Timed out waiting for ${expression}`);
  };

  const key = async (keyName, code, keyCode) => {
    const payload = {
      key: keyName,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    };
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...payload });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...payload });
  };

  return {
    send,
    evaluate,
    waitFor,
    key,
    close: () => ws.close(),
  };
};

const openPage = async (debugPort, url, existingPage) => {
  let page = existingPage;
  if (!page) {
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => {
      if (!response.ok) {
        throw new Error(`Chrome json/list failed: ${response.status}`);
      }
      return response.json();
    });
    const target = targets.find((entry) => entry.type === "page" && !String(entry.url).startsWith("chrome://"));
    if (!target?.webSocketDebuggerUrl) {
      throw new Error("Chrome did not expose a page DevTools socket");
    }
    page = await connectCdp(target.webSocketDebuggerUrl);
    await page.send("Runtime.enable");
    await page.send("Page.enable");
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  }

  await page.send("Page.navigate", { url });
  await page.waitFor("document.readyState === 'complete'", 20000);
  return page;
};

const runBrowserChecks = async (origin) => {
  if (!existsSync(CHROME)) {
    throw new Error(`Chrome not found at ${CHROME}`);
  }

  const debugPort = 9300 + Math.floor(Math.random() * 700);
  const profile = await mkdtemp(join(tmpdir(), "dirigo-a11y-chrome-"));
  const chrome = spawn(CHROME, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--disable-extensions",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let stderr = "";
  chrome.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  try {
    await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 15000);

    const home = await openPage(debugPort, `${origin}/`);
    await home.key("Tab", "Tab", 9);
    await delay(50);
    const skipFocus = await home.evaluate(`(() => {
      const skipLink = document.querySelector("a.skip-link");
      if (!skipLink) {
        return { ok: false, reason: "missing skip link" };
      }
      const rect = skipLink.getBoundingClientRect();
      return {
        isSkip: document.activeElement === skipLink,
        top: rect.top,
        height: rect.height,
        cssTop: getComputedStyle(skipLink).top,
      };
    })()`);
    if (!skipFocus.isSkip || skipFocus.top < 0) {
      fail(`skip link is not the first visible keyboard stop (${JSON.stringify(skipFocus)})`);
    } else {
      pass("skip link is the first tab stop and is visible on focus");
    }

    await home.key("Enter", "Enter", 13);
    await delay(50);
    const skip = await home.evaluate(`(() => {
      const main = document.querySelector("main#main");
      return {
        ok: document.activeElement === main,
        activeId: document.activeElement && document.activeElement.id,
      };
    })()`);
    if (!skip.ok) {
      fail(`skip link did not move keyboard focus to main (${JSON.stringify(skip)})`);
    } else {
      pass("skip link is visible on focus and moves keyboard focus to main");
    }
    const updates = await openPage(debugPort, `${origin}/updates/`, home);
    await updates.waitFor(`document.querySelector(".activity-image, .activity-image-row img, .activity-feature img")`);
    await updates.evaluate(`(() => {
      const image = document.querySelector(".activity-image, .activity-image-row img, .activity-feature img");
      image.focus();
      image.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      return true;
    })()`);
    await updates.waitFor(`document.querySelector("dialog.image-lightbox[open]")`);
    const opened = await updates.evaluate(`(() => {
      const dialog = document.querySelector("dialog.image-lightbox");
      return {
        open: Boolean(dialog && dialog.open),
        modal: Boolean(dialog && dialog.matches(":modal")),
        tag: dialog && dialog.tagName,
        focusInside: Boolean(dialog && dialog.contains(document.activeElement)),
      };
    })()`);
    if (!opened.open || !opened.modal || opened.tag !== "DIALOG" || !opened.focusInside) {
      fail(`lightbox did not open as a modal dialog (${JSON.stringify(opened)})`);
    } else {
      pass("lightbox opens as a native modal dialog with focus inside");
    }

    await updates.key("Tab", "Tab", 9);
    await delay(50);
    const trapped = await updates.evaluate(`(() => {
      const dialog = document.querySelector("dialog.image-lightbox");
      const active = document.activeElement;
      return {
        ok: Boolean(dialog && dialog.contains(active)),
        modal: Boolean(dialog && dialog.matches(":modal")),
        activeTag: active && active.tagName,
        activeClass: active && active.className,
      };
    })()`);
    if (!trapped.ok || !trapped.modal) {
      fail(`Tab moved focus outside the open lightbox (${JSON.stringify(trapped)})`);
    } else {
      pass("Tab keeps focus inside the open lightbox");
    }

    await updates.key("Escape", "Escape", 27);
    await delay(50);
    const closed = await updates.evaluate(`(() => {
      const dialog = document.querySelector("dialog.image-lightbox");
      const active = document.activeElement;
      const isTrigger = Boolean(active && active.getAttribute("role") === "button" && active.hasAttribute("aria-haspopup"));
      return {
        open: Boolean(dialog && dialog.open),
        isTrigger,
        activeRole: active && active.getAttribute("role"),
      };
    })()`);
    if (closed.open || !closed.isTrigger) {
      fail(`Escape did not close the lightbox and restore trigger focus (${JSON.stringify(closed)})`);
    } else {
      pass("Escape closes the lightbox and restores focus to the trigger");
    }

    await updates.evaluate(`document.querySelector(".search-toggle").click()`);
    const searchOpen = await updates.waitFor(`(() => {
      const panel = document.querySelector("#updates-search-panel");
      const toggle = document.querySelector(".search-toggle");
      return panel && !panel.hidden && toggle.getAttribute("aria-expanded") === "true";
    })()`);
    if (!searchOpen) {
      fail("search toggle did not open the search panel");
    } else {
      pass("search toggle opens the panel from the keyboard-accessible button");
    }

    await updates.evaluate(`(() => {
      const input = document.querySelector("#updates-search");
      input.focus();
      input.value = "beacon";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    const counted = await updates.waitFor(`(() => {
      const count = document.querySelector("#search-count");
      const text = count && count.textContent || "";
      const results = document.querySelector("#search-results");
      if (!text.includes("found") && !text.includes("unavailable")) {
        return false;
      }
      return {
        role: count.getAttribute("role"),
        text,
        resultsHidden: results.hidden,
        resultsRole: results.getAttribute("role"),
        resultsName: results.getAttribute("aria-label"),
      };
    })()`, 10000);
    if (!counted || counted.role !== "status" || counted.resultsHidden || counted.resultsRole !== "region") {
      fail(`search results were not announced as a status region (${JSON.stringify(counted)})`);
    } else {
      pass(`search status announced "${counted.text}"`);
    }

    await updates.key("Escape", "Escape", 27);
    await delay(80);
    const cleared = await updates.evaluate(`(() => {
      const panel = document.querySelector("#updates-search-panel");
      const input = document.querySelector("#updates-search");
      const count = document.querySelector("#search-count");
      return {
        panelHidden: panel.hidden,
        query: input.value,
        count: count.textContent,
        focus: document.activeElement && document.activeElement.id,
      };
    })()`);
    if (cleared.panelHidden || cleared.query !== "" || cleared.focus !== "updates-search") {
      fail(`first Escape did not clear search (${JSON.stringify(cleared)})`);
    } else {
      pass("Escape clears an active search from the keyboard");
    }

    await updates.key("Escape", "Escape", 27);
    await delay(80);
    const dismissed = await updates.evaluate(`(() => {
      const panel = document.querySelector("#updates-search-panel");
      const toggle = document.querySelector(".search-toggle");
      return {
        panelHidden: panel.hidden,
        expanded: toggle.getAttribute("aria-expanded"),
        focusToggle: document.activeElement === toggle,
      };
    })()`);
    if (!dismissed.panelHidden || dismissed.expanded !== "false" || !dismissed.focusToggle) {
      fail(`second Escape did not close search and focus the toggle (${JSON.stringify(dismissed)})`);
    } else {
      pass("Escape closes empty search and returns focus to the toggle");
    }

    updates.close();
  } catch (error) {
    fail(error.message || String(error));
    if (stderr.trim()) {
      console.error(stderr.trim());
    }
  } finally {
    chrome.kill("SIGKILL");
    await delay(200);
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
};

const runStaticChecks = async () => {
  if (!existsSync(join(SITE, "index.html"))) {
    throw new Error("Missing _site/index.html. Run `make build` first.");
  }

  const css = await readFile(join(SITE, "styles.css"), "utf8");
  checkCss(css);
  pass("built CSS includes skip focus, new-window cue, and reduced motion");

  for (const page of KEY_PAGES) {
    const path = join(SITE, page);
    const info = await stat(path);
    if (!info.isFile()) {
      throw new Error(`Missing built page ${page}`);
    }
    const html = await readFile(path, "utf8");
    checkDocument(page, html);
    pass(`${page} has skip link, main focus target, and new-window names`);
  }

  const updatesHtml = await readFile(join(SITE, "updates/index.html"), "utf8");
  checkUpdatesMarkup(updatesHtml);
  pass("updates archive exposes search status and results region");

  const htmlFiles = await walkHtml(SITE);
  let skipPages = 0;
  for (const file of htmlFiles) {
    const html = await readFile(file, "utf8");
    if (!html.includes("skip-link")) {
      continue;
    }
    checkDocument(relative(SITE, file), html);
    skipPages += 1;
  }
  pass(`all ${skipPages} skip-link pages keep skip, lang, and main focus`);

  const sample = await readFile(join(SITE, "index.html"), "utf8");
  expectThrow(() => checkDocument("index.html", sample.replace('tabindex="-1"', "")), "a missing main tabindex");
  expectThrow(() => checkDocument("index.html", sample.replace('href="#main"', 'href="#content"')), "a broken skip href");
  expectThrow(() => checkCss(css.replace(`content: " (${NEW_WINDOW})"`, 'content: ""')), "a missing new-window CSS cue");
};

const main = async () => {
  console.log(`Checking built site at ${SITE}`);
  await runStaticChecks();

  const { server, origin } = await startStaticServer();
  try {
    await runBrowserChecks(origin);
  } finally {
    server.close();
  }

  if (failures.length) {
    console.error(`\n${failures.length} accessibility check(s) failed.`);
    process.exit(1);
  }

  console.log("\nAll accessibility checks passed.");
};

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
