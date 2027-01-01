// The reader's own script. It runs in an isolated content world in every
// reflowable resource, so the publication's scripts can't see or call it,
// and it keeps running when publication scripts are turned off.
//
// It lays the resource out in CSS columns, one screen per page, moves
// between pages when the native side asks, and reports input (taps,
// swipes, keys and the scroll wheel) as messages. The native side owns all
// navigation decisions; this script only does what it's told and answers
// with the resulting page state.

/** Options the native side passes to `paginate`. */
interface PaginateOptions {
    /** `reflowable` text in columns, or a `fixed` page scaled to fit. */
    layout: "reflowable" | "fixed";
    /** Columns per screen, or 0 to pick 1 or 2 from the viewport's shape. */
    columns: number;
    /** The horizontal page margin, in CSS pixels. */
    margin: number;
    /** The vertical page margin, in CSS pixels. */
    verticalMargin: number;
    /** Tags every reply, so the native side can drop stale ones. */
    generation: number;
}

/** What every command answers with. */
interface PageState {
    page: number;
    pageCount: number;
    /** Progress through the resource, from 0 to 1, at the start of the page. */
    progression: number;
    generation: number;
}

type Message =
    | { type: "tap"; zone: "left" | "center" | "right" }
    | { type: "swipe"; direction: "left" | "right" }
    | { type: "key"; key: "left" | "right" | "up" | "down" | "next" | "previous" | "home" | "end" }
    | { type: "wheel"; direction: "next" | "previous" }
    | ({ type: "layout" } & PageState);

interface MessageHandler {
    postMessage(message: Message): void;
}

