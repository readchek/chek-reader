/** The file's records, each running to the start of the next. */
export declare class PalmDatabase {
    private readonly data;
    private readonly offsets;
    constructor(data: Uint8Array);
    get count(): number;
    record(index: number): Uint8Array;
    /**
     * The record an index field names, or undefined when it names none or
     * one outside the file. Joint files can write indices before their
     * second book as negative numbers, so the addition wraps in 32 bits.
     */
    resolve(field: number, partStart: number): number | undefined;
}
/** What an index field holds when there's nothing to name. */
export declare const none = 4294967295;
/** The metadata records this reader uses. */
export declare const tags: {
    author: number;
    kf8Boundary: number;
    fixedLayout: number;
    updatedTitle: number;
    language: number;
    pageProgression: number;
};
/** The headers of one book. Record indices are relative to its first record. */
export declare class MobiHeader {
    readonly compression: "none" | "palmDoc" | "huffCdic";
    readonly textLength: number;
    readonly textRecordCount: number;
    readonly version: number;
    /** Which kinds of extra data follow the text in each text record. */
    readonly extraDataFlags: number;
    readonly firstImage: number;
    readonly huffRecord: number;
    readonly huffCount: number;
    readonly ncx: number;
    readonly fdst: number;
    readonly skeletons: number;
    readonly fragments: number;
    private readonly fullName;
    private readonly locale;
    private readonly isUtf8;
    private readonly metadata;
    constructor(record: Uint8Array);
    get isKf8(): boolean;
    get hasMetadata(): boolean;
    /** Text in the book's encoding. Anything invalid becomes U+FFFD. */
    decode(bytes: Uint8Array): string;
    /** Every value of a metadata record, leaving out empty ones. */
    strings(type: number): string[];
    /** A numeric metadata record. */
    integer(type: number): number | undefined;
    get title(): string;
    get language(): string | null;
    private trimmed;
}
