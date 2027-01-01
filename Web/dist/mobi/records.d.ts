import type { PalmDatabase } from "./header.js";
/** An index entry: its name, and the values of each tag. */
export interface IndexEntry {
    name: Uint8Array;
    tags: Map<number, number[]>;
}
/**
 * An index, as the table of contents and KF8's file tables are stored: a
 * header record with a table of tags, then records of entries, then
 * records of the strings the entries name by offset.
 */
export declare class MobiIndex {
    readonly entries: IndexEntry[];
    /** Each string record's offsets start 0x10000 after the one before's. */
    readonly strings: Map<number, Uint8Array<ArrayBufferLike>>;
    constructor(database: PalmDatabase, index: number);
    private readEntries;
    private readStrings;
}
/** A picture or font. */
export interface MobiResource {
    path: string;
    type: string;
    data: Uint8Array;
}
/** The pictures and fonts from record `first`, by their number from 1, as the markup names them. */
export declare function readResources(database: PalmDatabase, first: number | undefined, end: number): Promise<Map<number, MobiResource>>;
/** A number padded to four digits, as files are named. */
export declare function padded(number: number): string;
