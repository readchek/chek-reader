/** The file isn't a MOBI or AZW3 book the reader can open. */
export declare class MobiError extends Error {
}
/** The book would unpack to more than the reader allows. */
export declare class MobiLimitError extends MobiError {
}
/** Limits on what a book may ask of the reader. */
export declare const limits: {
    /** The most records, or entries in an index. */
    entries: number;
    /** The most bytes its text, or one of its fonts or pictures, may take. */
    size: number;
    /** How many times its compressed size the text may be. */
    ratio: number;
};
/** Big-endian reads from one record's bytes. */
export declare class Bytes {
    readonly data: Uint8Array;
    /** What the bytes are, for error messages. */
    private readonly name;
    constructor(data: Uint8Array, 
    /** What the bytes are, for error messages. */
    name: string);
    get length(): number;
    /** Whether `length` bytes from `offset` are within the bytes. */
    contains(offset: number, length: number): boolean;
    private check;
    uint8(offset: number): number;
    uint16(offset: number): number;
    uint32(offset: number): number;
    slice(offset: number, length: number): Uint8Array;
    has(signature: string, offset: number): boolean;
}
/** Whether the ASCII `signature` is at `offset`. */
export declare function startsWith(data: Uint8Array, signature: string, offset?: number): boolean;
/** Bytes added one after another, up to a limit. */
export declare class ByteBuilder {
    private readonly limit;
    private data;
    length: number;
    constructor(limit: number);
    private grow;
    push(byte: number): void;
    append(bytes: Uint8Array): void;
    /** Adds `count` bytes again from `distance` back. They may overlap the ones they make. */
    repeat(distance: number, count: number): void;
    bytes(): Uint8Array;
}
/** Bytes as a string with a character for each. */
export declare function toBinary(bytes: Uint8Array): string;
/** The bytes of a string with a character for each. */
export declare function fromBinary(text: string): Uint8Array<ArrayBuffer>;
