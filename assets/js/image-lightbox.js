(() => {
    const imageSelector = ".activity-image, .activity-image-row img, .activity-feature img";

    const createLightbox = () => {
        const root = document.createElement("dialog");
        root.className = "image-lightbox";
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

    const init = () => {
        const images = document.querySelectorAll(imageSelector);
        if (!images.length) {
            return;
        }

        const lightbox = createLightbox();

        const open = (sourceImage) => {
            const label = sourceImage.alt || "Expanded image";
            lightbox.image.src = sourceImage.currentSrc || sourceImage.src;
            lightbox.image.alt = "";
            lightbox.caption.textContent = label;
            document.body.classList.add("has-lightbox");
            if (!lightbox.root.open) {
                lightbox.root.showModal();
            }
            lightbox.closeButton.focus();
        };

        const close = () => {
            if (lightbox.root.open) {
                lightbox.root.close();
            }
        };

        lightbox.root.addEventListener("close", () => {
            // The close event can arrive after another photo has opened.
            if (lightbox.root.open) {
                return;
            }

            lightbox.image.removeAttribute("src");
            lightbox.caption.textContent = "";
            document.body.classList.remove("has-lightbox");
        });

        let spaceTarget = null;

        images.forEach((imageEl) => {
            if (imageEl.closest("a")) {
                return;
            }

            imageEl.setAttribute("tabindex", "0");
            imageEl.setAttribute("role", "button");
            imageEl.setAttribute("aria-haspopup", "dialog");
            imageEl.setAttribute("aria-label", `${imageEl.alt || "View image"} (opens full size)`);

            imageEl.addEventListener("click", () => open(imageEl));
            imageEl.addEventListener("keydown", (event) => {
                if (event.key === "Enter") {
                    event.preventDefault();
                    open(imageEl);
                    return;
                }
                if (event.key === " ") {
                    event.preventDefault();
                    spaceTarget = imageEl;
                }
            });
            imageEl.addEventListener("keyup", (event) => {
                if (event.key !== " " || spaceTarget !== imageEl) {
                    return;
                }
                event.preventDefault();
                spaceTarget = null;
                open(imageEl);
            });
        });

        const focusableSelector = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

        const trapTab = (event) => {
            if (event.key !== "Tab" || !lightbox.root.open) {
                return;
            }

            const items = [...lightbox.root.querySelectorAll(focusableSelector)].filter((el) => el.getClientRects().length > 0);
            const first = items[0] || lightbox.closeButton;
            const last = items[items.length - 1] || lightbox.closeButton;
            const active = document.activeElement;
            const leavingForward = !event.shiftKey && (active === last || !lightbox.root.contains(active));
            const leavingBackward = event.shiftKey && (active === first || !lightbox.root.contains(active));
            if (!leavingForward && !leavingBackward) {
                return;
            }

            event.preventDefault();
            (leavingBackward ? last : first).focus();
        };

        lightbox.closeButton.addEventListener("click", close);

        lightbox.root.addEventListener("click", (event) => {
            if (event.target === lightbox.root) {
                close();
            }
        });
        lightbox.root.addEventListener("keydown", trapTab);
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
