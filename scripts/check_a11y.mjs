import { spawn, execFile } from "node:child_process";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import net from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siteRoot = path.join(repoRoot, "_site");
const pages = ["/", "/join.html", "/updates/", "/calendar/"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const bundleEnv = () => {
    const env = { ...process.env };
    const home = env.HOME || "";
    const userBin = path.join(home, ".local/share/gem/ruby/3.2.0/bin");
    if (existsSync(userBin)) {
        env.PATH = `${userBin}${path.delimiter}${env.PATH || ""}`;
    }
    const userBundle = path.join(home, ".local/share/bundle");
    if (!env.BUNDLE_PATH && existsSync(userBundle)) {
        env.BUNDLE_PATH = userBundle;
    }
    return env;
};

const freePort = () => new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});

const contentType = (file) => {
    const types = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".avif": "image/avif",
        ".woff2": "font/woff2",
        ".xml": "application/xml",
    };
    return types[path.extname(file).toLowerCase()] || "application/octet-stream";
};

const startSite = () => new Promise((resolve) => {
    const server = createServer((request, response) => {
        const url = new URL(request.url, "http://127.0.0.1");
        let relative = decodeURIComponent(url.pathname);
        if (relative.endsWith("/")) {
            relative += "index.html";
        }
        const file = path.resolve(siteRoot, `.${relative}`);
        if (!file.startsWith(siteRoot + path.sep) && file !== siteRoot) {
            response.writeHead(403);
            response.end();
            return;
        }
        let target = file;
        if (existsSync(target) && statSync(target).isDirectory()) {
            target = path.join(target, "index.html");
        }
        if (!existsSync(target) || !statSync(target).isFile()) {
            response.writeHead(404);
            response.end();
            return;
        }
        response.writeHead(200, { "content-type": contentType(target) });
        createReadStream(target).pipe(response);
    });
    server.listen(0, "127.0.0.1", () => {
        resolve({ server, port: server.address().port });
    });
});

const chromeBin = () => {
    if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
    const candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ];
    return candidates.find((candidate) => existsSync(candidate)) || "google-chrome";
};

const createClient = (ws) => {
    let next = 0;
    const pending = new Map();
    ws.addEventListener("message", (event) => {
        const message = JSON.parse(event.data);
        if (!message.id || !pending.has(message.id)) {
            return;
        }
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) {
            reject(new Error(message.error.message));
            return;
        }
        resolve(message.result || {});
    });
    return {
        send(method, params = {}, sessionId) {
            const id = ++next;
            const payload = { id, method, params };
            if (sessionId) {
                payload.sessionId = sessionId;
            }
            return new Promise((resolve, reject) => {
                pending.set(id, { resolve, reject });
                ws.send(JSON.stringify(payload));
            });
        },
    };
};

const waitForChrome = async (port) => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
        try {
            const response = await fetch(`http://127.0.0.1:${port}/json/version`);
            if (response.ok) {
                return response.json();
            }
        } catch (error) {
            if (attempt === 49) {
                throw error;
            }
        }
        await sleep(100);
    }
    throw new Error("Chrome DevTools did not start");
};

