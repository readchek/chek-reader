// Gets a resource ready for the reader's frame. The frame runs in its own
// origin and can't read the archive, so everything a resource needs is
// sent with it: its markup, with every reference to another resource
// rewritten to `chek:` and its path, and those resources' bytes. The frame
// swaps each `chek:` reference for a URL of its own.
//
// Publication scripts never run, and references outside the publication
// are dropped, so publication content never makes a network request. This
// pass removes them to find what the resource needs, but it isn't what
// keeps them out: the frame reads the markup again, and a second reading
// of HTML can find elements the first didn't. The frame cleans the
// document it's about to show, and its content security policy stands
// behind that.

import type { Publication } from "./publication.js";
import { rewriteCss as rewrite } from "./css.js";
import { resolveHref, splitFragment } from "./href.js";

/** A resource ready for the frame. */
export interface PreparedResource {
    /** The resource's markup. */
    markup: string;
    /** Whether `markup` is XHTML, parsed as XML, rather than HTML. */
    xml: boolean;
    /** The bytes of every resource the markup refers to, by path. Style sheets have their own references rewritten. */
    resources: Record<string, Blob>;
}

export const scheme = "chek:";

/** A `chek:` reference to a path, escaped so it ends cleanly in markup and CSS. */
export function chekReference(path: string): string {
    return scheme + encodeURIComponent(path).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// Attributes that load another resource, by the elements they're on.
const loading: Record<string, string[]> = {
    img: ["src"],
    image: ["href", "xlink:href"],
    feimage: ["href", "xlink:href"],
    use: ["href", "xlink:href"],
    audio: ["src"],
    video: ["src", "poster"],
    source: ["src"],
    track: ["src"],
    input: ["src"],
};

export async function prepare(book: Publication, path: string): Promise<PreparedResource> {
    const text = await (await book.resource(path)).text();
    const parser = new DOMParser();
    let xml = !/\.html?$/i.test(path) && book.typeOf(path) !== "text/html";
    let document = parser.parseFromString(text, xml ? "application/xhtml+xml" : "text/html");
    if (xml && document.getElementsByTagName("parsererror").length > 0) {
        // Many books' XHTML isn't well-formed; browsers read it as HTML.
        xml = false;
        document = parser.parseFromString(text, "text/html");
    }

    const resources: Record<string, Blob> = {};
    const pending: Promise<void>[] = [];
    const include = (target: string) => {
        if (target in resources || !book.has(target)) {
            return;
        }
        // Claimed now so a resource used twice is read once.
        resources[target] = new Blob();
        pending.push(
            (book.typeOf(target) === "text/css" ? styleSheet(book, target, include) : book.resource(target))
                .then((blob) => {
                    resources[target] = blob;
                })
                .catch(() => {
                    delete resources[target];
                }),
        );
    };
    /** The `chek:` reference for an href, or null when it's outside the publication. */
    const reference = (href: string): string | null => {
        const resolved = resolveHref(href, path);
        if (!resolved) {
            return null;
        }
        const [target, fragment] = splitFragment(resolved);
        if (!book.has(target)) {
            return null;
        }
        include(target);
        return withFragment(chekReference(target), fragment);
    };

    for (const element of Array.from(document.querySelectorAll("script, base, iframe, object, embed, frame, frameset, applet, template"))) {
        element.remove();
    }
    for (const meta of Array.from(document.querySelectorAll("meta[http-equiv]"))) {
        meta.remove();
    }
    // A form answers for its fields by name before its own properties, so
    // `<input name="localName">` hides the form's. These ask past that.
    const { getAttribute, removeAttribute, setAttribute } = Element.prototype;
    const own = <T>(element: Element, property: "attributes" | "localName"): T =>
        Object.getOwnPropertyDescriptor(Element.prototype, property)!.get!.call(element) as T;

    for (const element of Array.from(document.getElementsByTagName("*"))) {
        for (const attribute of Array.from(own<NamedNodeMap>(element, "attributes"))) {
            const name = attribute.name.toLowerCase();
            // Event handlers are scripts too.
            // The link markers are this pass's to set.
            if (name.startsWith("on") || name === "srcset" || name === "formaction" || name.startsWith("data-chek-")) {
                removeAttribute.call(element, attribute.name);
            }
        }
        const local = own<string>(element, "localName").toLowerCase();
        for (const name of [...(loading[local] ?? []), "background"]) {
            const value = getAttribute.call(element, name);
            // A bare fragment points into this document, and a data URL
            // holds what it shows. Both stay, for the frame to judge.
            if (value === null || /^\s*(#|data:)/i.test(value)) {
                continue;
            }
            const rewritten = reference(value);
            if (rewritten) {
                setAttribute.call(element, name, rewritten);
            } else {
                removeAttribute.call(element, name);
            }
        }
        if (local === "link") {
            const rel = (getAttribute.call(element, "rel") ?? "").toLowerCase().split(/\s+/);
            const href = getAttribute.call(element, "href");
            const rewritten = rel.includes("stylesheet") && href ? reference(href) : null;
            if (rewritten) {
                setAttribute.call(element, "href", rewritten);
            } else {
                element.remove();
            }
            continue;
        }
        if (local === "a" || local === "area") {
            // Links are followed by the reader, not the frame: it keeps the
            // place they point to, and opens outside links elsewhere.
            const href = getAttribute.call(element, "href") ?? getAttribute.call(element, "xlink:href");
            if (href !== null) {
                const resolved = resolveHref(href, path);
                setAttribute.call(element, "data-chek-href", resolved ?? href);
                if (!resolved) {
                    setAttribute.call(element, "data-chek-external", "");
                }
            }
        }
        const style = getAttribute.call(element, "style");
        // Every way CSS spells a reference has a parenthesis in it.
        if (style?.includes("(")) {
            setAttribute.call(element, "style", rewriteCss(style, reference));
        }
        if (local === "style" && element.textContent) {
            element.textContent = rewriteCss(element.textContent, reference);
        }
    }

    // Screen readers choose a voice by the page's language. Plenty of books
    // name theirs only in the package, so pages that don't say take that.
    const root = document.documentElement;
    if (!root.hasAttribute("lang")) {
        const language = root.getAttribute("xml:lang") ?? book.metadata.language;
        if (language) {
            root.setAttribute("lang", language);
        }
    }

    // Style sheets can pull in more, so wait until nothing new is asked for.
    while (pending.length > 0) {
        await Promise.all(pending.splice(0));
    }
    const markup = xml
        ? new XMLSerializer().serializeToString(document)
        : `<!doctype html>${document.documentElement.outerHTML}`;
    return { markup, xml, resources };
}

/** A style sheet with its references rewritten, reading what it refers to through `include`. */
async function styleSheet(book: Publication, path: string, include: (path: string) => void): Promise<Blob> {
    const text = await (await book.resource(path)).text();
    const rewritten = rewriteCss(text, (href) => {
        const resolved = resolveHref(href, path);
        if (!resolved) {
            return null;
        }
        const [target, fragment] = splitFragment(resolved);
        if (!book.has(target)) {
            return null;
        }
        include(target);
        return withFragment(chekReference(target), fragment);
    });
    return new Blob([rewritten], { type: "text/css" });
}

function withFragment(reference: string, fragment: string | undefined): string {
    return fragment ? `${reference}#${encodeURIComponent(fragment)}` : reference;
}

/**
 * Rewrites every reference in CSS with `reference`, however it's spelled.
 * References it refuses, such as ones outside the publication, become a
 * URL that loads nothing. Data URLs stay, except as style sheets, and so
 * do bare fragments, which point into the document itself.
 */
export function rewriteCss(css: string, reference: (href: string) => string | null): string {
    return rewrite(css, (href, sheet) => (!sheet && /^(data:|#)/i.test(href) ? href : reference(href)));
}
