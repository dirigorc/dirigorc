(() => {
    const imageSelector = ".activity-image, .activity-image-row img, .activity-feature img";

    const createLightbox = () => {
        const root = document.createElement("dialog");
        root.className = "image-lightbox";
        root.setAttribute("aria-label", "Expanded image");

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

        root.appendChild(closeButton);
        root.appendChild(image);
        root.appendChild(caption);
        document.body.appendChild(root);

        return { root, closeButton, image, caption };
    };

    const init = () => {
        const images = document.querySelectorAll(imageSelector);
        if (!images.length) {
            return;
        }

        const lightbox = createLightbox();
        let lastTrigger = null;

        const open = (sourceImage) => {
            lastTrigger = sourceImage;
            lightbox.image.src = sourceImage.currentSrc || sourceImage.src;
            lightbox.image.alt = sourceImage.alt || "Expanded image";
            lightbox.caption.textContent = sourceImage.alt || "";

            if (sourceImage.alt) {
                lightbox.root.setAttribute("aria-labelledby", lightbox.caption.id);
                lightbox.root.removeAttribute("aria-label");
            } else {
                lightbox.root.setAttribute("aria-label", "Expanded image");
                lightbox.root.removeAttribute("aria-labelledby");
            }

            document.body.classList.add("has-lightbox");
            lightbox.root.showModal();
            lightbox.closeButton.focus();
        };

        const close = () => {
            if (lightbox.root.open) {
                lightbox.root.close();
            }
        };

        images.forEach((imageEl) => {
            if (imageEl.closest("a")) {
                return;
            }

            imageEl.setAttribute("tabindex", "0");
            imageEl.setAttribute("role", "button");
            imageEl.setAttribute("aria-haspopup", "dialog");
            imageEl.setAttribute("aria-label", (imageEl.alt || "View image") + " (opens full size)");

            imageEl.addEventListener("click", () => open(imageEl));
            imageEl.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    open(imageEl);
                }
            });
        });

        const focusableIn = (root) => [...root.querySelectorAll(
            'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )].filter((el) => el.getClientRects().length);

        lightbox.closeButton.addEventListener("click", close);

        lightbox.root.addEventListener("click", (event) => {
            if (event.target === lightbox.root) {
                close();
            }
        });

        lightbox.root.addEventListener("keydown", (event) => {
            if (event.key !== "Tab" || !lightbox.root.open) {
                return;
            }

            const nodes = focusableIn(lightbox.root);
            if (!nodes.length) {
                event.preventDefault();
                lightbox.closeButton.focus();
                return;
            }

            const first = nodes[0];
            const last = nodes[nodes.length - 1];
            const active = document.activeElement;
            if (event.shiftKey && (active === first || !lightbox.root.contains(active))) {
                event.preventDefault();
                last.focus();
                return;
            }
            if (!event.shiftKey && (active === last || !lightbox.root.contains(active))) {
                event.preventDefault();
                first.focus();
            }
        });

        lightbox.root.addEventListener("close", () => {
            lightbox.image.removeAttribute("src");
            lightbox.caption.textContent = "";
            document.body.classList.remove("has-lightbox");
            if (lastTrigger && typeof lastTrigger.focus === "function") {
                lastTrigger.focus();
            }
        });
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
