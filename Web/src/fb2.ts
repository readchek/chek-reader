// FictionBook 2, converted to XHTML when it opens so it reads in the book
// view like EPUB. The conversion matches the Swift package's FB2Module
// document for document, so resource paths and positions, and so
// locators, are the same on every platform.

import { MemoryBook, type MemoryDocument } from "./memory.js";
import type { BookMetadata, TocItem } from "./publication.js";
import { escapeXhtml, xhtmlDocument } from "./text.js";
import { type MarkupNode, attribute, collapsed, element, elements, isBlank, parseXml, textOf } from "./xml.js";
import { ZipArchive } from "./zip.js";

/** The file isn't a FictionBook the reader can open. */
export class FictionBookError extends Error {}

const stylesPath = "styles/fb2.css";

const styles = `.title { text-align: center; }
.subtitle { text-align: center; font-weight: bold; }
.empty-line { margin: 0; min-height: 1em; }
.epigraph { margin: 1em 0 1em auto; max-width: 70%; text-align: end; font-style: italic; }
.cite { margin: 1em 2em; }
.poem { margin: 1em 2em; }
.stanza { margin: 1em 0; }
.v { margin: 0; }
.text-author { text-align: end; font-style: italic; }
.date { text-align: end; }
img { max-width: 100%; height: auto; }
a.note { vertical-align: super; font-size: 0.75em; line-height: 0; }
table { border-collapse: collapse; }
td, th { border: 1px solid currentColor; padding: 0.25em; }
`;

/** The largest a book may be, unzipped, and all of its pictures together. */
const maxSize = 512 * 1024 * 1024;

/** A FictionBook, opened as a publication of XHTML documents. */
export class FictionBook extends MemoryBook {
    /** Opens a `.fb2` file, or one zipped as `.fb2.zip` or `.fbz`. */
    static async open(file: Blob): Promise<FictionBook> {
        const start = new Uint8Array(await file.slice(0, 4).arrayBuffer());
        const zipped = start[0] === 0x50 && start[1] === 0x4b && start[2] === 3 && start[3] === 4;
        const book = zipped ? await bookInArchive(file) : file;
        if (book.size > maxSize) {
            throw new FictionBookError("The FictionBook is too large to open.");
        }
        const converted = convertFictionBook(parseXml(new Uint8Array(await book.arrayBuffer())));
        const resources = new Map<string, Blob>([[stylesPath, new Blob([styles], { type: "text/css" })]]);
        for (const { href, type, data } of converted.pictures) {
            resources.set(href, new Blob([data], { type }));
        }
        return new FictionBook(converted.metadata, converted.documents, converted.toc, resources);
    }
}

async function bookInArchive(file: Blob): Promise<Blob> {
    const archive = await ZipArchive.open(file);
    const path = archive.paths
        // macOS adds resource forks such as `__MACOSX/._book.fb2`, which
        // end in .fb2 but aren't books.
        .filter((path) => /\.fb2$/i.test(path) && !/(^|\/)\._[^/]*$/.test(path) && !path.startsWith("__MACOSX/"))
        .sort()[0];
    if (path === undefined) {
        throw new FictionBookError("The zipped FictionBook has no .fb2 file inside.");
    }
    return archive.read(path, "text/xml");
}

interface Picture {
    id: string;
    href: string;
    type: string;
    data: Uint8Array<ArrayBuffer>;
}

/** One document to make: its file name in `text/`, the elements it's made from and their heading level. */
interface Plan {
    file: string;
    title: string | undefined;
    nodes: MarkupNode[];
    depth: number;
    toc: TocItem[];
}

