import type { MemoryDocument } from "../memory.js";
import type { TocItem } from "../publication.js";
/** A contents entry from the book's index: where it goes, in the text. */
export interface Mobi6Entry {
    position: number;
    title: string;
    depth: number;
}
export declare function convertMobi6(text: string, book: {
    title: string;
    language: string | null;
    contents: Mobi6Entry[];
    /** The path of a picture, by its number. */
    picture: (number: number) => string | undefined;
    decode: (binary: string) => string;
}): {
    documents: MemoryDocument[];
    toc: TocItem[];
};
