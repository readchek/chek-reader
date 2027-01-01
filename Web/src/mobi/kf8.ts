// KF8, the format in AZW3 files and the second half of joint MOBI files.
// Its text holds flows: the first is every XHTML file cut into skeletons
// and the fragments that go in them, and the others are style sheets and
// SVG pictures. Files are put back together, then their `kindle:` URLs are
// rewritten. Links name a fragment and an offset into it, so their targets
// are found before anything changes, and get an id if they have none.

import type { MemoryDocument } from "../memory.js";
import type { TocItem } from "../publication.js";
import { Bytes, MobiError, MobiLimitError, limits, toBinary } from "./bytes.js";
import { nested } from "./contents.js";
import { type Tag, attributesOf, tagsIn } from "./markup.js";
import { type MobiIndex, type MobiResource, padded } from "./records.js";

/** The most bytes of pictures SVG pictures may hold between them, since one can be used any number of times. */
const maxEmbedded = 64 * 1024 * 1024;

/** A file's outer markup, at `start` in the text, followed by its fragments. */
interface Skeleton {
    fragmentCount: number;
    start: number;
    length: number;
}

/** Content for a skeleton, and where it goes, counted from the start of the text. */
interface Fragment {
    insertAt: number;
    length: number;
}

/** A file put back together, and the offsets in the text it covers. */
interface Part {
    text: string;
    start: number;
    end: number;
}

/** A contents entry: a fragment and an offset into it. */
export interface Kf8Entry {
    fragment: number;
    offset: number;
    title: string;
    depth: number;
}

export function convertKf8(
    text: string,
    book: {
        flows: Uint8Array | undefined;
        skeletons: MobiIndex;
        fragments: MobiIndex;
        contents: Kf8Entry[];
        /** A picture or font, by its number. */
        resource: (number: number) => MobiResource | undefined;
    },
): { documents: Omit<MemoryDocument, "type">[]; flows: { path: string; type: string; text: string }[]; toc: TocItem[] } {
    const [main = "", ...others] = splitFlows(text, book.flows);
    const fragments = readFragments(book.fragments);
    const parts = buildParts(main, readSkeletons(book.skeletons), fragments);
    const links = new LinkTargets(parts, fragments);

    const flows = others.map((flow, index) => {
        const isPicture = /^[ \t\n\r\f]*<(svg|\?xml)/.test(flow);
        return {
            path: isPicture ? `images/flow${padded(index + 1)}.svg` : `styles/flow${padded(index + 1)}.css`,
            type: isPicture ? "image/svg+xml" : "text/css",
            text: flow,
        };
    });
    // Files, style sheets and pictures are each one folder down, so the
    // same relative paths work in all of them. What doesn't resolve stays.
    const rewrite = (source: string, embed?: (resource: MobiResource) => string | undefined) =>
        source.replace(kindleUrls, (url) => {
            const target = parseKindleUrl(url);
            const resource = target?.embed === undefined ? undefined : book.resource(target.embed);
            const embedded = resource && embed?.(resource);
            if (embedded) {
                return embedded;
            }
            const path = resource
                ? resource.path
                : target?.flow !== undefined
                    ? flows[target.flow - 1]?.path
                    : undefined;
            if (path) {
                return `../${path}`;
            }
            return (target?.position && links.href(...target.position)) ?? url;
        });

    // An SVG picture, as covers are, can't load other files when a page
    // shows it with `<img>`, so it holds the pictures in it itself.
    let embeddable = maxEmbedded;
    const embed = ({ type, data }: MobiResource) => {
        if (data.length > embeddable) {
            return undefined;
        }
        embeddable -= data.length;
        return `data:${type};base64,${btoa(toBinary(data))}`;
    };

    // Finding a target can give an id to a tag in any file, so every one is
    // found before the first file is written.
    const toc = book.contents.flatMap(({ fragment, offset, title, depth }) => {
        const href = links.href(fragment, offset);
        return href ? [{ title, href: `text/${href}`, depth }] : [];
    });
    parts.forEach(({ text }) => rewrite(text));
    return {
        documents: parts.map((_, number) => ({
            href: `text/${fileName(number)}`,
            content: rewrite(links.withIds(number)),
        })),
        flows: flows.map((flow) => ({ ...flow, text: rewrite(flow.text, flow.type === "image/svg+xml" ? embed : undefined) })),
        toc: nested(toc),
    };
}

function fileName(number: number): string {
    return `part${padded(number)}.xhtml`;
}

/** The text cut at the offsets in the book's flow record, or whole when that's damaged. */
function splitFlows(text: string, record: Uint8Array | undefined): string[] {
    const bytes = new Bytes(record ?? new Uint8Array(), "flow record");
    if (!bytes.has("FDST", 0) || !bytes.contains(8, 4)) {
        return [text];
    }
    const count = bytes.uint32(8);
    if (count === 0 || !bytes.contains(12, count * 8 - 4)) {
        return [text];
    }
    const starts = Array.from({ length: count }, (_, index) => bytes.uint32(12 + index * 8));
    starts.push(text.length);
    if (starts[0] !== 0 || starts.some((start, index) => start < (starts[index - 1] ?? 0))) {
        return [text];
    }
    return starts.slice(1).map((end, index) => text.slice(starts[index], end));
}

