#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteDir = path.join(root, "_site");
const chromePath = process.env.CHROME_PATH || "/usr/local/bin/google-chrome";
const skipBuild = process.argv.includes("--no-build");
const failures = [];

function report(name, ok, detail = "") {
    const suffix = detail ? ` (${detail})` : "";
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${suffix}`);
    if (!ok) failures.push(`${name}${suffix}`);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function commandEnv() {
    const home = process.env.HOME || "";
    const gemBin = path.join(home, ".local/share/gem/ruby/3.2.0/bin");
    const userBundle = path.join(home, ".local/share/bundle");
    const env = {
        ...process.env,
        PATH: `${gemBin}${path.delimiter}${process.env.PATH || ""}`,
    };
    if (!env.BUNDLE_PATH && existsSync(userBundle)) {
        env.BUNDLE_PATH = userBundle;
    }
    return env;
}

function buildSite() {
    console.log("Building the site with jekyll.");
    const result = spawnSync("bundle", ["exec", "jekyll", "build"], {
        cwd: root,
        stdio: "inherit",
        env: commandEnv(),
    });
    if (result.status !== 0) {
        console.error("jekyll build failed.");
        process.exit(result.status || 1);
    }
}

function contentType(filePath) {
    const types = {
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".avif": "image/avif",
        ".gif": "image/gif",
        ".woff": "font/woff",
        ".woff2": "font/woff2",
        ".ico": "image/x-icon",
        ".xml": "application/xml",
        ".txt": "text/plain; charset=utf-8",
    };
    return types[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

function startServer() {
    const server = createServer((request, response) => {
        const url = new URL(request.url || "/", "http://127.0.0.1");
        let pathname = decodeURIComponent(url.pathname);
        if (pathname.endsWith("/")) pathname += "index.html";
        const filePath = path.normalize(path.join(siteDir, pathname));
        if (!filePath.startsWith(`${siteDir}${path.sep}`)) {
            response.writeHead(403).end();
            return;
        }
        try {
            const body = readFileSync(filePath);
            response.writeHead(200, { "content-type": contentType(filePath) });
            response.end(body);
        } catch {
            response.writeHead(404).end("not found");
        }
    });
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            resolve({ server, port: server.address().port });
        });
    });
}

function launchChrome(userDataDir) {
    return new Promise((resolve, reject) => {
        const chrome = spawn(chromePath, [
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--remote-debugging-port=0",
            "--remote-allow-origins=*",
            `--user-data-dir=${userDataDir}`,
            "about:blank",
        ], { stdio: ["ignore", "pipe", "pipe"] });

        let log = "";
        let settled = false;
        const succeed = (port) => {
            if (settled) return;
            settled = true;
            resolve({ chrome, port });
        };
        const watch = (chunk) => {
            log += chunk.toString();
            const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
            if (match) succeed(Number(match[1]));
        };
        chrome.stdout.on("data", watch);
        chrome.stderr.on("data", watch);
        chrome.on("exit", (code) => {
            if (!settled) reject(new Error(`Chrome exited ${code} before the debugging port opened.\n${log}`));
        });
        setTimeout(() => {
            if (!settled) reject(new Error(`Chrome debugging port timed out.\n${log}`));
        }, 10000);
    });
}

async function waitForChrome(port) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
            const response = await fetch(`http://127.0.0.1:${port}/json/version`);
            if (response.ok) return response.json();
        } catch {
            // The debugging port is not open yet.
        }
        await sleep(100);
    }
    throw new Error("Chrome did not open a debugging port.");
}

