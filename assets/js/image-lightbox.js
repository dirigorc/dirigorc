(() => {
    const imageSelector = ".activity-image, .activity-image-row img, .activity-feature img";
    const focusableSelector = [
        "a[href]",
        "button:not([disabled])",
        "input:not([disabled])",
        "select:not([disabled])",
        "textarea:not([disabled])",
        "[tabindex]:not([tabindex='-1'])",
    ].join(", ");

    const createLightbox = () => {
        const root = document.createElement("div");
        root.className = "image-lightbox";
        root.hidden = true;
        root.setAttribute("role", "dialog");
        root.setAttribute("aria-modal", "true");
        root.setAttribute("aria-hidden", "true");
        root.setAttribute("aria-labelledby", "image-lightbox-caption");

        const closeButton = document.createElement("button");
        closeButton.className = "image-lightbox-close";
        closeButton.type = "button";
        closeButton.setAttribute("aria-label", "Close image");
        closeButton.innerHTML = `
      <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
        <path d="M6.7 5.3a1 1 0 0 1 1.4 0L12 9.2l3.9-3.9a1 1 0 1 1 1.4 1.4L13.4 10.6l3.9 3.9a1 1 0 0 1-1.4 1.4L12 12l-3.9 3.9a1 1 0 0 1-1.4-1.4l3.9-3.9-3.9-3.9a1 1 0 0 1 0-1.4Z" />
      </svg>
    `;

        const image = document.createElement("img");
        image.alt = "";

        const caption = document.createElement("p");
        caption.id = "image-lightbox-caption";

        root.append(closeButton, image, caption);
        document.body.append(root);

        return { root, closeButton, image, caption };
    };

    const focusableInside = (root) => [...root.querySelectorAll(focusableSelector)];

    const init = () => {
        const images = [...document.querySelectorAll(imageSelector)].filter((imageEl) => !imageEl.closest("a"));
        if (!images.length) {
            return;
        }

        const lightbox = createLightbox();
        let trigger = null;
        const inerted = [];

        const setBackgroundInert = (inert) => {
            if (inert) {
                for (const child of document.body.children) {
                    if (child === lightbox.root || child.hasAttribute("inert")) {
                        continue;
                    }
                    child.setAttribute("inert", "");
                    inerted.push(child);
                }
                return;
            }

            while (inerted.length) {
                inerted.pop().removeAttribute("inert");
            }
        };

        const isOpen = () => lightbox.root.classList.contains("is-open");

        const open = (sourceImage) => {
            const label = sourceImage.alt || "Expanded image";
            lightbox.image.alt = "";
            lightbox.image.src = sourceImage.currentSrc || sourceImage.src;
            lightbox.caption.textContent = label;
            trigger = sourceImage;

            setBackgroundInert(true);
            lightbox.root.hidden = false;
            lightbox.root.classList.add("is-open");
            lightbox.root.setAttribute("aria-hidden", "false");
            document.body.classList.add("has-lightbox");
            lightbox.closeButton.focus({ preventScroll: true });
        };

        const close = () => {
            if (!isOpen()) {
                return;
            }

            lightbox.root.classList.remove("is-open");
            lightbox.root.hidden = true;
            lightbox.root.setAttribute("aria-hidden", "true");
            lightbox.image.removeAttribute("src");
            lightbox.caption.textContent = "";
            document.body.classList.remove("has-lightbox");
            setBackgroundInert(false);

            const returnTo = trigger;
            trigger = null;
            if (returnTo && returnTo.isConnected) {
                returnTo.focus({ focusVisible: true });
            }
        };

        const trapTab = (event) => {
            const nodes = focusableInside(lightbox.root);
            if (!nodes.length) {
                event.preventDefault();
                return;
            }

            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            const active = document.activeElement;
            const leavingForward = !event.shiftKey && (active === last || !lightbox.root.contains(active));
            const leavingBackward = event.shiftKey && (active === first || !lightbox.root.contains(active));

            if (leavingForward) {
                event.preventDefault();
                first.focus({ preventScroll: true });
            } else if (leavingBackward) {
                event.preventDefault();
                last.focus({ preventScroll: true });
            }
        };

        images.forEach((imageEl) => {
            const name = imageEl.alt || "View image";
            imageEl.setAttribute("tabindex", "0");
            imageEl.setAttribute("role", "button");
            imageEl.setAttribute("aria-label", `${name} (opens full size)`);

            imageEl.addEventListener("click", () => open(imageEl));
            imageEl.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    open(imageEl);
                }
            });
        });

        lightbox.closeButton.addEventListener("click", close);
        lightbox.root.addEventListener("click", (event) => {
            if (event.target === lightbox.root) {
                close();
            }
        });

        document.addEventListener("keydown", (event) => {
            if (!isOpen()) {
                return;
            }

            if (event.key === "Escape") {
                event.preventDefault();
                close();
                return;
            }

            if (event.key === "Tab") {
                trapTab(event);
            }
        });
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
