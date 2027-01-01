// Bytes from a Kindle book. Every offset and length comes from the file,
// so each read is checked before it's made.

/** The file isn't a MOBI or AZW3 book the reader can open. */
export class MobiError extends Error {}

/** The book would unpack to more than the reader allows. */
export class MobiLimitError extends MobiError {}

/** Limits on what a book may ask of the reader. */
export const limits = {
    /** The most records, or entries in an index. */
    entries: 20_000,
    /** The most bytes its text, or one of its fonts or pictures, may take. */
    size: 512 * 1024 * 1024,
    /** How many times its compressed size the text may be. */
    ratio: 200,
};

/** Big-endian reads from one record's bytes. */
export class Bytes {
    constructor(
        readonly data: Uint8Array,
        /** What the bytes are, for error messages. */
        private readonly name: string,
    ) {}

    get length(): number {
        return this.data.length;
    }

    /** Whether `length` bytes from `offset` are within the bytes. */
    contains(offset: number, length: number): boolean {
        return offset >= 0 && length >= 0 && offset <= this.data.length - length;
    }

    private check(offset: number, length: number) {
        if (!this.contains(offset, length)) {
            throw new MobiError(`The book's ${this.name} is shorter than its headers say. The file may be cut short.`);
        }
    }

    uint8(offset: number): number {
        this.check(offset, 1);
        return this.data[offset]!;
    }

    uint16(offset: number): number {
        this.check(offset, 2);
        return this.data[offset]! * 0x100 + this.data[offset + 1]!;
    }

    uint32(offset: number): number {
        return this.uint16(offset) * 0x10000 + this.uint16(offset + 2);
    }

    slice(offset: number, length: number): Uint8Array {
        this.check(offset, length);
        return this.data.subarray(offset, offset + length);
    }

    has(signature: string, offset: number): boolean {
        return startsWith(this.data, signature, offset);
    }
}

/** Whether the ASCII `signature` is at `offset`. */
export function startsWith(data: Uint8Array, signature: string, offset = 0): boolean {
    for (let index = 0; index < signature.length; index += 1) {
        if (data[offset + index] !== signature.charCodeAt(index)) {
            return false;
        }
    }
    return true;
}

/** Bytes added one after another, up to a limit. */
export class ByteBuilder {
    private data = new Uint8Array(4096);
    length = 0;

    constructor(private readonly limit: number) {}

    private grow(count: number) {
        const length = this.length + count;
        if (length > this.limit) {
            throw new MobiLimitError("The book's text unpacks to more than the reader allows.");
        }
        if (length > this.data.length) {
            const data = new Uint8Array(Math.max(length, this.data.length * 2));
            data.set(this.data.subarray(0, this.length));
            this.data = data;
        }
    }

    push(byte: number) {
        this.grow(1);
        this.data[this.length] = byte;
        this.length += 1;
    }

    append(bytes: Uint8Array) {
        this.grow(bytes.length);
        this.data.set(bytes, this.length);
        this.length += bytes.length;
    }

    /** Adds `count` bytes again from `distance` back. They may overlap the ones they make. */
    repeat(distance: number, count: number) {
        this.grow(count);
        for (let index = 0; index < count; index += 1) {
            this.data[this.length] = this.data[this.length - distance]!;
            this.length += 1;
        }
    }

    bytes(): Uint8Array {
        return this.data.subarray(0, this.length);
    }
}

// The books' markup is worked on as strings with a character for each
// byte: links are byte offsets into it, and only ASCII means anything.

/** Bytes as a string with a character for each. */
export function toBinary(bytes: Uint8Array): string {
    const parts: string[] = [];
    for (let start = 0; start < bytes.length; start += 8192) {
        parts.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
    }
    return parts.join("");
}

/** The bytes of a string with a character for each. */
export function fromBinary(text: string): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index += 1) {
        bytes[index] = text.charCodeAt(index);
    }
    return bytes;
}
