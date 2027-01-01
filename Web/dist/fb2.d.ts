import { MemoryBook, type MemoryDocument } from "./memory.js";
import type { BookMetadata, TocItem } from "./publication.js";
import { type MarkupNode } from "./xml.js";
/** The file isn't a FictionBook the reader can open. */
export declare class FictionBookError extends Error {
}
/** A FictionBook, opened as a publication of XHTML documents. */
export declare class FictionBook extends MemoryBook {
    /** Opens a `.fb2` file, or one zipped as `.fb2.zip` or `.fbz`. */
    static open(file: Blob): Promise<FictionBook>;
}
interface Picture {
    id: string;
    href: string;
    type: string;
    data: Uint8Array<ArrayBuffer>;
}
/** Converts a FictionBook's tree to the documents and pictures it reads as. */
export declare function convertFictionBook(root: MarkupNode): {
    metadata: BookMetadata;
    documents: MemoryDocument[];
    toc: TocItem[];
    pictures: Picture[];
};
export {};
