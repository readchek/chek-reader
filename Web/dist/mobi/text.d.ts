import type { MobiHeader, PalmDatabase } from "./header.js";
/** The unpacked text of the book whose header is record `partStart`. */
export declare function readText(database: PalmDatabase, header: MobiHeader, partStart: number): Uint8Array;
/**
 * The length of a record's text without the extra data after it. Each flag
 * above the lowest adds an entry that ends in its own size, written
 * backward; the lowest adds a few bytes counted in the last one left.
 */
export declare function textLength(record: Uint8Array, flags: number): number;
/**
 * PalmDOC compression. A byte is itself, a count of bytes to copy (1 to
 * 8), the start of a reference back (0x80 to 0xBF), or a space and a
 * letter (0xC0 and up).
 */
export declare function unpackPalmDoc(input: Uint8Array, limit: number): Uint8Array;
/**
 * HUFF/CDIC compression: codes of 1 to 32 bits that name phrases, which may
 * be packed themselves. A phrase is unpacked once and kept, and one that
 * contains itself is refused. Codes are kept as 32 bits, aligned left.
 */
export declare class HuffCdic {
    private readonly codes;
    private readonly min;
    private readonly max;
    private readonly phrases;
    constructor(huff: Uint8Array, cdics: Uint8Array[]);
    unpack(input: Uint8Array, limit: number, depth?: number): Uint8Array;
}
/** Whether an error is damage, rather than a limit or DRM, so that another copy of the book is worth trying. */
export declare function isDamage(error: unknown): boolean;
