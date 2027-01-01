// The reader's frame: a page the app serves from its own origin and
// sandboxes into an origin of its own, so publication content can't reach
// the app. It takes one resource from the reader, prepared by prepare.ts,
// puts it in place of itself, then loads the Swift package's own reader
// script, reader.js, and runs its commands for the reader.
//
// Nothing the publication wrote is trusted here, and neither is what
// prepare.ts made of it: HTML read a second time can hold elements the
// first reading didn't find. So this cleans the document it parsed itself,
// the one that's shown, and lets through only what can't run a script,
// leave the page or ask the network for anything.
//
// It's a classic script, not a module: a module from a sandboxed frame
// would be fetched with CORS, which static hosting doesn't answer. That
// also means it can't import, so the build puts css.ts in front of it.

declare const chekCss: typeof import("../css.js");

(() => {
    type Load = { chek: "load"; id: number; markup: string; xml: boolean; resources: Record<string, Blob>; fixed: boolean };
    type Call = { chek: "call"; id: number; method: string; args: unknown[] };
    type Request = Load | Call;

    // The page's policy, kept with its files so it holds wherever they're
    // served: nothing loads but reader.js and the blob and data URLs made
    // here, and nothing a publication wrote runs. It's added here, not
    // written in frame.html, because it has to name reader.js by its whole
    // address: in WebKit 'self' matches nothing in a sandboxed frame.
    const readerScript = new URL("reader.js", location.href).href;
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = `default-src 'none'; script-src ${readerScript.replace(/;/g, "%3B").replace(/,/g, "%2C")}; `
        + "style-src 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; media-src blob:; base-uri 'none'; form-action 'none'";
    document.head.appendChild(policy);

    // A form answers for its fields by name before its own properties, so
    // `<input name="attributes">` would hide a form's attributes, and a
    // document does the same for some elements. These ask past that.
    const getter = <T>(prototype: object, property: string) => {
        const get = Object.getOwnPropertyDescriptor(prototype, property)!.get!;
        return (node: Node): T => get.call(node) as T;
    };
    const attributesOf = getter<NamedNodeMap>(Element.prototype, "attributes");
    const localNameOf = getter<string>(Element.prototype, "localName");
    const namespaceOf = getter<string | null>(Element.prototype, "namespaceURI");
    const connected = getter<boolean>(Node.prototype, "isConnected");
    const rootOf = getter<HTMLElement>(Document.prototype, "documentElement");
    const { getElementsByTagName, createNodeIterator } = Document.prototype;
    const { closest, getAttribute, remove, removeAttributeNode, setAttribute } = Element.prototype;

    const scheme = "chek:";
    /** The URL made here for each resource, by its path. */
    const urls = new Map<string, string>();
    /** Every URL made here. These and harmless data URLs are all a page may load. */
    const made = new Set<string>();
    /** The ones for SVG files, which are cleaned here like the page. */
    const drawings = new Set<string>();
    /** The channel to the reader, once it has opened one. */
    let port: MessagePort | undefined;

    function send(message: Record<string, unknown>): void {
        if (port) {
            port.postMessage(message);
        } else {
            // The frame's origin is opaque, so it can't name the app's.
            parent.postMessage({ chekFrame: true, ...message }, "*");
        }
    }

    // reader.js posts input and layout changes to WebKit's message
    // handler, as in the Swift package's web views; here they go to the reader.
    (window as unknown as { webkit: unknown }).webkit = {
        messageHandlers: {
            chekReader: {
                postMessage(message: unknown) {
                    send({ type: "event", message });
                },
            },
        },
    };

    /** Swaps every `chek:` reference in `text` for the URL of what it names. */
    function swap(text: string): string {
        return text.replace(/chek:([A-Za-z0-9%._~-]+)/g, (match, path: string) => {
            try {
                return urls.get(decodeURIComponent(path)) ?? match;
            } catch {
                // The book's own text, not a reference prepare.ts made.
                return match;
            }
        });
    }

    function keep(path: string, blob: Blob): string {
        const url = URL.createObjectURL(blob);
        urls.set(path, url);
        made.add(url);
        return url;
    }

    // Types that are only ever pictures, fonts, sound or video.
    const inert = /^(image\/(?!svg)[\w.+-]+|(font|audio|video)\/[\w.+-]+|text\/vtt|application\/(font-[\w.+-]+|x-font-[\w.+-]+|vnd\.ms-fontobject|vnd\.ms-opentype|octet-stream))$/;

    /**
     * What a reference may stay as: a URL made here, a place in the page
     * itself, or a data URL of a harmless type. `sheet` is for style
     * sheets, which only come from here. Anything else is refused.
     */
    function allowed(reference: string, sheet: boolean, depth: number): string | null {
        const value = reference.trim();
        const hash = value.indexOf("#");
        if (made.has(hash < 0 ? value : value.slice(0, hash))) {
            return value;
        }
        if (sheet) {
            return null;
        }
        if (hash === 0) {
            return value;
        }
        const data = /^data:([^,;]*)((?:;[^,]*)?),/i.exec(value);
        if (!data) {
            return null;
        }
        const type = data[1]!.trim().toLowerCase();
        if (inert.test(type)) {
            return value;
        }
        // An SVG file can load things and hold links, so one in a data URL
        // is read, cleaned and written again.
        if (type !== "image/svg+xml" || depth >= 2) {
            return null;
        }
        try {
            let text = decodeURIComponent(value.slice(data[0].length, hash < 0 ? undefined : hash));
            if (/;\s*base64\s*$/i.test(data[2]!)) {
                text = new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
            }
            const cleaned = drawing(text, depth + 1);
            return cleaned === null ? null : `data:image/svg+xml,${encodeURIComponent(cleaned)}${hash < 0 ? "" : value.slice(hash)}`;
        } catch {
            return null;
        }
    }

    /** An SVG file, cleaned, or null when it isn't one. */
    function drawing(text: string, depth: number): string | null {
        const parsed = new DOMParser().parseFromString(text, "image/svg+xml");
        if (localNameOf(rootOf(parsed)) !== "svg" || getElementsByTagName.call(parsed, "parsererror").length > 0) {
            return null;
        }
        clean(parsed, depth);
        // Only the element: what comes before it can name a style sheet.
        return new XMLSerializer().serializeToString(rootOf(parsed));
    }

    // Elements that run scripts, load other pages or change what addresses mean.
    const dropped = new Set([
        "script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "template",
        "portal", "fencedframe", "handler", "listener",
    ]);
    // SVG's animation elements, which can set an attribute this never saw.
    const animations = new Set(["animate", "set", "animatetransform", "animatemotion", "animatecolor", "discard"]);
    // Attributes that load something, send something or steer a form or link.
    const refused = new Set([
        "srcset", "imagesrcset", "ping", "action", "formaction", "target", "formtarget", "download", "lowsrc", "dynsrc",
        "manifest", "srcdoc", "data", "code", "codebase", "archive", "classid", "http-equiv", "attributionsrc", "xml:base",
    ]);
    // The attributes that load another resource, by the elements they're on.
    const loading: Record<string, string[]> = {
        img: ["src"],
        image: ["href"],
        feimage: ["href"],
        use: ["href"],
        audio: ["src"],
        video: ["src", "poster"],
        source: ["src"],
        track: ["src"],
        input: ["src"],
        link: ["href"],
    };
    const svg = "http://www.w3.org/2000/svg";

    /**
     * The value of every attribute called `name` in any case or namespace.
     * There can be several, and only the browser knows which one it uses.
     */
    function valuesOf(element: Element, name: string): string[] {
        return Array.from(attributesOf(element))
            .filter((attribute) => attribute.name.toLowerCase().replace(/^.*:/, "") === name)
            .map((attribute) => attribute.value);
    }

    /** Whether an animation only changes numbers and colors, of something that isn't an address. */
    function harmless(animation: Element): boolean {
        if (valuesOf(animation, "attributename").some((target) => /href|src|style|^\s*on/i.test(target))) {
            return false;
        }
        return ["to", "from", "by", "values"].every((name) => valuesOf(animation, name)
            .every((value) => /^[\w\s#.,;%()+-]*$/.test(value) && !/url|src|image/i.test(value)));
    }

    /**
     * Makes a parsed document safe to show, in place: no scripts, nothing
     * that leaves the page, and no reference except the ones `allowed`
     * lets through. `chek:` references become the URLs made for them.
     */
    function clean(parsed: Document, depth = 0): void {
        const css = (text: string) => chekCss.rewriteCss(swap(text), (href, sheet) => allowed(href, sheet, depth));
        // A processing instruction can name a style sheet.
        const instructions = createNodeIterator.call(parsed, parsed, NodeFilter.SHOW_PROCESSING_INSTRUCTION);
        const found: Node[] = [];
        for (let node = instructions.nextNode(); node; node = instructions.nextNode()) {
            found.push(node);
        }
        for (const node of found) {
            node.parentNode?.removeChild(node);
        }
        for (const element of Array.from(getElementsByTagName.call(parsed, "*"))) {
            if (!connected(element)) {
                continue;
            }
            const local = localNameOf(element).toLowerCase();
            const inSvg = namespaceOf(element) === svg;
            if (dropped.has(local)
                || (local === "meta" && valuesOf(element, "http-equiv").length > 0)
                || (animations.has(local) && !harmless(element))) {
                remove.call(element);
                continue;
            }
            const link = local === "a" || local === "area";
            for (const attribute of Array.from(attributesOf(element))) {
                const name = attribute.name.toLowerCase();
                // `href` for `xlink:href`.
                const short = name.replace(/^.*:/, "");
                // Event handlers are scripts too.
                if (name.startsWith("on") || short.startsWith("on") || refused.has(name) || refused.has(short)
                    || (name.startsWith("xlink:") && short !== "href")
                    // A document answers for these by name, over its own properties.
                    || (name === "name" && (local === "form" || local === "img"))) {
                    removeAttributeNode.call(element, attribute);
                } else if (short === "href" && link) {
                    // The reader follows links, from `data-chek-href`. What
                    // stays only keeps the link looking and focusing like one.
                    removeAttributeNode.call(element, attribute);
                    if (inSvg) {
                        // A copy drawn by `use` hides the link from the click
                        // handler, so an SVG link must lead nowhere by itself.
                        setAttribute.call(element, "tabindex", "0");
                        setAttribute.call(element, "role", "link");
                    } else {
                        setAttribute.call(element, "href", "#");
                    }
                } else if (short === "href" || short === "src" || short === "poster" || short === "background") {
                    let value: string | null = null;
                    if (short === "background" || loading[local]?.includes(short)) {
                        value = allowed(swap(attribute.value), local === "link", depth);
                        const hash = value?.indexOf("#") ?? -1;
                        // Another file may only be drawn from when it was cleaned here.
                        if (value && local === "use" && hash !== 0 && !drawings.has(hash < 0 ? value : value.slice(0, hash))) {
                            value = null;
                        }
                    } else if (inSvg && attribute.value.trim().startsWith("#")) {
                        // Gradients, patterns and text paths refer to others in the page.
                        value = attribute.value;
                    }
                    if (value === null) {
                        removeAttributeNode.call(element, attribute);
                    } else {
                        attribute.value = value;
                    }
                } else if (name === "style" || (inSvg && attribute.value.includes("("))) {
                    // SVG takes CSS values, such as `fill`, as attributes.
                    attribute.value = css(attribute.value);
                } else if (attribute.value.includes(scheme)) {
                    attribute.value = swap(attribute.value);
                }
            }
            if (local === "link") {
                const rel = (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
                if (!rel.includes("stylesheet") || !element.hasAttribute("href")) {
                    element.remove();
                }
            } else if (local === "style" && element.textContent) {
                element.textContent = css(element.textContent);
            }
        }
    }

    async function load(request: Load): Promise<void> {
        // Style sheets refer to other resources, so the rest get URLs first.
        const sheets: [string, string][] = [];
        for (const [path, blob] of Object.entries(request.resources)) {
            const type = (blob.type.split(";")[0] ?? "").trim().toLowerCase();
            if (type === "text/css") {
                sheets.push([path, await blob.text()]);
            } else if (type === "image/svg+xml") {
                const cleaned = drawing(await blob.text(), 0);
                if (cleaned !== null) {
                    drawings.add(keep(path, new Blob([cleaned], { type })));
                }
            } else {
                // Anything else is only ever a picture, a font, sound or
                // video, whatever the publication calls it.
                keep(path, inert.test(type) ? blob : new Blob([blob], { type: "application/octet-stream" }));
            }
        }
        // A sheet can import another, so those are swapped in more rounds,
        // until none still waits for another's URL.
        for (let round = 0, waiting = sheets.length > 0; round < 4 && waiting; round += 1) {
            waiting = false;
            for (const [path, text] of sheets) {
                waiting ||= swap(text).includes(scheme);
                keep(path, new Blob([chekCss.rewriteCss(swap(text), (href, sheet) => allowed(href, sheet, 0))], {
                    // With its encoding, or the browser takes the one an
                    // `@charset` names and reads other CSS than was cleaned.
                    type: "text/css;charset=utf-8",
                }));
            }
        }

        const parsed = new DOMParser().parseFromString(request.markup, request.xml ? "application/xhtml+xml" : "text/html");
        clean(parsed);
        const root = document.importNode(rootOf(parsed), true);
        const styled = stylesRead(root);
        document.replaceChild(root, document.documentElement);
        let head = document.head;
        if (!head) {
            head = document.createElement("head");
            root.insertBefore(head, root.firstChild);
        }
        if (!request.fixed) {
            // Most books have no viewport, and without one a phone lays the
            // page out wide and scales it down. Fixed-layout pages keep
            // theirs, which says how big the page is.
            for (const meta of Array.from(head.querySelectorAll("meta[name=viewport]"))) {
                meta.remove();
            }
            const meta = document.createElement("meta");
            meta.name = "viewport";
            meta.content = "width=device-width, initial-scale=1";
            head.appendChild(meta);
        }

        await new Promise<void>((resolve, reject) => {
            const script = document.createElement("script");
            script.src = readerScript;
            script.onload = () => resolve();
            script.onerror = () => reject(new Error("reader.js couldn't be loaded next to the frame."));
            head.appendChild(script);
        });
        await styled;
    }

    /**
     * Resolves once the style sheets `root` links to are read. Pages laid
     * out before that are laid out without them, and the place the book
     * opens at then lands on another page when they come.
     */
    function stylesRead(root: HTMLElement): Promise<unknown> {
        const links = Array.from(root.querySelectorAll("link[href]"))
            // The browser never reads the others, so it never says it has.
            .filter((link) => link instanceof HTMLLinkElement && !link.disabled && /^(text\/css\s*(;|$)|$)/i.test(link.type.trim()));
        const read = links.map((link) => new Promise<void>((resolve) => {
            link.addEventListener("load", () => resolve());
            link.addEventListener("error", () => resolve());
        }));
        // They're in memory, so one that takes longer than this isn't coming.
        return Promise.race([Promise.all(read), new Promise((resolve) => setTimeout(resolve, 2000))]);
    }

    async function call(request: Call): Promise<unknown> {
        const reader = (globalThis as unknown as { chekReader?: Record<string, (...args: unknown[]) => unknown> }).chekReader;
        const method = reader?.[request.method];
        if (typeof method !== "function") {
            throw new Error(`The reader script has no ${request.method}.`);
        }
        return await method(...request.args);
    }

    // Keys pressed on the page stay in this frame, so the app's document
    // never sees them. The ones reader.js didn't use, such as Escape, go to
    // the reader for the app. A listener on the window runs after reader.js's
    // own on the document, so it can tell.
    window.addEventListener("keydown", (event) => {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey
            || (event.target instanceof Element && closest.call(event.target, "input, textarea, select, [contenteditable]"))) {
            return;
        }
        // An SVG link has no address, so Enter doesn't click it.
        const link = event.key === "Enter" && event.target instanceof SVGElement ? closest.call(event.target, "a") : null;
        if (link) {
            goTo(link);
            return;
        }
        send({ type: "key", key: event.key });
    });

    // The app can't see the mouse over this frame, and shows its controls
    // when it moves. Touches leave them to taps, and a frame shown under a
    // mouse that's resting gets a move that didn't go anywhere.
    let lastPointer = 0;
    window.addEventListener("pointermove", (event) => {
        if (event.pointerType !== "mouse" || (event.movementX === 0 && event.movementY === 0)
            || event.timeStamp - lastPointer < 100) {
            return;
        }
        lastPointer = event.timeStamp;
        send({ type: "pointer" });
    });

    // Links are the reader's to follow, never the frame's: a click in any
    // link stops here, whether or not prepare.ts saw the link. This runs
    // before reader.js's own click handler, which leaves alone clicks
    // already handled.
    function follow(event: MouseEvent): void {
        const link = event.target instanceof Element ? closest.call(event.target, "a, area") : null;
        if (!link) {
            return;
        }
        event.preventDefault();
        if (event.type === "click") {
            goTo(link);
        }
    }
    function goTo(link: Element): void {
        const href = getAttribute.call(link, "data-chek-href");
        if (href !== null) {
            send({ type: "link", href, external: getAttribute.call(link, "data-chek-external") !== null });
        }
    }
    document.addEventListener("click", follow);
    document.addEventListener("auxclick", follow);
    // Forms in a book have nowhere to go.
    document.addEventListener("submit", (event) => event.preventDefault());

    function answer(request: Request): void {
        if (!request || (request.chek !== "load" && request.chek !== "call")) {
            return;
        }
        const work = request.chek === "load" ? load(request) : call(request);
        work.then(
            (result) => send({ type: "reply", id: request.id, result: result ?? null }),
            (error: unknown) => send({ type: "reply", id: request.id, error: error instanceof Error ? error.message : String(error) }),
        );
    }

    // The reader answers "ready" with one end of a channel, and everything
    // after that goes through it. A page that took this one's place in the
    // frame never holds the channel, so it can't be sent a chapter and
    // nothing it says reaches the reader.
    window.addEventListener("message", (event) => {
        const offered = event.ports[0];
        if (event.source !== parent || port || !offered || (event.data as { chek?: string } | null)?.chek !== "connect") {
            return;
        }
        port = offered;
        port.onmessage = (message) => answer(message.data as Request);
    });

    send({ type: "ready" });
})();
