// MOBI and AZW3, converted when they open so they read in the book view
// like EPUB. The conversion matches the Swift package's MOBIModule, so
// resource paths and positions, and so locators, are the same on every
// platform.

import { MemoryBook, type MemoryDocument, xhtmlType } from "./memory.js";
import { MobiError, fromBinary, toBinary } from "./mobi/bytes.js";
import { MobiHeader, PalmDatabase, tags } from "./mobi/header.js";
import { type Kf8Entry, convertKf8 } from "./mobi/kf8.js";
import { convertMobi6 } from "./mobi/mobi6.js";
import { type IndexEntry, MobiIndex, type MobiResource, readResources } from "./mobi/records.js";
import { isDamage, readText } from "./mobi/text.js";
import type { BookMetadata, TocItem } from "./publication.js";

export { MobiError } from "./mobi/bytes.js";

interface Converted {
    metadata: BookMetadata;
    documents: MemoryDocument[];
    toc: TocItem[];
    resources: Map<string, Blob>;
}

/** A MOBI or AZW3 book, opened as a publication of HTML or XHTML documents. */
export class KindleBook extends MemoryBook {
    /**
     * Opens a MOBI or AZW3 file. A joint file holds the book twice, and its
     * newer half is read, or the older one when that's damaged. Fails with
     * `DrmError` when the book is protected.
     */
    static async open(file: Blob): Promise<KindleBook> {
        const database = new PalmDatabase(new Uint8Array(await file.arrayBuffer()));
        const { metadata, documents, toc, resources } = await convert(database);
        return new KindleBook(metadata, documents, toc, resources);
    }
}

async function convert(database: PalmDatabase): Promise<Converted> {
    const header = new MobiHeader(database.record(0));
    if (header.isKf8) {
        return openKf8(database, header, 0);
    }
    const boundary = database.resolve(header.integer(tags.kf8Boundary) ?? 0, 0);
    if (boundary) {
        try {
            const second = new MobiHeader(database.record(boundary));
            if (second.isKf8) {
                return await openKf8(database, second, boundary, header);
            }
        } catch (error) {
            if (!isDamage(error)) {
                throw error;
            }
        }
    }
    return openMobi6(database, header, boundary || database.count);
}

async function openMobi6(database: PalmDatabase, header: MobiHeader, end: number): Promise<Converted> {
    const text = toBinary(readText(database, header, 0));
    const resources = await readResources(database, database.resolve(header.firstImage, 0), end);
    const metadata = metadataOf(header);
    const index = contentsIndex(database, header, 0);
    const { documents, toc } = convertMobi6(text, {
        title: metadata.title,
        language: metadata.language,
        contents: (index?.entries ?? []).flatMap((entry) => {
            const position = entry.tags.get(1)?.[0];
            return position === undefined ? [] : [{ position, ...labelOf(entry, index!, header) }];
        }),
        picture: (number) => resources.get(number)?.path,
        decode: (binary) => header.decode(fromBinary(binary)),
    });
    return { metadata, documents: laidOut(documents, header), toc, resources: blobs(resources) };
}

async function openKf8(
    database: PalmDatabase,
    header: MobiHeader,
    partStart: number,
    older?: MobiHeader,
): Promise<Converted> {
    const skeletons = database.resolve(header.skeletons, partStart);
    const fragments = database.resolve(header.fragments, partStart);
    if (skeletons === undefined || fragments === undefined) {
        throw new MobiError("The book's list of files is missing.");
    }
    const flows = database.resolve(header.fdst, partStart);
    // A joint file's second header may not say where the pictures are.
    const firstImage = database.resolve(header.firstImage, partStart)
        ?? (older && database.resolve(older.firstImage, 0));
    const text = toBinary(readText(database, header, partStart));
    const resources = await readResources(database, firstImage, database.count);
    const index = contentsIndex(database, header, partStart);
    const converted = convertKf8(text, {
        flows: flows === undefined ? undefined : database.record(flows),
        skeletons: new MobiIndex(database, skeletons),
        fragments: new MobiIndex(database, fragments),
        contents: (index?.entries ?? []).flatMap((entry): Kf8Entry[] => {
            const [fragment, offset] = entry.tags.get(6) ?? [];
            return fragment === undefined || offset === undefined
                ? []
                : [{ fragment, offset, ...labelOf(entry, index!, header) }];
        }),
        resource: (number) => resources.get(number),
    });
    const described = header.hasMetadata ? header : (older ?? header);
    const files = blobs(resources);
    for (const { path, type, text } of converted.flows) {
        files.set(path, new Blob([fromBinary(text)], { type }));
    }
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    const documents = converted.documents.map(({ href, content }) => ({
        href,
        type: xhtmlType,
        content: fromBinary(content as string),
    }));
    return {
        metadata: metadataOf(described),
        documents: laidOut(documents, described),
        // Ids in the book are bytes until here.
        toc: withHrefs(converted.toc, (href) => decoder.decode(fromBinary(href))),
        resources: files,
    };
}

function withHrefs(items: TocItem[], decode: (href: string) => string): TocItem[] {
    return items.map(({ title, href, children }) => ({ title, href: decode(href), children: withHrefs(children, decode) }));
}

/** The book's contents, or undefined when there are none or they're damaged, since it reads without. */
function contentsIndex(database: PalmDatabase, header: MobiHeader, partStart: number): MobiIndex | undefined {
    const index = database.resolve(header.ncx, partStart);
    try {
        return index === undefined ? undefined : new MobiIndex(database, index);
    } catch (error) {
        if (isDamage(error)) {
            return undefined;
        }
        throw error;
    }
}

/** A contents entry's title, from the string tag 3 names, and its depth. */
function labelOf(entry: IndexEntry, index: MobiIndex, header: MobiHeader): { title: string; depth: number } {
    return {
        title: header.decode(index.strings.get(entry.tags.get(3)?.[0] ?? -1) ?? entry.name),
        depth: entry.tags.get(4)?.[0] ?? 0,
    };
}

function metadataOf(header: MobiHeader): BookMetadata {
    return {
        title: header.title,
        authors: header.strings(tags.author),
        language: header.language,
        readingProgression: header.strings(tags.pageProgression)[0]?.toLowerCase() === "rtl" ? "rtl" : "ltr",
    };
}

function laidOut(documents: MemoryDocument[], header: MobiHeader): MemoryDocument[] {
    const fixed = header.strings(tags.fixedLayout)[0]?.toLowerCase() === "true";
    return fixed ? documents.map((document) => ({ ...document, fixed })) : documents;
}

function blobs(resources: Map<number, MobiResource>): Map<string, Blob> {
    return new Map(
        Array.from(resources.values(), ({ path, type, data }) => [path, new Blob([data as Uint8Array<ArrayBuffer>], { type })]),
    );
}