function connect(browserWsUrl) {
    const ws = new WebSocket(browserWsUrl);
    let nextId = 0;
    const pending = new Map();
    const waiters = [];
    const ready = new Promise((resolve, reject) => {
        ws.addEventListener("open", () => resolve());
        ws.addEventListener("error", () => reject(new Error("Chrome websocket failed.")));
    });

    ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string" ? event.data : event.data.toString();
        const data = JSON.parse(raw);
        if (data.id && pending.has(data.id)) {
            const { resolve, reject } = pending.get(data.id);
            pending.delete(data.id);
            if (data.error) reject(new Error(data.error.message));
            else resolve(data.result || {});
            return;
        }
        if (!data.method) return;
        for (let index = waiters.length - 1; index >= 0; index -= 1) {
            const waiter = waiters[index];
            if (waiter.method === data.method && (!waiter.sessionId || waiter.sessionId === data.sessionId)) {
                waiters.splice(index, 1);
                waiter.resolve(data.params || {});
            }
        }
    });

    function send(method, params = {}, sessionId) {
        const id = nextId + 1;
        nextId = id;
        const payload = { id, method, params };
        if (sessionId) payload.sessionId = sessionId;
        ws.send(JSON.stringify(payload));
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
        });
    }

    function waitFor(method, sessionId, timeout = 30000) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const index = waiters.findIndex((waiter) => waiter.resolve === onEvent);
                if (index >= 0) waiters.splice(index, 1);
                reject(new Error(`Timed out waiting for ${method}`));
            }, timeout);
            const onEvent = (params) => {
                clearTimeout(timer);
                resolve(params);
            };
            waiters.push({ method, sessionId, resolve: onEvent });
        });
    }

    return { ready, send, waitFor, close: () => ws.close() };
}

async function openSession(cdp) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Target.activateTarget", { targetId });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    await cdp.send("DOM.enable", {}, sessionId);
    await cdp.send("CSS.enable", {}, sessionId);
    await cdp.send("Accessibility.enable", {}, sessionId);
    await cdp.send("Network.enable", {}, sessionId);
    await cdp.send("Network.setBlockedURLs", {
        urls: [
            "*://static.cloudflareinsights.com/*",
            "*://*.clarity.ms/*",
            "*://www.googletagmanager.com/*",
            "*://www.google-analytics.com/*",
        ],
    }, sessionId);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
    return sessionId;
}

async function evaluate(cdp, sessionId, expression) {
    const result = await cdp.send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
    }, sessionId);
    if (result.exceptionDetails) {
        const text = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
        throw new Error(text);
    }
    return result.result?.value;
}

async function navigate(cdp, sessionId, url) {
    const loaded = cdp.waitFor("Page.domContentEventFired", sessionId);
    await cdp.send("Page.navigate", { url }, sessionId);
    await loaded;
}

async function key(cdp, sessionId, keyName, modifiers = 0) {
    const codes = { Enter: 13, Escape: 27, Tab: 9 };
    const event = {
        key: keyName,
        code: keyName,
        windowsVirtualKeyCode: codes[keyName] || 0,
        nativeVirtualKeyCode: codes[keyName] || 0,
        modifiers,
    };
    if (keyName === "Enter") {
        event.text = "\r";
        event.unmodifiedText = "\r";
    }
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...event }, sessionId);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...event }, sessionId);
}

async function poll(cdp, sessionId, expression, ready, timeout = 5000) {
    const start = Date.now();
    let value;
    while (Date.now() - start < timeout) {
        value = await evaluate(cdp, sessionId, expression);
        if (ready(value)) return value;
        await sleep(40);
    }
    return value;
}

async function documentRoot(cdp, sessionId) {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0, pierce: true }, sessionId);
    return root.nodeId;
}

async function axForSelector(cdp, sessionId, selector) {
    const rootId = await documentRoot(cdp, sessionId);
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: rootId, selector }, sessionId);
    if (!nodeId) return null;
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId }, sessionId);
    return nodes?.[0] || null;
}

async function externalNames(cdp, sessionId, rootSelector) {
    const rootId = await documentRoot(cdp, sessionId);
    let scopeId = rootId;
    if (rootSelector) {
        const found = await cdp.send("DOM.querySelector", { nodeId: rootId, selector: rootSelector }, sessionId);
        if (!found.nodeId) return [];
        scopeId = found.nodeId;
    }
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
        nodeId: scopeId,
        selector: 'a[target="_blank"]',
    }, sessionId);
    const names = [];
    for (const nodeId of nodeIds) {
        const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId }, sessionId);
        names.push((nodes?.[0]?.name?.value || "").replace(/\s+/g, " ").trim());
    }
    return names;
}

function durationsMs(value) {
    return String(value || "").split(",").map((part) => {
        const token = part.trim();
        const amount = Number.parseFloat(token);
        if (Number.isNaN(amount)) return Number.POSITIVE_INFINITY;
        return token.endsWith("ms") ? amount : amount * 1000;
    });
}

