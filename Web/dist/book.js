// A reflowable or fixed-layout book, such as an EPUB, drawn into an
// element you give it. Each resource of the reading order opens in a
// sandboxed frame that runs the Swift package's own pagination script,
// reader.js, so pages break the same way on every platform. The view keeps
// the resources either side loaded, turns pages within a resource and
// across them, and reports where the reader is as a Readium-compatible
// Locator.
//
// The element must be positioned by the app, as for comics. The frame is
// a page the app serves from its own origin; see the README's
// "Books" section for the files and the headers it needs.
import { splitFragment } from "./href.js";
import { prepare } from "./prepare.js";
import { adoptStyles } from "./styles.js";
class Slot {
    frame;
    /** The channel to the frame's page, once it has said it's ready. */
    port;
    resource;
    state;
    ready;
    /** Calls waiting for the frame's answer. */
    replies = new Map();
    loaded = () => { };
    constructor(container, frameUrl, resource) {
        this.resource = resource;
        this.frame = document.createElement("iframe");
        // Scripts, for reader.js, in an origin of its own: no access to the
        // app, its storage or its cookies.
        this.frame.setAttribute("sandbox", "allow-scripts");
        this.frame.setAttribute("title", "Book page");
        this.frame.className = "chek-book-frame";
        this.frame.src = frameUrl;
        this.ready = new Promise((resolve, reject) => {
            this.loaded = resolve;
            // The browser says a page that couldn't be fetched has loaded
            // too, so only the frame's own word counts. Without this, one
            // lost request would hold up every page turn after it.
            const fail = () => reject(new Error("This part of the book couldn't be loaded. Check your connection and try again."));
            this.frame.addEventListener("load", () => setTimeout(fail, loadGrace), { once: true });
            setTimeout(fail, callTimeout);
        });
        container.appendChild(this.frame);
    }
    remove() {
        this.port?.close();
        this.frame.remove();
    }
}
// Two either side of the page on screen would be more than a turn needs.
const maximumSlots = 3;
// A frame that doesn't answer in this long has failed.
const callTimeout = 20_000;
// A frame says it's ready before its page has finished loading, but the two
// reach the reader separately.
const loadGrace = 1_000;
const styles = `
.chek-book { overflow: hidden; outline: none; }
.chek-book-frame { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; visibility: hidden; background: transparent; }
.chek-book-frame[data-current] { visibility: visible; }
.chek-book-edge { position: absolute; inset: 0; }
`;
export class BookView {
    element;
    book;
    events;
    options;
    slots = [];
    current;
    nextId = 1;
    generation = 0;
    preferences;
    queue = Promise.resolve();
    starts = [];
    positionCount;
    /** The table of contents entry each resource is in, by its href, once one has been asked for. */
    chapters;
    destroyed = false;
    lastLocation;
    /** Calls to `goTo` waiting for the turns and jumps before them. */
    arriving = 0;
    /** The end the reader has turned onto, shown over the page it came from. */
    edge = null;
    ends = {};
    lastLeft = 0;
    lastWheel = 0;
    constructor(element, book, events, options, start) {
        this.element = element;
        this.book = book;
        this.events = events;
        this.options = options;
        this.preferences = { ...options.preferences };
        let total = 0;
        for (const item of book.readingOrder) {
            this.starts.push(total);
            total += item.positions;
        }
        this.positionCount = total;
        adoptStyles(element, styles);
        element.classList.add("chek-book");
        if (element.tabIndex < 0) {
            element.tabIndex = 0;
        }
        for (const edge of ["before", "after"]) {
            const content = options.ends?.[edge];
            if (content) {
                this.ends[edge] = this.edgeHolder(edge, content);
            }
        }
        window.addEventListener("message", this.receive);
        // Keys turn pages wherever focus is on the page, such as on a
        // control just used, except in fields and dialogs.
        window.addEventListener("keydown", this.keydown);
        void this.enqueue(() => this.open(start));
    }
    /** Where the reader is, once the first page is on screen. */
    get location() {
        return this.lastLocation;
    }
    next() {
        return this.enqueue(() => this.turn(1));
    }
    previous() {
        return this.enqueue(() => this.turn(-1));
    }
    /**
     * Goes to a place saved earlier, by its text when it has some, else its
     * progression. It's a place already kept, so where it lands isn't
     * reported as `turned`. A turn or jump still loading when this
     * is called isn't reported at all, since the place replaces it.
     */
    goTo(locator) {
        this.arriving += 1;
        return this.enqueue(async () => {
            this.arriving -= 1;
            try {
                await this.open(locator);
            }
            catch (error) {
                // Whatever shows instead went unreported.
                if (this.current) {
                    await this.report(this.current);
                }
                throw error;
            }
        });
    }
    /** Goes to an href in the book, such as a table of contents entry's. */
    goToHref(href) {
        return this.enqueue(async () => {
            const [path, fragment] = splitFragment(href);
            const index = this.book.indexOf(path);
            if (index < 0) {
                return;
            }
            const slot = await this.load(index);
            const state = (fragment ? await this.call(slot, "goToFragment", [fragment, this.generation]) : null)
                ?? await this.call(slot, "goToPage", [0, this.generation]);
            await this.show(slot, state, true);
        });
    }
    /** The table of contents entry at a point through the whole book, from 0 to 1, such as for a slider's label. */
    chapterAt(total) {
        const href = this.book.readingOrder[this.resourceAt(total).index]?.href;
        return href === undefined ? undefined : this.chapterOf(href);
    }
    /** Goes to a point through the whole book, from 0 to 1. */
    goToProgression(total) {
        return this.enqueue(async () => {
            const { index, progression } = this.resourceAt(total);
            const slot = await this.load(index);
            await this.show(slot, await this.call(slot, "goToProgression", [progression, this.generation]), true);
        });
    }
    setPreferences(preferences) {
        this.preferences = { ...this.preferences, ...preferences };
        this.generation += 1;
        return this.enqueue(async () => {
            // The page on screen first, and reported before the others:
            // a hidden frame can take seconds to lay a long chapter out
            // again, and the page count would show the old size until then.
            const current = this.current;
            const order = current ? [current, ...this.slots.filter((slot) => slot !== current)] : this.slots;
            for (const slot of order) {
                if (!slot.state) {
                    continue;
                }
                const state = await this.call(slot, "setPreferences", [this.preferences, this.generation]).catch(() => undefined);
                if (state) {
                    slot.state = state;
                }
                if (slot === current) {
                    await this.report(slot);
                }
            }
        });
    }
    destroy() {
        this.destroyed = true;
        window.removeEventListener("message", this.receive);
        window.removeEventListener("keydown", this.keydown);
        this.ends.before?.remove();
        this.ends.after?.remove();
        for (const slot of this.slots) {
            slot.remove();
            for (const reply of slot.replies.values()) {
                reply.reject(new Error("The book was closed."));
            }
        }
        this.slots.length = 0;
        this.element.classList.remove("chek-book");
    }
    // MARK: Opening and turning
    enqueue(work) {
        const run = this.queue.then(() => (this.destroyed ? undefined : work()));
        // A failed step reports and lets the next one run.
        this.queue = run.catch((error) => {
            if (!this.destroyed) {
                this.events.error?.(error);
            }
        });
        return run;
    }
    async open(locator) {
        const [path, fragment] = splitFragment(locator?.href ?? "");
        let index = this.book.indexOf(path);
        let progression = locator?.locations?.progression;
        if (index < 0) {
            // A locator from elsewhere may name the place only by how far through the book it is.
            const total = locator?.locations?.totalProgression;
            ({ index, progression } = total === undefined ? { index: 0, progression: 0 } : this.resourceAt(total));
        }
        const slot = await this.load(index);
        let state = null;
        const text = locator?.text;
        if (text?.highlight) {
            state = await this.call(slot, "goToText", [text.highlight, text.before ?? "", this.generation, progression ?? 0]);
        }
        const fragments = [...(locator?.locations?.fragments ?? []), ...(fragment ? [fragment] : [])];
        if (!state && fragments[0] && progression === undefined) {
            state = await this.call(slot, "goToFragment", [fragments[0], this.generation]);
        }
        state ??= await this.call(slot, "goToProgression", [progression ?? 0, this.generation]);
        await this.show(slot, state, false);
    }
    /**
     * An end's element, which sits over the page and so takes the taps,
     * swipes and wheel the page's own frame would have.
     */
    edgeHolder(edge, content) {
        const holder = document.createElement("div");
        holder.className = "chek-book-edge";
        holder.dataset.edge = edge;
        holder.append(content);
        const rtl = this.book.metadata.readingProgression === "rtl";
        let down;
        holder.addEventListener("pointerdown", (event) => {
            // What an app puts in an end, such as a link, takes its own clicks.
            const target = event.target instanceof Element ? event.target : null;
            down = event.button === 0 && !target?.closest("a, button, input, select, textarea, [role=button]")
                ? { x: event.clientX, y: event.clientY }
                : undefined;
        });
        holder.addEventListener("pointerup", (event) => {
            if (!down) {
                return;
            }
            const dx = event.clientX - down.x;
            const dy = event.clientY - down.y;
            down = undefined;
            let leftward;
            if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                // Swiping toward the left reveals what's to the right.
                leftward = dx > 0;
            }
            else if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
                return;
            }
            else {
                const rect = holder.getBoundingClientRect();
                const x = (event.clientX - rect.left) / Math.max(rect.width, 1);
                if (x >= 0.3 && x <= 0.7) {
                    this.events.tap?.();
                    return;
                }
                leftward = x < 0.3;
            }
            const step = leftward === rtl ? 1 : -1;
            void this.enqueue(() => this.turn(step));
        });
        holder.addEventListener("pointercancel", () => (down = undefined));
        holder.addEventListener("wheel", (event) => {
            event.preventDefault();
            // A scroll that coasts onto an end doesn't go through it: the
            // turn that leaves is a push of its own.
            const fresh = event.timeStamp - this.lastWheel > 180;
            this.lastWheel = event.timeStamp;
            const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
            if (!fresh || Math.abs(delta) < 4) {
                return;
            }
            const step = delta > 0 ? 1 : -1;
            void this.enqueue(() => this.turn(step));
        }, { passive: false });
        return holder;
    }
    /** Shows an end over the page, or takes it away, and says so. */
    async setEdge(edge) {
        if (this.edge === edge) {
            return;
        }
        if (this.edge) {
            this.ends[this.edge]?.remove();
        }
        this.edge = edge;
        const holder = edge ? this.ends[edge] : undefined;
        if (holder) {
            this.element.append(holder);
            // Keys pressed in the page's frame would turn it under the end.
            this.element.focus({ preventScroll: true });
        }
        if (this.current) {
            await this.report(this.current);
        }
    }
    leave(toward, held) {
        // Holding a key turns pages but never leaves them, and one
        // gesture that arrives as several events leaves once.
        const now = performance.now();
        if (held || now - this.lastLeft < 600) {
            return;
        }
        this.lastLeft = now;
        this.events.leave?.(toward);
    }
    async turn(step, held = false) {
        const slot = this.current;
        const state = slot?.state;
        if (!slot || !state) {
            return;
        }
        if (this.edge) {
            // On from what's after, or back from what's before, leaves.
            // The other way returns to the page it came from.
            if ((this.edge === "after") === (step > 0)) {
                this.leave(this.edge, held);
            }
            else {
                await this.setEdge(null);
            }
            return;
        }
        const page = state.page + step;
        if (page >= 0 && page < state.pageCount) {
            await this.show(slot, await this.call(slot, "goToPage", [page, this.generation]), true);
            return;
        }
        const index = slot.resource + step;
        if (index < 0) {
            if (this.ends.before) {
                await this.setEdge("before");
            }
            return;
        }
        if (index >= this.book.readingOrder.length) {
            if (this.ends.after) {
                await this.setEdge("after");
            }
            else {
                this.events.end?.();
            }
            return;
        }
        const next = await this.load(index);
        const method = step > 0 ? "goToPage" : "goToLastPage";
        const args = step > 0 ? [0, this.generation] : [this.generation];
        await this.show(next, await this.call(next, method, args), true);
    }
    /** The resource and progression within it at a point through the whole book. */
    resourceAt(total) {
        const position = Math.min(Math.max(total, 0), 1) * this.positionCount;
        let index = 0;
        while (index + 1 < this.starts.length && (this.starts[index + 1] ?? Infinity) <= position) {
            index += 1;
        }
        const count = this.book.readingOrder[index]?.positions ?? 1;
        return { index, progression: Math.min(Math.max((position - (this.starts[index] ?? 0)) / count, 0), 1) };
    }
    async show(slot, state, turned) {
        slot.state = state;
        // Any move to a page is a move off an end.
        if (this.edge) {
            this.ends[this.edge]?.remove();
            this.edge = null;
        }
        if (this.current !== slot) {
            // Keys go to the focused frame, and one that's hidden would keep
            // them from the page on screen.
            if (this.current && document.activeElement === this.current.frame) {
                this.element.focus({ preventScroll: true });
            }
            this.current?.frame.removeAttribute("data-current");
            slot.frame.setAttribute("data-current", "");
            this.current = slot;
        }
        await this.report(slot, turned);
        this.preload(slot.resource);
    }
    preload(origin) {
        // The next resource first, since reading usually goes forward.
        const neighbors = [origin + 1, origin - 1].filter((index) => index >= 0 && index < this.book.readingOrder.length);
        void (async () => {
            for (const index of neighbors) {
                await this.idle();
                if (this.destroyed || this.current?.resource !== origin) {
                    return;
                }
                await this.load(index).catch(() => undefined);
            }
        })();
    }
    /**
     * Resolves once no queued work is running. A load can reuse any frame
     * but the one on screen, so preloading waits for this: otherwise it
     * could take the frame a queued jump is still loading.
     */
    async idle() {
        let queue;
        do {
            queue = this.queue;
            await queue;
        } while (queue !== this.queue);
    }
    // MARK: Frames
    /** The slot holding `index`, loading the resource into one when none does. */
    load(index) {
        const existing = this.slots.find((slot) => slot.resource === index);
        if (existing) {
            return existing.ready.then(() => {
                if (existing.resource !== index || !existing.state) {
                    throw new Error("This part of the book couldn't be opened.");
                }
                return existing;
            });
        }
        let slot;
        if (this.slots.length < maximumSlots) {
            slot = new Slot(this.element, this.options.frameUrl, index);
            this.slots.push(slot);
        }
        else {
            // The frame furthest from the one on screen, never that one.
            const center = this.current?.resource ?? index;
            slot = this.slots
                .filter((candidate) => candidate !== this.current)
                .reduce((far, candidate) => Math.abs(candidate.resource - center) > Math.abs(far.resource - center) ? candidate : far);
            slot.remove();
            for (const reply of slot.replies.values()) {
                reply.reject(new Error("The frame was reused."));
            }
            const fresh = new Slot(this.element, this.options.frameUrl, index);
            this.slots[this.slots.indexOf(slot)] = fresh;
            slot = fresh;
        }
        const target = slot;
        const work = (async () => {
            const item = this.book.readingOrder[index];
            if (!item) {
                throw new Error("There's no such part of the book.");
            }
            // The frame's page loads while the book's is read.
            const [prepared] = await Promise.all([prepare(this.book, item.href), target.ready]);
            await this.request(target, { chek: "load", markup: prepared.markup, xml: prepared.xml, resources: prepared.resources, fixed: item.fixed });
            // Preferences first, so the first layout already uses them.
            await this.call(target, "setPreferences", [this.preferences, this.generation]);
            target.state = await this.call(target, "paginate", [{
                    layout: item.fixed ? "fixed" : "reflowable",
                    columns: 0,
                    margin: 24,
                    verticalMargin: 32,
                    generation: this.generation,
                }]);
            return target;
        })();
        // Later loads of the same resource wait on this one.
        target.ready = work.then(() => { });
        // One that failed is let go of, so asking again starts over.
        target.ready.catch(() => {
            const at = this.slots.indexOf(target);
            if (at >= 0) {
                this.slots.splice(at, 1);
                target.frame.remove();
            }
        });
        return work;
    }
    call(slot, method, args) {
        return this.request(slot, { chek: "call", method, args });
    }
    request(slot, message) {
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                slot.replies.delete(id);
                reject(new Error("The book's page stopped answering."));
            }, callTimeout);
            slot.replies.set(id, {
                resolve: (value) => {
                    clearTimeout(timer);
                    resolve(value);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                },
            });
            slot.port?.postMessage({ ...message, id });
        });
    }
    // A frame's window says one thing, once: that its page is ready. The
    // reader answers with one end of a channel, and everything else goes
    // through it. The frame's origin is opaque, so a message to its window
    // can't name who may read it, and a message from its window can't show
    // which page sent it. The channel belongs to the page that was there
    // at the start: a page the frame was taken to instead is never sent a
    // chapter, and nothing it says is heard.
    receive = (event) => {
        const slot = this.slots.find((candidate) => candidate.frame.contentWindow === event.source);
        const data = event.data;
        if (!slot || slot.port || !data?.chekFrame || data.type !== "ready") {
            return;
        }
        const channel = new MessageChannel();
        slot.port = channel.port1;
        channel.port1.onmessage = (message) => this.heard(slot, message.data);
        slot.frame.contentWindow?.postMessage({ chek: "connect" }, "*", [channel.port2]);
        slot.loaded();
    };
    heard(slot, data) {
        if (!data) {
            return;
        }
        switch (data.type) {
            case "reply": {
                const reply = slot.replies.get(data.id);
                slot.replies.delete(data.id);
                if (data.error !== undefined) {
                    reply?.reject(new Error(data.error));
                }
                else {
                    reply?.resolve(data.result);
                }
                break;
            }
            case "link":
                if (slot === this.current && typeof data.href === "string") {
                    if (!data.external) {
                        void this.goToHref(data.href);
                    }
                    else if (/^(https?|mailto|tel):/i.test(data.href)) {
                        // Never `javascript:` or `data:`, which an app
                        // that opened them would run as its own.
                        this.events.externalLink?.(data.href);
                    }
                }
                break;
            case "key":
                // Focus can stay in a frame the reader has since hidden, and
                // the key is still the reader's.
                if (typeof data.key === "string") {
                    this.events.key?.(data.key);
                }
                break;
            case "pointer":
                if (slot === this.current) {
                    this.events.pointer?.();
                }
                break;
            case "event":
                this.input(slot, data.message);
                break;
        }
    }
    // MARK: Input
    input(slot, message) {
        if (message.type === "layout") {
            // A resize or a late image moved the pages.
            if (typeof message.page === "number" && typeof message.pageCount === "number") {
                slot.state = { page: message.page, pageCount: message.pageCount, progression: message.progression ?? 0, generation: message.generation ?? 0 };
                if (slot === this.current) {
                    void this.enqueue(() => this.report(slot));
                }
            }
            return;
        }
        // Keys and the wheel turn the page on screen wherever they come
        // from: focus can stay in a frame the reader has since hidden.
        // Taps and swipes only come from the page on screen.
        if (slot !== this.current && message.type !== "key" && message.type !== "wheel") {
            return;
        }
        const rtl = this.book.metadata.readingProgression === "rtl";
        // Toward the left is forward in a right-to-left book.
        const leftward = rtl ? 1 : -1;
        let step = 0;
        switch (message.type) {
            case "tap":
                if (message.zone === "center") {
                    this.events.tap?.();
                    return;
                }
                step = message.zone === "left" ? leftward : -leftward;
                break;
            case "swipe":
                // Swiping toward the left reveals the page to the right.
                step = message.direction === "left" ? -leftward : leftward;
                break;
            case "wheel":
                step = message.direction === "next" ? 1 : -1;
                break;
            case "key":
                step = this.keyStep(message.key ?? "");
                break;
        }
        if (step !== 0) {
            void this.enqueue(() => this.turn(step));
        }
    }
    keyStep(key) {
        const rtl = this.book.metadata.readingProgression === "rtl";
        switch (key) {
            case "right":
                return rtl ? -1 : 1;
            case "left":
                return rtl ? 1 : -1;
            case "down":
            case "next":
                return 1;
            case "up":
            case "previous":
                return -1;
            default:
                return 0;
        }
    }
    keydown = (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey
            || target?.closest("input, textarea, select, [contenteditable], [role=dialog], [role=slider], [role=menu], [role=listbox]")
            // Space presses a focused button.
            || (event.key === " " && target?.closest("button, a"))) {
            return;
        }
        const keys = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down", PageDown: "next", PageUp: "previous", " ": event.shiftKey ? "previous" : "next" };
        const step = this.keyStep(keys[event.key] ?? "");
        if (step !== 0) {
            event.preventDefault();
            const held = event.repeat;
            void this.enqueue(() => this.turn(step, held));
        }
    };
    // MARK: Locations
    async report(slot, turned = false) {
        const state = slot.state;
        const item = this.book.readingOrder[slot.resource];
        if (!state || !item || this.arriving > 0) {
            return;
        }
        const text = await this.call(slot, "locate", []).catch(() => null);
        const progression = state.pageCount > 0 ? state.page / state.pageCount : 0;
        const start = this.starts[slot.resource] ?? 0;
        const count = item.positions;
        const offset = Math.min(Math.floor(progression * count), count - 1);
        const atEnd = slot.resource === this.book.readingOrder.length - 1 && state.page >= state.pageCount - 1;
        const chapter = this.chapterOf(item.href);
        const locator = {
            href: item.href,
            type: item.type,
            ...(chapter ? { title: chapter.title } : {}),
            locations: {
                progression,
                position: start + offset + 1,
                // The server counts a book finished only at 1.
                totalProgression: atEnd ? 1 : (start + progression * count) / this.positionCount,
            },
            ...(text?.highlight ? { text } : {}),
        };
        this.lastLocation = {
            locator,
            resource: slot.resource,
            page: state.page,
            pageCount: state.pageCount,
            turned,
            position: start + offset + 1,
            positionCount: this.positionCount,
            chapter,
            atStart: slot.resource === 0 && state.page === 0,
            atEnd,
            edge: this.edge,
        };
        this.events.location?.(this.lastLocation);
    }
    /**
     * The first table of contents entry for a resource, which names the
     * chapter rather than a section inside it. A resource with no entry of
     * its own belongs to the entry before it.
     */
    chapterOf(href) {
        this.chapters ??= this.readChapters();
        return this.chapters.get(href);
    }
    readChapters() {
        const first = new Map();
        const visit = (items) => {
            for (const item of items) {
                const path = splitFragment(item.href)[0];
                if (!first.has(path)) {
                    first.set(path, item);
                }
                visit(item.children);
            }
        };
        visit(this.book.toc);
        const chapters = new Map();
        let before;
        for (const { href } of this.book.readingOrder) {
            before = first.get(href) ?? before;
            chapters.set(href, before);
        }
        return chapters;
    }
}
