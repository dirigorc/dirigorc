(() => {
    const noteText = " (opens in a new tab)";
    const alreadyNamed = /new (tab|window)/i;

    const annotate = (link) => {
        if (!(link instanceof HTMLAnchorElement) || link.target !== "_blank") {
            return;
        }
        if (link.dataset.newTabNote === "true") {
            return;
        }

        const label = link.getAttribute("aria-label");
        if (label) {
            if (!alreadyNamed.test(label)) {
                link.setAttribute("aria-label", `${label.trim()}${noteText}`);
            }
        } else if (!alreadyNamed.test(link.textContent || "")) {
            const note = document.createElement("span");
            note.className = "visually-hidden";
            note.textContent = noteText;
            link.append(note);
        }

        link.dataset.newTabNote = "true";
    };

    const annotateTree = (root) => {
        if (root instanceof HTMLAnchorElement) {
            annotate(root);
        }
        if (root.querySelectorAll) {
            root.querySelectorAll('a[target="_blank"]').forEach(annotate);
        }
    };

    const start = () => {
        annotateTree(document);
        const observer = new MutationObserver((records) => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        annotateTree(node);
                    }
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