/** Converts a FictionBook's tree to the documents and pictures it reads as. */
export function convertFictionBook(root: MarkupNode): {
    metadata: BookMetadata;
    documents: MemoryDocument[];
    toc: TocItem[];
    pictures: Picture[];
} {
    if (root.name !== "FictionBook") {
        throw new FictionBookError(`The root element is <${root.name}>, not <FictionBook>.`);
    }
    const bodies = elements(root, "body");
    if (bodies.length === 0) {
        throw new FictionBookError("The FictionBook has no <body>, so it has no text to show.");
    }
    const metadata = readMetadata(root);
    const pictures = readPictures(root);

    // Nested sections need ids for the table of contents to point at.
    const used = new Set(bodies.flatMap((body) => idsIn([body])));
    let counter = 0;
    const assign = (node: MarkupNode) => {
        if (node.name === "section" && !attribute(node, "id")) {
            let id: string;
            do {
                counter += 1;
                id = `fb2-section-${counter}`;
            } while (used.has(id));
            used.add(id);
            node.attributes.set("id", id);
        }
        elements(node).forEach(assign);
    };
    bodies.forEach(assign);

    const plans = plan(bodies, metadata.title || undefined);
    // Links can point forward, so every id's document is found first.
    const documentFor = new Map<string, string>();
    for (const { file, nodes } of plans) {
        for (const id of idsIn(nodes)) {
            if (!documentFor.has(id)) {
                documentFor.set(id, file);
            }
        }
    }
    const pictureFor = new Map(pictures.map(({ id, href }) => [id, href]));
    const documents = plans.map(({ file, title, nodes, depth }) => ({
        href: `text/${file}`,
        content: xhtmlDocument(
            title,
            metadata.language ?? undefined,
            nodes.map((node) => render(node, depth, { file, documentFor, pictureFor })).join(""),
            stylesPath,
        ),
    }));
    return { metadata, documents, toc: plans.flatMap(({ toc }) => toc), pictures };
}

function readMetadata(root: MarkupNode): BookMetadata {
    const info = element(element(root, "description"), "title-info");
    const text = (node: MarkupNode | undefined, name: string) => {
        const found = element(node, name);
        return found && collapsed(textOf(found));
    };
    return {
        title: text(info, "book-title") ?? "",
        authors: (info ? elements(info, "author") : []).flatMap((author) => {
            const names = ["first-name", "middle-name", "last-name"].flatMap((name) => text(author, name) ?? []);
            return names.length > 0 ? [names.join(" ")] : (text(author, "nickname") ?? []);
        }),
        language: text(info, "lang") ?? null,
        readingProgression: "ltr",
    };
}

const pictureExtensions: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/pjpeg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/svg+xml": "svg",
};

/** The pictures embedded as `<binary>` elements. Ones that don't decode, or repeat an id, are left out. */
function readPictures(root: MarkupNode): Picture[] {
    const pictures: Picture[] = [];
    const ids = new Set<string>();
    const names = new Set<string>();
    let total = 0;
    for (const binary of elements(root, "binary")) {
        const id = attribute(binary, "id");
        const data = id && !ids.has(id) ? decodeBase64(textOf(binary)) : undefined;
        if (!id || !data) {
            continue;
        }
        total += data.length;
        if (total > maxSize) {
            throw new FictionBookError("The FictionBook's pictures are too large to open.");
        }
        ids.add(id);
        const type = attribute(binary, "content-type")?.trim().toLowerCase() ?? "";
        const extension = pictureExtensions[type] ?? "";
        let base = pathComponent(id) ?? "image";
        // Ids such as `cover.jpg` already carry their extension.
        if (extension && base.toLowerCase().endsWith(`.${extension}`)) {
            base = base.slice(0, -extension.length - 1);
        }
        const name = uniqueName(base || "image", extension, names);
        const shown = Object.entries(pictureExtensions).find(([, value]) => name.toLowerCase().endsWith(`.${value}`))?.[0];
        pictures.push({ id, href: `images/${name}`, type: type || shown || "application/octet-stream", data });
    }
    return pictures;
}

/** Base64 as books wrap it, across lines, or undefined when it isn't any. */
function decodeBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
    try {
        const decoded = atob(text.replace(/[^A-Za-z0-9+/=]/g, ""));
        return decoded ? Uint8Array.from(decoded, (character) => character.charCodeAt(0)) : undefined;
    } catch {
        return undefined;
    }
}

/**
 * `name` with everything but ASCII letters, digits, `.`, `-` and `_`
 * replaced by `_`, so an id such as `../cover` can't leave its folder.
 */
function pathComponent(name: string): string | undefined {
    const result = Array.from(name)
        .slice(0, 100)
        .map((character) => (/^[A-Za-z0-9._-]$/.test(character) ? character : "_"))
        .join("")
        // A leading dot would make a hidden file or a `..` segment.
        .replace(/^\.+/, "");
    return /[^_]/.test(result) ? result : undefined;
}