const ChekReader = (() => {
    const options: PaginateOptions = {
        layout: "reflowable",
        columns: 1,
        margin: 0,
        verticalMargin: 0,
        generation: 0,
    };
    /** The reader's margin preference, multiplying `options.margin`. */
    let marginScale = 1;
    let page = 0;
    let pageCount = 1;
    let pageWidth = window.innerWidth;
    let paginated = false;

    function post(message: Message): void {
        const handler = (window as unknown as { webkit?: { messageHandlers?: Record<string, MessageHandler> } })
            .webkit?.messageHandlers?.chekReader;
        handler?.postMessage(message);
    }

    function root(): HTMLElement {
        return document.documentElement;
    }

    function state(): PageState {
        return {
            page,
            pageCount,
            progression: pageCount > 0 ? page / pageCount : 0,
            generation: options.generation,
        };
    }

    function setImportant(element: HTMLElement, property: string, value: string): void {
        element.style.setProperty(property, value, "important");
    }

    /** Media can't be split across columns, so it's kept within one page. */
    function installMediaStyle(columnHeight: number): void {
        const id = "chek-reader-media";
        let style = document.getElementById(id) as HTMLStyleElement | null;
        if (!style) {
            style = document.createElement("style");
            style.id = id;
            (document.head ?? root()).appendChild(style);
        }
        style.textContent = `
            img, svg, video, canvas, iframe, object, embed {
                max-width: 100% !important;
                max-height: ${columnHeight}px !important;
                object-fit: contain;
                break-inside: avoid;
            }
        `;
    }

    function applyReflowable(): void {
        const width = window.innerWidth;
        const height = window.innerHeight;
        const columns = options.columns > 0
            ? Math.round(options.columns)
            : (width > height && width >= 900 ? 2 : 1);
        // Lines past about 36em, some 75 characters, are tiring to follow,
        // so wide screens such as an iPad's widen the margins instead. In
        // ems, so larger text still gets longer lines.
        const fontSize = Number.parseFloat(getComputedStyle(document.body ?? root()).fontSize) || 16;
        const longestLine = fontSize * 36;
        const margin = Math.max(
            0,
            Math.min(options.margin * marginScale, width / 4),
            (width / columns - longestLine) / 2
        );
        const verticalMargin = Math.max(0, Math.min(options.verticalMargin, height / 4));
        const html = root();
        // The body holds the columns and the root scrolls across the ones
        // that overflow.
        const container = document.body ?? html;

        setImportant(html, "margin", "0");
        setImportant(html, "padding", "0");
        setImportant(html, "height", `${height}px`);
        setImportant(html, "max-width", "none");
        setImportant(html, "overflow", "visible");
        // Touches never pan the web view between columns: page turns are
        // native, and the script scrolls to each page itself.
        setImportant(html, "touch-action", "none");

        // Each page is one viewport wide: `columns` columns separated and
        // edged by `margin`, so column k of page p starts at p * width + margin.
        setImportant(container, "box-sizing", "border-box");
        setImportant(container, "width", `${width}px`);
        setImportant(container, "max-width", "none");
        setImportant(container, "height", `${height}px`);
        setImportant(container, "margin", "0");
        setImportant(container, "padding", `${verticalMargin}px ${margin}px`);
        setImportant(container, "column-count", String(columns));
        // WebKit treats a single column with an automatic width as no
        // columns at all and lets the text run down the page, so the width
        // is given too.
        setImportant(container, "column-width", `${Math.max(1, (width - 2 * margin * columns) / columns)}px`);
        setImportant(container, "column-gap", `${2 * margin}px`);
        setImportant(container, "column-fill", "auto");
        setImportant(container, "overflow", "visible");
        installMediaStyle(height - 2 * verticalMargin);
        pageWidth = width;
    }

    /** Scales a fixed-layout page to fit, centered, using its viewport size. */
    function applyFixed(): void {
        const width = window.innerWidth;
        const height = window.innerHeight;
        const size = declaredViewport() ?? { width: root().scrollWidth || width, height: root().scrollHeight || height };
        const scale = Math.min(width / size.width, height / size.height);
        const html = root();
        setImportant(html, "width", `${size.width}px`);
        setImportant(html, "height", `${size.height}px`);
        setImportant(html, "overflow", "hidden");
        setImportant(html, "transform-origin", "0 0");
        const x = (width - size.width * scale) / 2;
        const y = (height - size.height * scale) / 2;
        setImportant(html, "transform", `translate(${x}px, ${y}px) scale(${scale})`);
        if (document.body) {
            setImportant(document.body, "margin", "0");
        }
        pageWidth = width;
    }

    function declaredViewport(): { width: number; height: number } | null {
        const content = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? "";
        const values = new Map<string, number>();
        for (const part of content.split(/[,;]/)) {
            const [key, value] = part.split("=").map((piece) => piece.trim().toLowerCase());
            const number = Number.parseFloat(value ?? "");
            if (key && Number.isFinite(number) && number > 0) {
                values.set(key, number);
            }
        }
        const width = values.get("width");
        const height = values.get("height");
        return width && height ? { width, height } : null;
    }

    function measure(): void {
        if (options.layout === "fixed") {
            pageCount = 1;
            page = 0;
            return;
        }
        // The last page may hold fewer columns, so round up. One pixel of
        // slack absorbs subpixel widths that would otherwise add a blank page.
        // The room kept for the last page is cleared first, so it never
        // counts as content.
        setImportant(root(), "min-width", "0");
        pageCount = Math.max(1, Math.ceil((Math.max(scrollExtent(), contentExtent()) - 1) / pageWidth));
        page = Math.min(page, pageCount - 1);
        // The last column ends a margin short of its page's edge, and the
        // engine stops scrolling where the content does, so the last page
        // would stop short by that margin and show the one before at its
        // edge. The root is made wide enough to scroll a whole page.
        setImportant(root(), "min-width", `${pageCount * pageWidth}px`);
    }

    function scrollExtent(): number {
        return (document.scrollingElement ?? root()).scrollWidth;
    }

    /**
     * How far the content reaches from the start of the first page, in the
     * direction pages advance, measured from the content itself so it
     * doesn't depend on how the engine reports scroll sizes.
     */
    function contentExtent(): number {
        const body = document.body;
        if (!body) {
            return 0;
        }
        const range = document.createRange();
        range.selectNodeContents(body);
        const rect = range.getBoundingClientRect();
        const scroller = document.scrollingElement ?? root();
        return isRightToLeft()
            ? window.innerWidth - rect.left - scroller.scrollLeft
            : rect.right + scroller.scrollLeft;
    }

    /** Diagnostics for the tests: the sizes the page count came from. */
    function metrics(): Record<string, unknown> {
        const scroller = document.scrollingElement ?? root();
        const body = document.body;
        const last = body?.lastElementChild?.getBoundingClientRect();
        return {
            scrollExtent: scrollExtent(),
            contentExtent: contentExtent(),
            scrollLeft: scroller.scrollLeft,
            pageWidth,
            scrollHeight: scroller.scrollHeight,
            compatMode: document.compatMode,
            columnCount: body ? getComputedStyle(body).columnCount : null,
            bodyHeight: body?.getBoundingClientRect().height,
            last: last ? [last.left, last.top, last.right, last.bottom] : null,
        };
    }

    /** Right-to-left text lays its columns out from the right, with negative scroll offsets. */
    function isRightToLeft(): boolean {
        return getComputedStyle(root()).direction === "rtl";
    }

    function scrollToPage(): void {
        const scroller = document.scrollingElement ?? root();
        scroller.scrollLeft = (isRightToLeft() ? -1 : 1) * page * pageWidth;
        scroller.scrollTop = 0;
    }

    async function waitForContent(): Promise<void> {
        await document.fonts?.ready;
        const pending = Array.from(document.images)
            .filter((image) => !image.complete)
            .map((image) => image.decode().catch(() => undefined));
        // A broken or slow image mustn't hold the page back for long.
        await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, 500))]);
    }

    /** Lays the resource out and moves to its first page. */
    async function paginate(next: PaginateOptions): Promise<PageState> {
        Object.assign(options, next);
        await waitForContent();
        page = 0;
        relayoutNow();
        paginated = true;
        return state();
    }

    /**
     * Lays the resource out again, for example after a resize, keeping the
     * text at the start of the page on screen.
     */
    function relayout(generation: number): PageState {
        options.generation = generation;
        const anchor = options.layout === "reflowable" ? pinned ?? locate() : null;
        const progression = state().progression;
        relayoutNow();
        return restore(anchor, progression, generation);
    }

    function relayoutNow(): void {
        if (options.layout === "fixed") {
            applyFixed();
        } else {
            applyReflowable();
        }
        measure();
        scrollToPage();
    }

    /**
     * The text a relayout keeps on screen. It's kept across relayouts, so
     * several in a row don't drift, and cleared when the reader moves.
     */
    let pinned: { highlight: string; before: string } | null = null;

    function goToPage(target: number, generation: number): PageState {
        pinned = null;
        return showPage(target, generation);
    }

    function showPage(target: number, generation: number): PageState {
        options.generation = generation;
        page = Math.max(0, Math.min(pageCount - 1, Math.floor(target)));
        scrollToPage();
        return state();
    }

    function goToLastPage(generation: number): PageState {
        return goToPage(pageCount - 1, generation);
    }

    function goToProgression(progression: number, generation: number): PageState {
        const clamped = Math.max(0, Math.min(1, progression));
        return goToPage(Math.floor(clamped * pageCount + 1e-6), generation);
    }

    /** The page a box on screen is on, counted in the direction pages advance. */
    function pageOf(rect: DOMRect): number {
        const scroller = document.scrollingElement ?? root();
        const offset = isRightToLeft()
            ? window.innerWidth - rect.right - scroller.scrollLeft
            : rect.left + scroller.scrollLeft;
        return Math.max(0, Math.min(pageCount - 1, Math.floor(Math.max(0, offset) / pageWidth)));
    }

    /** Moves to the page holding the element with `id`. Returns null when there's none. */
    function goToFragment(id: string, generation: number): PageState | null {
        const element = document.getElementById(id) ?? document.getElementsByName(id)[0];
        if (!element) {
            return null;
        }
        return goToPage(pageOf(element.getBoundingClientRect()), generation);
    }

    // MARK: Text anchors

    /** How much text on each side of a position identifies it. */
    const anchorLength = 32;

    interface TextIndex {
        text: string;
        nodes: { node: Text; start: number }[];
    }

    // Every page turn asks for the text on the page, and walking a long
    // chapter takes longer than turning it, so the walk is kept until the
    // document changes.
    let indexed: TextIndex | null = null;
    const changes = new MutationObserver(() => (indexed = null));
    changes.observe(document, { childList: true, characterData: true, subtree: true });

    /** The visible text of the document as one string, with each text node's start. */
    function textIndex(): TextIndex {
        // A change made in this same turn of the event loop hasn't been delivered yet.
        if (changes.takeRecords().length > 0) {
            indexed = null;
        }
        return (indexed ??= readText());
    }

    function readText(): TextIndex {
        const nodes: { node: Text; start: number }[] = [];
        let text = "";
        const walker = document.createTreeWalker(document.body ?? root(), NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => {
                const parent = node.parentElement;
                return parent && !parent.closest("script, style, head") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            },
        });
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            nodes.push({ node: node as Text, start: text.length });
            text += node.nodeValue ?? "";
        }
        return { text, nodes };
    }

    /** Collapses runs of whitespace, so anchors survive reformatting. */
    function normalized(text: string): string {
        return text.replace(/\s+/g, " ");
    }

    /**
     * The text at the start of the current page, with some text before it,
     * so the same spot can be found after the layout changes.
     */
    function locate(): { before: string; highlight: string; after: string } | null {
        const { text, nodes } = textIndex();
        if (nodes.length === 0) {
            return null;
        }
        // Text almost always runs forward from page to page, so where this
        // page's begins is found by halving.
        let low = 0;
        let high = nodes.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            // Nodes that show nothing don't say which way to go, so ask the next that does.
            let asked = middle;
            let last = -1;
            while (asked < high && (last = lastPageOf(nodes[asked]!.node)) < 0) {
                asked += 1;
            }
            if (last >= page || asked === high) {
                high = middle;
            } else {
                low = asked + 1;
            }
        }
        /** Where text on this page starts in the nodes from `from` up to `to`, or if `later`, text on any page after it. */
        const search = (from: number, to: number, later = false) => {
            for (let index = from; index < to; index += 1) {
                const { node, start } = nodes[index]!;
                if (lastPageOf(node) < page) {
                    continue;
                }
                const character = firstCharacter(node);
                if (later || character.page === page) {
                    return start + character.index;
                }
            }
            return undefined;
        };
        // Columns in a table and boxes set to one side run back and forth,
        // so look a little before it too. Text placed far from its turn can
        // mislead the halving: then every node is looked at.
        const found = search(Math.max(0, low - 50), Math.min(nodes.length, low + 50))
            ?? search(0, nodes.length)
            ?? search(0, nodes.length, true);
        if (found === undefined) {
            return null;
        }
        let offset = found;
        // Start at a word, not in the middle of one.
        while (offset < text.length && /\s/.test(text[offset] ?? "")) {
            offset += 1;
        }
        return {
            before: normalized(text.slice(Math.max(0, offset - anchorLength), offset)),
            highlight: normalized(text.slice(offset, offset + anchorLength)),
            after: normalized(text.slice(offset + anchorLength, offset + 2 * anchorLength)),
        };
    }

    /** The last page a text node reaches, or -1 when it shows nothing. */
    function lastPageOf(node: Text): number {
        if (!node.nodeValue?.trim()) {
            return -1;
        }
        const range = document.createRange();
        range.selectNodeContents(node);
        let last = -1;
        for (const rect of range.getClientRects()) {
            if (rect.width > 0) {
                last = Math.max(last, pageOf(rect));
            }
        }
        return last;
    }

    /** The first character of a text node that's on this page or later, and its page. */
    function firstCharacter(node: Text): { index: number; page: number | undefined } {
        const range = document.createRange();
        const pageAt = (index: number) => {
            range.setStart(node, index);
            range.setEnd(node, index + 1);
            const rect = range.getClientRects()[0];
            return rect && pageOf(rect);
        };
        let low = 0;
        let high = (node.nodeValue?.length ?? 1) - 1;
        while (low < high) {
            const middle = (low + high) >> 1;
            const at = pageAt(middle);
            if (at !== undefined && at >= page) {
                high = middle;
            } else {
                low = middle + 1;
            }
        }
        return { index: low, page: pageAt(low) };
    }

    /** Where the character at `index` of `normalized(text)` is in `text` itself. */
    function rawOffset(text: string, index: number): number {
        let dropped = 0;
        for (const run of text.matchAll(/\s{2,}/g)) {
            if (run.index - dropped >= index) {
                break;
            }
            dropped += run[0].length - 1;
        }
        return index + dropped;
    }

    /** Every index of `target` in `text`, up to a bound. */
    function occurrences(text: string, target: string): number[] {
        const found: number[] = [];
        for (let index = text.indexOf(target); index >= 0 && found.length < 1000; index = text.indexOf(target, index + 1)) {
            found.push(index);
        }
        return found;
    }

    /**
     * Moves to the page holding `highlight`, preferring occurrences that
     * follow `before`, and of those the one nearest `near`, a progression
     * through the resource. Returns null when the text isn't in the resource.
     */
    function goToText(highlight: string, before: string, generation: number, near?: number): PageState | null {
        const { text, nodes } = textIndex();
        const flat = normalized(text);
        const target = normalized(highlight);
        if (!target.trim()) {
            return null;
        }
        const context = normalized(before);
        const withContext = context ? occurrences(flat, context + target).map((index) => index + context.length) : [];
        const candidates = withContext.length > 0 ? withContext : occurrences(flat, target);
        if (candidates.length === 0) {
            return null;
        }
        // Repeated text, such as a refrain, matches in several places.
        const goal = near !== undefined && Number.isFinite(near) && near >= 0 ? Math.min(near, 1) * flat.length : 0;
        const found = candidates.reduce((best, index) => Math.abs(index - goal) < Math.abs(best - goal) ? index : best);
        const offset = rawOffset(text, found);
        const entry = [...nodes].reverse().find(({ start }) => start <= offset);
        if (!entry) {
            return null;
        }
        const range = document.createRange();
        const within = Math.min(offset - entry.start, Math.max(0, (entry.node.nodeValue?.length ?? 1) - 1));
        range.setStart(entry.node, within);
        range.setEnd(entry.node, Math.min(within + 1, entry.node.nodeValue?.length ?? 0));
        const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
        const state = showPage(pageOf(rect), generation);
        pinned = { highlight, before };
        return state;
    }

    // MARK: Preferences

    /** Reading settings the native side applies to every resource. */
    interface Preferences {
        /** Text size relative to the publication's, where 1 is unchanged. */
        fontScale: number;
        /** `default` keeps the publication's colors. */
        theme: "default" | "light" | "sepia" | "dark";
        /** `default` keeps the publication's fonts. */
        font?: "default" | "serif" | "sans";
        /** Line height as a multiple of the text size; 0 keeps the publication's. */
        lineHeight?: number;
        /** Multiplies the page margins; 1 keeps the standard ones. */
        marginScale?: number;
    }

    const fonts: Record<Exclude<NonNullable<Preferences["font"]>, "default">, string> = {
        serif: `ui-serif, "New York", Georgia, serif`,
        sans: `system-ui, -apple-system, "Helvetica Neue", sans-serif`,
    };

    const themes: Record<Exclude<Preferences["theme"], "default">, { text: string; background: string; link: string }> = {
        light: { text: "#1d1d1f", background: "#ffffff", link: "#0b57d0" },
        sepia: { text: "#4b3a26", background: "#f5ecd9", link: "#7a4b12" },
        dark: { text: "#e8e6e3", background: "#121212", link: "#8ab4f8" },
    };

    /** Applies `preferences`, lays the resource out again and keeps the reading position. */
    function setPreferences(preferences: Preferences, generation: number): PageState {
        const anchor = paginated ? pinned ?? locate() : null;
        const progression = state().progression;
        const id = "chek-reader-preferences";
        let style = document.getElementById(id) as HTMLStyleElement | null;
        if (!style) {
            style = document.createElement("style");
            style.id = id;
            (document.head ?? root()).appendChild(style);
        }
        const scale = Math.max(0.5, Math.min(3, Number.isFinite(preferences.fontScale) ? preferences.fontScale : 1));
        const theme = preferences.theme === "default" ? null : themes[preferences.theme];
        const font = preferences.font && preferences.font !== "default" ? fonts[preferences.font] : null;
        const lineHeight = Number.isFinite(preferences.lineHeight) && (preferences.lineHeight ?? 0) > 0
            ? Math.max(1, Math.min(2.5, preferences.lineHeight ?? 0))
            : null;
        marginScale = Number.isFinite(preferences.marginScale) ? Math.max(0, Math.min(3, preferences.marginScale ?? 1)) : 1;
        style.textContent = `
            html { font-size: ${scale * 100}% !important; -webkit-text-size-adjust: none; }
            ${font ? `body, body :not(code):not(pre):not(kbd):not(samp) { font-family: ${font} !important; }` : ""}
            ${lineHeight ? `body, body * { line-height: ${lineHeight} !important; }` : ""}
            ${theme ? `
            html, body { background: ${theme.background} !important; color: ${theme.text} !important; }
            body * { color: inherit !important; background-color: transparent !important; border-color: currentColor !important; }
            a, a * { color: ${theme.link} !important; }
            ` : ""}
        `;
        if (!paginated || options.layout === "fixed") {
            return state();
        }
        options.generation = generation;
        relayoutNow();
        return restore(anchor, progression, generation);
    }

    /** Shows `anchor` after a relayout, or `progression` when the text can't be found. */
    function restore(anchor: { highlight: string; before: string } | null, progression: number, generation: number): PageState {
        const restored = anchor ? goToText(anchor.highlight, anchor.before, generation, progression) : null;
        if (restored) {
            return restored;
        }
        const state = goToProgression(progression, generation);
        pinned = anchor;
        return state;
    }

    // Content that grows after layout, such as late images, can add pages.
    if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => {
            if (!paginated || options.layout === "fixed") {
                return;
            }
            const before = pageCount;
            measure();
            if (pageCount !== before) {
                scrollToPage();
                post({ type: "layout", ...state() });
            }
        }).observe(document.body ?? root());
    }

    // The web view can change size, or get its first real size after a
    // page loaded off screen, so lay out again and tell the native side.
    let resizeFrame = 0;
    window.addEventListener("resize", () => {
        if (!paginated) {
            return;
        }
        window.cancelAnimationFrame(resizeFrame);
        resizeFrame = window.requestAnimationFrame(() => {
            post({ type: "layout", ...relayout(options.generation) });
        });
    });

    // MARK: Input

    const interactive = "a, button, input, select, textarea, label, summary, audio, video, [contenteditable], [role=button]";

    document.addEventListener("click", (event) => {
        if (event.defaultPrevented || !(event.target instanceof Element) || event.target.closest(interactive)) {
            return;
        }
        if (!(window.getSelection()?.isCollapsed ?? true)) {
            return;
        }
        const x = event.clientX / window.innerWidth;
        post({ type: "tap", zone: x < 0.3 ? "left" : x > 0.7 ? "right" : "center" });
    });

    let touchStart: { x: number; y: number } | null = null;
    document.addEventListener("touchstart", (event) => {
        const touch = event.touches[0];
        touchStart = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null;
    }, { passive: true });
    document.addEventListener("touchend", (event) => {
        const touch = event.changedTouches[0];
        if (!touchStart || !touch) {
            return;
        }
        const dx = touch.clientX - touchStart.x;
        const dy = touch.clientY - touchStart.y;
        touchStart = null;
        if (Math.abs(dx) > 40 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
            post({ type: "swipe", direction: dx < 0 ? "left" : "right" });
        }
    });

    const keys: Record<string, Extract<Message, { type: "key" }>["key"]> = {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "up",
        ArrowDown: "down",
        PageDown: "next",
        PageUp: "previous",
        Home: "home",
        End: "end",
    };
    document.addEventListener("keydown", (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey
            || (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]"))) {
            return;
        }
        const key = event.key === " " ? (event.shiftKey ? "previous" : "next") : keys[event.key];
        if (key) {
            event.preventDefault();
            post({ type: "key", key });
        }
    });

    // A trackpad or wheel turns one page per gesture, not one per event.
    let wheelTotal = 0;
    let wheelLocked = false;
    let wheelTimer: number | undefined;
    document.addEventListener("wheel", (event) => {
        if (!paginated || options.layout !== "reflowable") {
            return;
        }
        event.preventDefault();
        window.clearTimeout(wheelTimer);
        wheelTimer = window.setTimeout(() => {
            wheelTotal = 0;
            wheelLocked = false;
        }, 200);
        if (wheelLocked) {
            return;
        }
        wheelTotal += Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (Math.abs(wheelTotal) > 60) {
            wheelLocked = true;
            post({ type: "wheel", direction: wheelTotal > 0 ? "next" : "previous" });
        }
    }, { passive: false });

    return {
        paginate, relayout, goToPage, goToLastPage, goToProgression, goToFragment, goToText, locate, setPreferences, state, metrics,
    };
})();

(globalThis as unknown as { chekReader: typeof ChekReader }).chekReader = ChekReader;