const keySpec = {
    Tab: { code: "Tab", key: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
    Enter: { code: "Enter", key: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
    Escape: { code: "Escape", key: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
    " ": { code: "Space", key: " ", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 },
};

const buildSite = async () => {
    console.log("Building _site with Jekyll.");
    await execFileAsync("bundle", ["exec", "jekyll", "build"], {
        cwd: repoRoot,
        env: bundleEnv(),
        timeout: 180000,
    });
};

const walkHtml = (root) => {
    const files = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        const full = path.join(root, entry.name);
        if (entry.isDirectory()) {
            files.push(...walkHtml(full));
            continue;
        }
        if (entry.isFile() && entry.name.endsWith(".html")) {
            files.push(full);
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
};

const checkUpdatesMarkup = (html) => {
    if (!/id="search-status"[^>]*role="status"|role="status"[^>]*id="search-status"/.test(html)) {
        throw new Error("updates archive search status is missing role=status");
    }
    if (!/id="search-results"[^>]*role="region"|role="region"[^>]*id="search-results"/.test(html)) {
        throw new Error("updates archive search results is missing role=region");
    }
};

const expectThrow = (fn, label) => {
    try {
        fn();
    } catch (error) {
        return;
    }
    throw new Error(`expected ${label} to fail`);
};

const runStaticChecks = (check) => {
    const keyPages = ["index.html", "join.html", "updates/index.html", "calendar/index.html"];
    for (const page of keyPages) {
        const html = readFileSync(path.join(siteRoot, page), "utf8");
        checkDocument(page, html);
        check(`${page} has skip link, lang, and main focus target`, true);
    }

    const updatesHtml = readFileSync(path.join(siteRoot, "updates/index.html"), "utf8");
    checkUpdatesMarkup(updatesHtml);
    check("updates archive exposes search status and results region", true);

    let skipPages = 0;
    for (const file of walkHtml(siteRoot)) {
        const html = readFileSync(file, "utf8");
        if (!html.includes("skip-link")) {
            continue;
        }
        checkDocument(path.relative(siteRoot, file), html);
        skipPages += 1;
    }
    check(`all ${skipPages} skip-link pages keep skip, lang, and main focus`, skipPages > 0);

    const sample = readFileSync(path.join(siteRoot, "index.html"), "utf8");
    expectThrow(() => checkDocument("index.html", sample.replace('tabindex="-1"', "")), "a missing main tabindex");
    expectThrow(() => checkDocument("index.html", sample.replace('href="#main"', 'href="#content"')), "a broken skip href");
    check("static skip checks reject a missing tabindex and a broken skip href", true);
};

const main = async () => {
    if (!process.argv.includes("--no-build")) {
        await buildSite();
    }
    if (!existsSync(path.join(siteRoot, "index.html"))) {
        throw new Error("Missing _site/index.html. Run without --no-build.");
    }

    const results = [];
    const check = (name, ok, detail = "") => {
        results.push({ name, ok });
        const suffix = detail ? `: ${detail}` : "";
        console.log(`${ok ? "PASS" : "FAIL"} ${name}${suffix}`);
    };

    try {
        runStaticChecks(check);
    } catch (error) {
        check("static accessibility markup", false, error && error.message ? error.message : String(error));
        console.log(`${results.filter((result) => result.ok).length} passed, ${results.filter((result) => !result.ok).length} failed`);
        process.exitCode = 1;
        return;
    }

    const { server, port: sitePort } = await startSite();
    const origin = `http://127.0.0.1:${sitePort}`;
    const debugPort = await freePort();
    const profile = mkdtempSync(path.join(tmpdir(), "a11y-chrome-"));
    const chrome = spawn(chromeBin(), [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${profile}`,
        "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let chromeLog = "";
    chrome.stderr.on("data", (chunk) => {
        chromeLog = `${chromeLog}${chunk}`.slice(-4000);
    });

    try {
        await once(chrome, "spawn").catch((error) => {
            throw new Error("Cannot launch Chrome. Set CHROME_PATH to its executable.", { cause: error });
        });
        const version = await waitForChrome(debugPort);
        const ws = new WebSocket(version.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            ws.addEventListener("open", resolve, { once: true });
            ws.addEventListener("error", reject, { once: true });
        });
        const client = createClient(ws);
        const { targetId } = await client.send("Target.createTarget", { url: "about:blank" });
        const { sessionId } = await client.send("Target.attachToTarget", { targetId, flatten: true });
        const send = (method, params) => client.send(method, params, sessionId);

        const evalValue = async (expression) => {
            const { result, exceptionDetails } = await send("Runtime.evaluate", {
                expression,
                returnByValue: true,
                awaitPromise: true,
            });
            if (exceptionDetails) {
                const text = exceptionDetails.text || exceptionDetails.exception?.description || "Runtime.evaluate failed";
                throw new Error(text);
            }
            return result?.value;
        };

        const press = async (key, modifiers = 0) => {
            const spec = keySpec[key];
            await send("Input.dispatchKeyEvent", { type: "keyDown", modifiers, ...spec });
            await send("Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...spec });
        };

        const goto = async (pagePath) => {
            const url = `${origin}${pagePath}`;
            await send("Page.enable");
            await send("Runtime.enable");
            await send("Page.navigate", { url });
            const started = Date.now();
            while (Date.now() - started < 20000) {
                const info = await evalValue("({ state: document.readyState, path: location.pathname })");
                const pathMatches = pagePath === "/"
                    ? info.path === "/" || info.path === "/index.html"
                    : info.path === pagePath;
                if (info.state === "complete" && pathMatches) {
                    await sleep(30);
                    return;
                }
                await sleep(50);
            }
            throw new Error(`Timed out loading ${pagePath}`);
        };

        const axFor = async (selector) => {
            await send("DOM.enable");
            await send("Accessibility.enable");
            const { root } = await send("DOM.getDocument", { depth: 0 });
            const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
            if (!nodeId) {
                return null;
            }
            const described = await send("DOM.describeNode", { nodeId });
            const backendNodeId = described.node.backendNodeId;
            const { nodes } = await send("Accessibility.getPartialAXTree", { backendNodeId });
            return nodes.find((node) => node.backendDOMNodeId === backendNodeId) || null;
        };

        const outlineOf = async (selector) => evalValue(`(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return null;
            el.focus({ focusVisible: true });
            const style = getComputedStyle(el);
            return { style: style.outlineStyle, width: style.outlineWidth };
        })()`);

        const visibleOutline = (outline) => Boolean(outline) && outline.style !== "none" && outline.width !== "0px";

        for (const pagePath of pages) {
            await goto(pagePath);

            const skip = await evalValue(`(() => {
                const link = document.querySelector("a.skip-link");
                const main = document.getElementById("main");
                if (!link || !main) return { missing: true };
                link.focus();
                const rect = link.getBoundingClientRect();
                const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                return {
                    href: link.getAttribute("href"),
                    tabindex: main.getAttribute("tabindex"),
                    top: rect.top,
                    height: rect.height,
                    hit: hit === link || (hit && link.contains(hit)),
                };
            })()`);
            check(
                `${pagePath} skip link is on screen`,
                skip.href === "#main" && skip.top >= 0 && skip.height > 0 && skip.hit,
                JSON.stringify(skip),
            );
            check(`${pagePath} main can take skip focus`, skip.tabindex === "-1");
            await press("Enter");
            await sleep(40);
            const landed = await evalValue(`(() => {
                const main = document.getElementById("main");
                const style = getComputedStyle(main);
                return {
                    activeId: document.activeElement && document.activeElement.id,
                    outline: style.outlineStyle,
                    width: style.outlineWidth,
                };
            })()`);
            check(`${pagePath} Enter on the skip link focuses main`, landed.activeId === "main", JSON.stringify(landed));
            check(
                `${pagePath} focused main has an outline`,
                landed.outline !== "none" && landed.width !== "0px",
                JSON.stringify(landed),
            );

            const links = await evalValue(`(() => {
                const bad = [];
                const anchors = [...document.querySelectorAll('a[target="_blank"]')];
                for (const anchor of anchors) {
                    const name = (anchor.getAttribute("aria-label") || anchor.innerText || "").replace(/\\s+/g, " ").trim();
                    if (!/new tab/i.test(name)) bad.push((name || anchor.href).slice(0, 90));
                }
                return { total: anchors.length, badCount: bad.length, bad: bad.slice(0, 5) };
            })()`);
            check(
                `${pagePath} new-tab links include "new tab" in the name`,
                links.total > 0 && links.badCount === 0,
                `${links.total} links, ${links.badCount} missing ${JSON.stringify(links.bad)}`,
            );

            const navOutline = await outlineOf(".site-nav a");
            check(`${pagePath} keyboard focus outline on primary nav`, visibleOutline(navOutline), JSON.stringify(navOutline));
        }

        await goto("/");
        const opened = await evalValue(`(() => {
            const trigger = document.querySelector('img[role="button"]');
            if (!trigger) return { missing: true };
            trigger.focus();
            return { label: trigger.getAttribute("aria-label") || "" };
        })()`);
        await press("Enter");
        await sleep(40);
        const dialogState = await evalValue(`(() => {
            const dialog = document.querySelector("dialog.image-lightbox");
            const caption = document.getElementById("image-lightbox-caption");
            return {
                open: Boolean(dialog && dialog.open),
                focusInside: Boolean(dialog && dialog.contains(document.activeElement)),
                caption: caption ? caption.textContent : "",
                active: document.activeElement ? document.activeElement.getAttribute("aria-label") : "",
            };
        })()`);
        const dialogAx = dialogState.open ? await axFor("dialog.image-lightbox") : null;
        const modal = dialogAx?.properties?.some((prop) => prop.name === "modal" && prop.value?.value === true);
        check(
            "home image opens a modal dialog",
            !opened.missing && dialogState.open && dialogState.focusInside && dialogState.caption.length > 0 && dialogAx?.role?.value === "dialog" && modal,
            JSON.stringify({ opened, dialogState, role: dialogAx?.role?.value, modal }),
        );
        check(
            "home dialog name matches the image caption",
            dialogAx?.name?.value === dialogState.caption && dialogState.caption.length > 0,
            JSON.stringify({ ax: dialogAx?.name?.value, caption: dialogState.caption }),
        );

        await press("Tab");
        const afterTab = await evalValue(`document.querySelector("dialog.image-lightbox").contains(document.activeElement)`);
        await press("Tab", 8);
        const afterShift = await evalValue(`document.querySelector("dialog.image-lightbox").contains(document.activeElement)`);
        check("home dialog keeps Tab and Shift+Tab inside", afterTab === true && afterShift === true, JSON.stringify({ afterTab, afterShift }));

        await press("Escape");
        await sleep(40);
        const restored = await evalValue(`(() => {
            const dialog = document.querySelector("dialog.image-lightbox");
            const active = document.activeElement;
            return {
                open: Boolean(dialog && dialog.open),
                role: active ? active.getAttribute("role") : "",
                label: active ? active.getAttribute("aria-label") : "",
            };
        })()`);
        check(
            "home Escape closes the dialog and restores the image button",
            restored.open === false && restored.role === "button" && restored.label === opened.label,
            JSON.stringify({ restored, opened }),
        );

        await evalValue(`document.querySelector('img[role="button"]').focus()`);
        await press(" ");
        await sleep(40);
        const spaced = await evalValue(`(() => {
            const dialog = document.querySelector("dialog.image-lightbox");
            return {
                open: Boolean(dialog && dialog.open),
                focusInside: Boolean(dialog && dialog.contains(document.activeElement)),
            };
        })()`);
        check("home Space opens the dialog and leaves it open", spaced.open === true && spaced.focusInside === true, JSON.stringify(spaced));
        // Chrome defers dialog close events in background tabs.
        await client.send("Target.activateTarget", { targetId });
        const reopened = await evalValue(`(async () => {
            const dialog = document.querySelector("dialog.image-lightbox");
            const photo = document.querySelector('img[role="button"]');
            const closed = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error("Missing dialog close event")), 3000);
                dialog.addEventListener("close", () => {
                    clearTimeout(timer);
                    resolve();
                }, { once: true });
            });
            dialog.querySelector(".image-lightbox-close").click();
            photo.click();
            await closed;
            return dialog.open && dialog.querySelector("img").src === (photo.currentSrc || photo.src)
                && dialog.querySelector("p").textContent === (photo.alt || "Expanded image")
                && document.body.classList.contains("has-lightbox");
        })()`);
        check("rapid reopen preserves the photo, dialog name and scroll lock", reopened);

        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 8, y: 8, button: "left", clickCount: 1 });
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 8, y: 8, button: "left", clickCount: 1 });
        await sleep(40);
        const backdrop = await evalValue(`(() => {
            const dialog = document.querySelector("dialog.image-lightbox");
            return {
                open: Boolean(dialog && dialog.open),
                role: document.activeElement ? document.activeElement.getAttribute("role") : "",
            };
        })()`);
        check(
            "home backdrop click closes the dialog and restores the image button",
            backdrop.open === false && backdrop.role === "button",
            JSON.stringify(backdrop),
        );

        await send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "reduce" }],
        });
        await send("DOM.enable");
        await send("CSS.enable");
        const motionOf = async (selector, pseudo) => {
            const { root } = await send("DOM.getDocument", { depth: 0 });
            const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector });
            await send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: pseudo });
            const value = await evalValue(`(() => {
                const el = document.querySelector(${JSON.stringify(selector)});
                const style = getComputedStyle(el);
                return { transform: style.transform, transition: style.transitionDuration };
            })()`);
            await send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] });
            return value;
        };
        const motionStill = (value) => value
            && value.transform === "none"
            && value.transition.split(",").every((part) => part.trim() === "0s");
        const buttonMotion = await motionOf("a.button", ["hover"]);
        const closeMotion = await motionOf(".image-lightbox-close", ["hover", "focus-visible"]);
        const socialMotion = await motionOf(".footer-links .social-link", ["focus-visible"]);
        check("home reduced motion keeps the join button still", motionStill(buttonMotion), JSON.stringify(buttonMotion));
        check("home reduced motion keeps the lightbox close button still", motionStill(closeMotion), JSON.stringify(closeMotion));
        check("home reduced motion keeps the social link still", motionStill(socialMotion), JSON.stringify(socialMotion));
        await send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
        });

        await goto("/updates/");
        const heading = await evalValue(`(() => {
            const rect = document.querySelector("main h1").getBoundingClientRect();
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`);
        for (const type of ["mousePressed", "mouseReleased"]) {
            await send("Input.dispatchMouseEvent", { type, ...heading, button: "left", clickCount: 1 });
        }
        const pointerFocus = await evalValue(`document.activeElement.id === "main"
            && getComputedStyle(document.activeElement).outlineStyle === "none"`);
        check("clicking the Updates heading does not outline the page", pointerFocus);

        // Return to keyboard modality after the heading click.
        await press("Tab");
        const toggleOutline = await outlineOf(".search-toggle");
        check("updates search toggle has a focus outline", visibleOutline(toggleOutline), JSON.stringify(toggleOutline));
        await evalValue(`document.querySelector(".search-toggle").click()`);
        const expanded = await evalValue(`document.querySelector(".search-toggle").getAttribute("aria-expanded")`);
        check("updates search toggle expands the panel", expanded === "true");
        const cleared = await evalValue(`(async () => {
            const input = document.querySelector("#updates-search");
            const results = document.querySelector("#search-results");
            const originalFetch = window.fetch;
            let finish;
            window.fetch = () => new Promise(resolve => { finish = resolve; });
            input.value = "pending";
            input.form.requestSubmit();
            window.fetch = originalFetch;
            document.querySelector(".search-clear").click();
            const status = document.querySelector("#search-status");
            const before = status.textContent;
            finish({ ok: true, json: async () => [] });
            await new Promise(resolve => setTimeout(resolve, 0));
            return results.hidden && results.getAttribute("aria-busy") === "false"
                && !document.querySelector(".updates-default-view").hidden
                && document.activeElement.matches(".search-toggle") && before === status.textContent;
        })()`);
        check("clearing search ignores a late index response and restores focus", cleared);
        const panelHidden = await evalValue(`document.querySelector("#updates-search-panel").hidden`);
        const clearedStatus = await axFor("#search-status");
        check(
            "search status stays accessible after Clear search hides the panel",
            panelHidden && clearedStatus?.ignored === false && clearedStatus.role?.value === "status",
            JSON.stringify({ panelHidden, ignored: clearedStatus?.ignored, role: clearedStatus?.role?.value }),
        );

        await goto("/updates/");
        await evalValue(`document.querySelector(".search-toggle").click()`);
        await evalValue(`(() => {
            const input = document.querySelector("#updates-search");
            input.focus();
            input.value = "marathon";
            input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        let countText = "";
        const searchStarted = Date.now();
        while (Date.now() - searchStarted < 5000) {
            countText = await evalValue(`document.querySelector("#search-count").textContent.trim()`);
            if (/updates found\.|update found\./.test(countText)) {
                break;
            }
            await sleep(80);
        }
        const search = await evalValue(`(() => {
            const results = document.querySelector("#search-results");
            const count = document.querySelector("#search-count").textContent.trim();
            const cards = results.querySelectorAll("article.search-result").length;
            const bad = [];
            const anchors = [...results.querySelectorAll('a[target="_blank"]')];
            for (const anchor of anchors) {
                const name = (anchor.getAttribute("aria-label") || anchor.innerText || "").replace(/\\s+/g, " ").trim();
                if (!/new tab/i.test(name)) bad.push(name.slice(0, 80));
            }
            const status = document.querySelector("#search-status").textContent.trim();
            return { count, status, hidden: results.hidden, cards, linkCount: anchors.length, badCount: bad.length, bad: bad.slice(0, 3) };
        })()`);
        const countMatch = /^(\d+) updates found\.$/.exec(search.count) || /^1 update found\.$/.exec(search.count);
        const announced = countMatch ? (countMatch[1] ? Number(countMatch[1]) : 1) : null;
        const countAx = await axFor("#search-status");
        const resultsAx = await axFor("#search-results");
        check(
            "updates search announces a status count",
            countAx?.role?.value === "status" && announced > 0 && announced === search.cards && search.hidden === false,
            JSON.stringify({ role: countAx?.role?.value, name: countAx?.name?.value, search }),
        );
        const live = countAx?.properties?.find((prop) => prop.name === "live")?.value?.value;
        const atomic = countAx?.properties?.find((prop) => prop.name === "atomic")?.value?.value;
        check(
            "updates search status is a polite atomic live region matching the visible count",
            live === "polite" && atomic === true && search.status === search.count,
            JSON.stringify({ live, atomic, status: search.status, text: search.count }),
        );
        check(
            "updates search results expose a named region",
            resultsAx?.role?.value === "region" && /search results/i.test(resultsAx?.name?.value || ""),
            JSON.stringify({ role: resultsAx?.role?.value, name: resultsAx?.name?.value }),
        );
        check(
            "updates search result links name the new tab",
            search.linkCount > 0 && search.badCount === 0,
            JSON.stringify({ linkCount: search.linkCount, bad: search.bad }),
        );

        const editable = await evalValue(`(async () => {
            const input = document.querySelector("#updates-search");
            const edit = async value => {
                input.value = value;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                await new Promise(resolve => setTimeout(resolve, 250));
            };
            await edit("Back ");
            const preserved = input.value === "Back ";
            await edit("");
            return preserved && document.activeElement === input
                && !document.querySelector("#updates-search-panel").hidden
                && document.querySelector("#search-results").hidden
                && !new URL(location.href).searchParams.has("q");
        })()`);
        check("editing preserves word spaces and deleting the query keeps input focus", editable);

        ws.close();
    } catch (error) {
        console.error(error && error.stack ? error.stack : error);
        if (chromeLog.trim()) {
            console.error(chromeLog.trim());
        }
        results.push({ name: "checker finished", ok: false });
    } finally {
        if (chrome.exitCode === null && chrome.signalCode === null && chrome.pid) {
            const exited = once(chrome, "exit");
            chrome.kill();
            await exited;
        }
        await new Promise((resolve) => server.close(resolve));
        rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    }

    const failed = results.filter((result) => !result.ok).length;
    console.log(`${results.length - failed} passed, ${failed} failed`);
    if (failed > 0) {
        process.exitCode = 1;
    }
};

main().catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
});