async function checkSkipAndLinks(cdp, sessionId, pageUrl, label) {
    await navigate(cdp, sessionId, pageUrl);
    await evaluate(cdp, sessionId, `document.querySelector(".skip-link").focus({ focusVisible: true })`);
    const top = await evaluate(cdp, sessionId, `document.querySelector(".skip-link").getBoundingClientRect().top`);
    report(`${label} skip link is visible when focused`, top >= 0 && top < 80, `top ${Math.round(top)}`);
    await key(cdp, sessionId, "Enter");
    await sleep(100);
    const active = await evaluate(cdp, sessionId, `({
      id: document.activeElement && document.activeElement.id,
      tabindex: document.activeElement && document.activeElement.getAttribute("tabindex")
    })`);
    report(
        `${label} skip link moves focus to main`,
        active.id === "main" && active.tabindex === "-1",
        JSON.stringify(active),
    );

    const names = await externalNames(cdp, sessionId);
    const missing = names.filter((name) => !/opens in a new window/i.test(name));
    report(
        `${label} external links say they open a new window`,
        names.length > 0 && missing.length === 0,
        missing.length ? missing.slice(0, 3).join(" | ") : `${names.length} links`,
    );
}

async function checkHeaderAndPartnerFocus(cdp, sessionId) {
    const header = await evaluate(cdp, sessionId, `(() => {
      const link = document.querySelector(".site-nav a");
      link.focus({ focusVisible: true });
      const style = getComputedStyle(link);
      const rect = link.getBoundingClientRect();
      const box = document.querySelector(".site-header").getBoundingClientRect();
      const pad = (parseFloat(style.outlineWidth) || 0) + Math.max(parseFloat(style.outlineOffset) || 0, 0);
      const clipped = rect.top - pad < box.top - 0.5
        || rect.bottom + pad > box.bottom + 0.5
        || rect.left - pad < box.left - 0.5
        || rect.right + pad > box.right + 0.5;
      return { clipped, outline: style.outlineStyle, pad: Math.round(pad) };
    })()`);
    report(
        "home header link focus outline stays inside the header",
        header.outline !== "none" && header.clipped === false,
        JSON.stringify(header),
    );

    const photo = await evaluate(cdp, sessionId, `(() => {
      const link = document.querySelector(".partner-photo");
      link.focus({ focusVisible: true });
      const style = getComputedStyle(link);
      return {
        outline: style.outlineStyle,
        width: parseFloat(style.outlineWidth) || 0,
        offset: parseFloat(style.outlineOffset) || 0,
      };
    })()`);
    report(
        "home partner photo focus outline sits inside the cropped photo",
        photo.outline !== "none" && photo.width >= 1 && photo.offset < 0,
        JSON.stringify(photo),
    );
}

