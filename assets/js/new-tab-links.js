(() => {
    const cue = "opens in a new window";
    const pattern = /opens in a new (tab|window)/i;

    const alreadyNamed = (link) => {
        const label = link.getAttribute("aria-label");
        if (label) {
            return pattern.test(label);
        }
        return pattern.test(link.textContent || "");
    };

    const mark = (link) => {
        if (!(link instanceof HTMLAnchorElement) || link.target !== "_blank" || alreadyNamed(link)) {
            return;
        }

        const label = link.getAttribute("aria-label");
        if (label) {
            link.setAttribute("aria-label", `${label} (${cue})`);
            return;
        }

        const span = document.createElement("span");
        span.className = "visually-hidden";
        span.textContent = ` (${cue})`;
        link.append(span);
    };

    const scan = (root) => {
        if (!(root instanceof Element)) {
            return;
        }
        if (root instanceof HTMLAnchorElement) {
            mark(root);
        }
        root.querySelectorAll('a[target="_blank"]').forEach(mark);
    };

    const start = () => {
        scan(document.body);
        const observer = new MutationObserver((records) => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    scan(node);
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
    } else {
        start();
    }
})();