/** Tag 1 is how many fragments a file has, and tag 6 where its markup starts and how long it is. */
function readSkeletons(index: MobiIndex): Skeleton[] {
    return index.entries.map(({ tags }) => {
        const fragmentCount = tags.get(1)?.[0];
        const [start, length] = tags.get(6) ?? [];
        if (fragmentCount === undefined || start === undefined || length === undefined) {
            throw new MobiError("One of the book's files is missing its position.");
        }
        return { fragmentCount, start, length };
    });
}

/** An entry's name is where the fragment goes, in decimal, and tag 6 ends with its length. */
function readFragments(index: MobiIndex): Fragment[] {
    return index.entries.map(({ name, tags }) => {
        const written = String.fromCharCode(...name);
        const length = tags.get(6)?.[1];
        if (!/^[+-]?[0-9]+$/.test(written) || length === undefined) {
            throw new MobiError("One of the book's fragments is missing its position.");
        }
        return { insertAt: Number(written), length };
    });
}

function buildParts(text: string, skeletons: Skeleton[], fragments: Fragment[]): Part[] {
    if (skeletons.length === 0) {
        throw new MobiError("The book lists no files.");
    }
    let next = 0;
    let total = 0;
    return skeletons.map(({ fragmentCount, start, length }) => {
        let end = start + length;
        if (end > text.length || fragmentCount > fragments.length - next) {
            throw new MobiError("One of the book's files is outside its text.");
        }
        let built = text.slice(start, end);
        for (const fragment of fragments.slice(next, next + fragmentCount)) {
            const insert = fragment.insertAt - start;
            if (insert < 0 || insert > built.length || end + fragment.length > text.length) {
                throw new MobiError("One of the book's fragments is outside its file.");
            }
            built = built.slice(0, insert) + text.slice(end, end + fragment.length) + built.slice(insert);
            end += fragment.length;
        }
        next += fragmentCount;
        total += built.length;
        if (total > limits.size) {
            throw new MobiLimitError("The book's files are larger than the reader allows.");
        }
        // Each byte belongs to one file. Tables that give the same text to
        // thousands of files would otherwise grow a small book without end.
        if (total / 2 > text.length) {
            throw new MobiError("The book uses the same text for several files.");
        }
        return { text: built, start, end };
    });
}

// A `kindle:` URL, up to what ends one in an attribute or in CSS.
const kindleUrls = /kindle:[^ \t\n\r\f"')<>]*/g;

/** What a `kindle:` URL names: a resource or flow by number, or a fragment and an offset into it. */
function parseKindleUrl(url: string): { embed?: number; flow?: number; position?: [number, number] } | undefined {
    const numbered = /^kindle:(embed|flow):([0-9a-v]{1,12})(?:[?#]|$)/i.exec(url);
    if (numbered) {
        const number = parseInt(numbered[2]!, 32);
        return numbered[1]!.toLowerCase() === "embed" ? { embed: number } : { flow: number };
    }
    const position = /^kindle:pos:fid:([0-9a-v]{1,12}):off:([0-9a-v]{1,12})(?:\?|$)/i.exec(url);
    return position ? { position: [parseInt(position[1]!, 32), parseInt(position[2]!, 32)] } : undefined;
}

/** Finds the tags links point to, and gives an id to those without one. */
class LinkTargets {
    private readonly hrefs = new Map<string, string | undefined>();
    /** The ids to add to each file, by where their tag starts. */
    private readonly added = new Map<number, Map<number, Tag>>();
    private readonly tags = new Map<number, Tag[]>();

    constructor(
        private readonly parts: Part[],
        private readonly fragments: Fragment[],
    ) {}

    /** The href, from the text folder, of the place `offset` bytes into a fragment. */
    href(fragment: number, offset: number): string | undefined {
        const key = `${fragment}:${offset}`;
        if (!this.hrefs.has(key)) {
            this.hrefs.set(key, this.find(fragment, offset));
        }
        return this.hrefs.get(key);
    }

    private find(fragment: number, offset: number): string | undefined {
        const position = (this.fragments[fragment]?.insertAt ?? NaN) + offset;
        const number = this.parts.findIndex(({ start, end }) => start <= position && position < end);
        const part = this.parts[number];
        if (!part) {
            return undefined;
        }
        let tags = this.tags.get(number);
        if (!tags) {
            tags = tagsIn(part.text).filter(({ kind }) => kind === "start");
            this.tags.set(number, tags);
        }
        const tag = targetIn(tags, position - part.start);
        if (!tag || tag.name === "html" || tag.name === "head" || tag.name === "body") {
            return fileName(number);
        }
        const id = attributesOf(tag, part.text).find(([name]) => name === "id")?.[1];
        if (id) {
            // Written in the file as bytes, and compared with it there.
            return `${fileName(number)}#${id}`;
        }
        const added = this.added.get(number) ?? new Map<number, Tag>();
        this.added.set(number, added.set(tag.start, tag));
        return `${fileName(number)}#kf8pos-${tag.start}`;
    }

    /** A file's markup with the ids its targets need. */
    withIds(number: number): string {
        const { text } = this.parts[number]!;
        const added = [...(this.added.get(number)?.values() ?? [])].sort((a, b) => a.start - b.start);
        let cursor = 0;
        let output = "";
        for (const { start, name } of added) {
            const nameEnd = start + 1 + name.length;
            output += `${text.slice(cursor, nameEnd)} id="kf8pos-${start}"`;
            cursor = nameEnd;
        }
        return output + text.slice(cursor);
    }
}

/** The start tag `offset` is in, or the first after it. */
function targetIn(tags: Tag[], offset: number): Tag | undefined {
    let low = 0;
    let high = tags.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (tags[middle]!.end <= offset) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    return tags[low];
}