async function checkLightbox(cdp, sessionId, pageUrl) {
    await navigate(cdp, sessionId, pageUrl);
    const count = await poll(
        cdp,
        sessionId,
        `document.querySelectorAll('[role="button"][aria-label*="opens full size"]').length`,
        (value) => value > 0,
    );
    report("updates page exposes expandable images to the keyboard", count > 0, `found ${count}`);
    if (!count) return;

    const before = await evaluate(cdp, sessionId, `(() => {
      const image = document.querySelector('[role="button"][aria-label*="opens full size"]');
      image.focus({ focusVisible: true });
      const style = getComputedStyle(image);
      return {
        label: image.getAttribute("aria-label"),
        outline: style.outlineStyle,
        width: parseFloat(style.outlineWidth) || 0,
      };
    })()`);
    report(
        "expandable image shows a focus outline",
        before.outline !== "none" && before.width >= 1,
        `${before.outline} ${before.width}px`,
    );

    await key(cdp, sessionId, "Enter");
    const opened = await poll(cdp, sessionId, `(() => {
      const dialog = document.querySelector(".image-lightbox");
      if (!dialog) return { open: false };
      const caption = document.getElementById(dialog.getAttribute("aria-labelledby"));
      return {
        open: dialog.classList.contains("is-open") && !dialog.hidden,
        role: dialog.getAttribute("role"),
        modal: dialog.getAttribute("aria-modal"),
        hidden: dialog.getAttribute("aria-hidden"),
        name: caption ? caption.textContent : "",
        activeInside: dialog.contains(document.activeElement),
      };
    })()`, (value) => value.open && value.activeInside);
    report(
        "lightbox opens as a named modal dialog",
        opened.role === "dialog" && opened.modal === "true" && opened.hidden === "false" && Boolean(opened.name && opened.name.trim()),
        opened.name || JSON.stringify(opened),
    );
    report("lightbox moves focus inside the dialog", opened.activeInside === true);

    const background = await axForSelector(cdp, sessionId, ".site-nav a");
    report(
        "lightbox hides the rest of the page from assistive tech",
        Boolean(background && background.ignored),
        background ? `ignored ${background.ignored}` : "missing",
    );

    await key(cdp, sessionId, "Tab");
    await sleep(40);
    const afterTab = await evaluate(cdp, sessionId, `document.querySelector(".image-lightbox").contains(document.activeElement)`);
    report("tab stays inside the lightbox", afterTab === true);

    await key(cdp, sessionId, "Tab", 8);
    await sleep(40);
    const afterShift = await evaluate(cdp, sessionId, `document.querySelector(".image-lightbox").contains(document.activeElement)`);
    report("shift tab stays inside the lightbox", afterShift === true);

    await key(cdp, sessionId, "Escape");
    await sleep(50);
    const closed = await evaluate(cdp, sessionId, `({
      open: document.querySelector(".image-lightbox").classList.contains("is-open"),
      label: document.activeElement && document.activeElement.getAttribute("aria-label")
    })`);
    report(
        "escape closes the lightbox and restores focus",
        closed.open === false && closed.label === before.label,
        closed.label || "no focus",
    );

    await evaluate(cdp, sessionId, `document.querySelector('[role="button"][aria-label*="opens full size"]').focus()`);
    await key(cdp, sessionId, "Enter");
    await poll(cdp, sessionId, `document.querySelector(".image-lightbox").classList.contains("is-open")`, (open) => open);
    const point = await evaluate(cdp, sessionId, `(() => {
      const rect = document.querySelector(".image-lightbox").getBoundingClientRect();
      return { x: rect.left + 12, y: rect.top + 12 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
    }, sessionId);
    await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
    }, sessionId);
    await sleep(50);
    const dismissed = await evaluate(cdp, sessionId, `({
      open: document.querySelector(".image-lightbox").classList.contains("is-open"),
      label: document.activeElement && document.activeElement.getAttribute("aria-label")
    })`);
    report(
        "clicking the backdrop closes the lightbox and restores focus",
        dismissed.open === false && dismissed.label === before.label,
        dismissed.label || "no focus",
    );
}

async function checkSearch(cdp, sessionId, pageUrl) {
    await navigate(cdp, sessionId, pageUrl);
    await evaluate(cdp, sessionId, `document.querySelector(".search-toggle").focus({ focusVisible: true })`);
    const outline = await evaluate(cdp, sessionId, `getComputedStyle(document.querySelector(".search-toggle")).outlineStyle`);
    report("search toggle shows a focus outline", outline && outline !== "none", outline || "missing");
    await key(cdp, sessionId, "Enter");
    const opened = await poll(cdp, sessionId, `({
      expanded: document.querySelector(".search-toggle").getAttribute("aria-expanded"),
      active: document.activeElement && document.activeElement.id
    })`, (value) => value.expanded === "true" && value.active === "updates-search");
    report(
        "search toggle opens the field and moves focus there",
        opened.expanded === "true" && opened.active === "updates-search",
        JSON.stringify(opened),
    );

    await cdp.send("Input.insertText", { text: "marathon" }, sessionId);
    const status = await poll(
        cdp,
        sessionId,
        `document.querySelector("#search-status").textContent`,
        (text) => /updates found|No updates found|temporarily unavailable/i.test(text || ""),
    );
    const visible = await evaluate(cdp, sessionId, `document.querySelector("#search-count").textContent`);
    const statusNode = await axForSelector(cdp, sessionId, "#search-status");
    report("search announces a result count", /updates found|No updates found|temporarily unavailable/i.test(status || ""), status || "empty");
    report("search status matches the visible count", status === visible, visible || "empty");
    report("search count is a live status", statusNode?.role?.value === "status", statusNode?.role?.value || "missing");

    const names = await externalNames(cdp, sessionId, "#search-results");
    const missing = names.filter((name) => !/opens in a new window/i.test(name));
    report(
        "search result links say they open a new window",
        names.length > 0 && missing.length === 0,
        missing.length ? missing.slice(0, 2).join(" | ") : `${names.length} links`,
    );

    await evaluate(cdp, sessionId, `document.querySelector(".search-clear").focus()`);
    await key(cdp, sessionId, "Enter");
    await sleep(50);
    const cleared = await evaluate(cdp, sessionId, `({
      status: document.querySelector("#search-status").textContent,
      expanded: document.querySelector(".search-toggle").getAttribute("aria-expanded"),
      focusedSearch: document.activeElement === document.querySelector(".search-toggle")
    })`);
    report(
        "clearing search announces the empty hint and returns focus",
        /two characters/i.test(cleared.status || "") && cleared.expanded === "false" && cleared.focusedSearch === true,
        cleared.status || "empty",
    );
}

async function checkMotion(cdp, sessionId, origin) {
    await navigate(cdp, sessionId, `${origin}/`);
    const before = await evaluate(cdp, sessionId, `({
      duration: getComputedStyle(document.querySelector(".button")).transitionDuration,
      scroll: getComputedStyle(document.documentElement).scrollBehavior
    })`);
    report(
        "buttons animate unless reduced motion is requested",
        durationsMs(before.duration).some((ms) => ms >= 200) && before.scroll === "smooth",
        `${before.duration}, scroll ${before.scroll}`,
    );

    await cdp.send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    }, sessionId);
    const reloaded = cdp.waitFor("Page.loadEventFired", sessionId);
    await cdp.send("Page.reload", { ignoreCache: true }, sessionId);
    await reloaded;
    const after = await evaluate(cdp, sessionId, `({
      duration: getComputedStyle(document.querySelector(".button")).transitionDuration,
      scroll: getComputedStyle(document.documentElement).scrollBehavior
    })`);
    report(
        "reduced motion removes button transition time",
        durationsMs(after.duration).every((ms) => ms <= 1),
        after.duration,
    );
    report("reduced motion turns off smooth scrolling", after.scroll === "auto", after.scroll);

    const rootId = await documentRoot(cdp, sessionId);
    const { nodeId } = await cdp.send("DOM.querySelector", {
        nodeId: rootId,
        selector: ".footer-links .social-link",
    }, sessionId);
    await cdp.send("CSS.forcePseudoState", {
        nodeId,
        forcedPseudoClasses: ["hover", "focus-visible"],
    }, sessionId);
    const transform = await evaluate(cdp, sessionId, `getComputedStyle(document.querySelector(".footer-links .social-link")).transform`);
    report("reduced motion keeps social links from shifting on focus", transform === "none", transform);
}

async function runStep(name, step) {
    try {
        await step();
    } catch (error) {
        report(name, false, error instanceof Error ? error.message : String(error));
    }
}

async function main() {
    if (!skipBuild) buildSite();
    const { server, port } = await startServer();
    const userDataDir = mkdtempSync(path.join(tmpdir(), "dirigo-a11y-"));
    let chrome;
    let cdp;
    try {
        const launched = await launchChrome(userDataDir);
        chrome = launched.chrome;
        const version = await waitForChrome(launched.port);
        cdp = connect(version.webSocketDebuggerUrl);
        await cdp.ready;
        const sessionId = await openSession(cdp);
        const origin = `http://127.0.0.1:${port}`;

        await runStep("home", () => checkSkipAndLinks(cdp, sessionId, `${origin}/`, "home"));
        await runStep("home focus", () => checkHeaderAndPartnerFocus(cdp, sessionId));
        await runStep("join", () => checkSkipAndLinks(cdp, sessionId, `${origin}/join.html`, "join"));
        await runStep("calendar", () => checkSkipAndLinks(cdp, sessionId, `${origin}/calendar/`, "calendar"));
        await runStep("lightbox", () => checkLightbox(cdp, sessionId, `${origin}/updates/`));
        await runStep("search", () => checkSearch(cdp, sessionId, `${origin}/updates/`));
        await runStep("motion", () => checkMotion(cdp, sessionId, origin));
    } finally {
        if (cdp) cdp.close();
        if (chrome) chrome.kill("SIGKILL");
        server.close();
        rmSync(userDataDir, { recursive: true, force: true });
    }

    if (failures.length) {
        console.error(`\n${failures.length} failed.`);
        process.exit(1);
    }
    console.log("\nAll accessibility checks passed.");
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
