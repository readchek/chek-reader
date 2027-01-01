import type { MemoryDocument } from "../memory.js";
import type { TocItem } from "../publication.js";
import { type MobiIndex, type MobiResource } from "./records.js";
/** A contents entry: a fragment and an offset into it. */
export interface Kf8Entry {
    fragment: number;
    offset: number;
    title: string;
    depth: number;
}
export declare function convertKf8(text: string, book: {
    flows: Uint8Array | undefined;
    skeletons: MobiIndex;
    fragments: MobiIndex;
    contents: Kf8Entry[];
    /** A picture or font, by its number. */
    resource: (number: number) => MobiResource | undefined;
}): {
    documents: Omit<MemoryDocument, "type">[];
    flows: {
        path: string;
        type: string;
        text: string;
    }[];
    toc: TocItem[];
};