/** `name`, with a number before its extension when it's taken. */
function uniqueName(name: string, extension: string, used: Set<string>): string {
    const suffix = extension ? `.${extension}` : "";
    let candidate = name + suffix;
    for (let number = 2; used.has(candidate.toLowerCase()); number += 1) {
        candidate = `${name}-${number}${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
}

/**
 * Splits the bodies into documents: one for each top-level section of the
 * main body, then one for each other body, such as the notes. What comes
 * before the first section goes in the first document, and what's between
 * sections goes with the one before it.
 */
function plan(bodies: MarkupNode[], bookTitle: string | undefined): Plan[] {
    const groups: MarkupNode[][] = [];
    let hasSection = false;
    for (const node of elements(bodies[0]!)) {
        if (groups.length === 0 || (node.name === "section" && hasSection)) {
            groups.push([]);
        }
        groups[groups.length - 1]!.push(node);
        hasSection ||= node.name === "section";
    }
    if (groups.length === 0) {
        groups.push([]);
    }

    const files = new Set<string>();
    const plans = groups.map((nodes, index): Plan => {
        const file = `section-${String(index + 1).padStart(4, "0")}.xhtml`;
        files.add(file);
        const sections = nodes.filter((node) => node.name === "section");
        let toc = sections.flatMap((section) => tocItems(section, file, false));
        const heading = nodes.find((node) => node.name === "title");
        const title = sections.length === 0 && heading ? titleText(heading) : undefined;
        if (title) {
            toc = [{ title, href: `text/${file}`, children: [] }];
        }
        return { file, title: toc[0]?.title ?? bookTitle, nodes, depth: 0, toc };
    });
    for (const body of bodies.slice(1)) {
        const file = uniqueName(pathComponent(attribute(body, "name") ?? "") ?? "body", "xhtml", files);
        const heading = element(body, "title");
        const title = (heading && titleText(heading)) ?? "Notes";
        // Each note is a section with a short title, such as its number,
        // which shouldn't be the largest heading.
        plans.push({ file, title, nodes: elements(body), depth: 1, toc: [{ title, href: `text/${file}`, children: [] }] });
    }
    return plans;
}

/** The entries for a section and those in it. The sections of one without a title take its place. */
function tocItems(section: MarkupNode, file: string, anchored: boolean): TocItem[] {
    const children = elements(section, "section").flatMap((child) => tocItems(child, file, true));
    const heading = element(section, "title");
    const title = heading && titleText(heading);
    if (!title) {
        return children;
    }
    const id = anchored ? attribute(section, "id") : undefined;
    return [{ title, href: `text/${file}${id ? `#${id}` : ""}`, children }];
}

/** A `<title>` on one line. Its paragraphs are joined with spaces, since they often have none between them. */
function titleText(title: MarkupNode): string | undefined {
    const lines = elements(title, "p").flatMap((line) => collapsed(textOf(line)) ?? []);
    return lines.length > 0 ? lines.join(" ") : collapsed(textOf(title));
}

/** The ids of `nodes` and every element in them, in document order. */
function idsIn(nodes: MarkupNode[]): string[] {
    const ids: string[] = [];
    const collect = (node: MarkupNode) => {
        const id = attribute(node, "id");
        if (id) {
            ids.push(id);
        }
        elements(node).forEach(collect);
    };
    nodes.forEach(collect);
    return ids;
}

interface Context {
    /** The file being written, so links within it stay fragments. */
    file: string;
    documentFor: Map<string, string>;
    pictureFor: Map<string, string>;
}

/** The HTML element, and class, each FictionBook element becomes. Others are dropped and their content kept. */
const wrappers: Record<string, [tag: string, className?: string]> = {
    p: ["p"],
    subtitle: ["p", "subtitle"],
    "text-author": ["p", "text-author"],
    date: ["p", "date"],
    v: ["div", "v"],
    epigraph: ["blockquote", "epigraph"],
    cite: ["blockquote", "cite"],
    poem: ["div", "poem"],
    stanza: ["div", "stanza"],
    annotation: ["div", "annotation"],
    emphasis: ["em"],
    strong: ["strong"],
    sub: ["sub"],
    sup: ["sup"],
    code: ["code"],
    strikethrough: ["del"],
    style: ["span"],
    table: ["table"],
    tr: ["tr"],
};

/** Elements that hold only other elements, whose whitespace is the book's indentation. */
const containers = new Set(["section", "title", "epigraph", "cite", "poem", "stanza", "annotation", "table", "tr"]);

/** The XHTML for an element. `depth` is how many sections it's in, which sets its titles' heading level. */
function render(node: MarkupNode, depth: number, context: Context): string {
    const own = attribute(node, "id");
    const id = own === undefined ? "" : ` id="${escapeXhtml(own)}"`;
    const inside = (level = depth) => renderChildren(node, level, context);
    const wrapper = Object.hasOwn(wrappers, node.name) ? wrappers[node.name] : undefined;
    if (wrapper) {
        const [tag, className] = wrapper;
        return `<${tag}${className ? ` class="${className}"` : ""}${id}>${inside()}</${tag}>`;
    }
    switch (node.name) {
        case "section":
            return `<section${id}>${inside(depth + 1)}</section>`;
        case "title":
            return renderTitle(node, id, depth, context);
        case "empty-line":
            return `<p class="empty-line"${id}></p>`;
        case "td":
        case "th":
            return `<${node.name}${id}${spans(node)}>${inside()}</${node.name}>`;
        case "image":
            return renderImage(node, id, context);
        case "a": {
            const href = resolveLink(attribute(node, "href"), context);
            const link = href === undefined ? "" : ` href="${escapeXhtml(href)}"`;
            const note = attribute(node, "type") === "note" ? ` class="note" epub:type="noteref"` : "";
            return `<a${id}${link}${note}>${inside()}</a>`;
        }
        default:
            // One with an id still needs a target for links.
            return (id ? `<span${id}></span>` : "") + inside();
    }
}

function renderChildren(node: MarkupNode, depth: number, context: Context): string {
    const dropsBlank = containers.has(node.name);
    return node.children
        .map((child) => {
            if (typeof child !== "string") {
                return render(child, depth, context);
            }
            return dropsBlank && isBlank(child) ? "" : escapeXhtml(child);
        })
        .join("");
}

/** A title as one heading, its paragraphs as lines, since a heading can't hold paragraphs. */
function renderTitle(node: MarkupNode, id: string, depth: number, context: Context): string {
    const level = Math.min(Math.max(depth, 1), 6);
    let body = "";
    let isFirst = true;
    for (const child of node.children) {
        if (typeof child === "string") {
            body += isBlank(child) ? "" : escapeXhtml(child);
        } else if (child.name === "p") {
            const line = attribute(child, "id");
            body += isFirst ? "" : "<br/>";
            body += line === undefined ? "" : `<span id="${escapeXhtml(line)}"></span>`;
            body += renderChildren(child, depth, context);
            isFirst = false;
        } else if (child.name !== "empty-line") {
            body += render(child, depth, context);
        }
    }
    return `<h${level} class="title"${id}>${body}</h${level}>`;
}

/** A table cell's `colspan` and `rowspan`, when they're numbers. */
function spans(cell: MarkupNode): string {
    return ["colspan", "rowspan"]
        .map((name) => {
            const value = attribute(cell, name) ?? "";
            return /^\+?\d{1,9}$/.test(value) && Number(value) > 0 ? ` ${name}="${Number(value)}"` : "";
        })
        .join("");
}

function renderImage(node: MarkupNode, id: string, context: Context): string {
    const picture = context.pictureFor.get((attribute(node, "href") ?? "").replace(/^#/, ""));
    if (picture === undefined) {
        return "";
    }
    const title = attribute(node, "title");
    return `<img${id} src="../${escapeXhtml(picture)}" alt="${escapeXhtml(attribute(node, "alt") ?? "")}"`
        + `${title === undefined ? "" : ` title="${escapeXhtml(title)}"`}/>`;
}

/**
 * Where a link goes in the converted documents. A link to an id goes to
 * the document the id ended up in. Others are kept, except scripts.
 */
function resolveLink(href: string | undefined, context: Context): string | undefined {
    const trimmed = href?.trim();
    // Browsers ignore control characters and spaces around and inside a scheme.
    // eslint-disable-next-line no-control-regex
    if (trimmed === undefined || /^javascript:/i.test(trimmed.replace(/[\u0000-\u0020]/g, ""))) {
        return undefined;
    }
    if (!trimmed.startsWith("#")) {
        return trimmed;
    }
    const target = trimmed.slice(1);
    const file = context.documentFor.get(target);
    return file === undefined || file === context.file ? trimmed : `${file}#${target}`;
}
