// A book's text records, unpacked into the markup they hold.

import { ByteBuilder, Bytes, MobiError, MobiLimitError, limits } from "./bytes.js";
import type { MobiHeader, PalmDatabase } from "./header.js";

/** The unpacked text of the book whose header is record `partStart`. */
export function readText(database: PalmDatabase, header: MobiHeader, partStart: number): Uint8Array {
    const first = partStart + 1;
    if (header.textRecordCount === 0 || first + header.textRecordCount > database.count) {
        throw new MobiError("The book's text records are missing.");
    }
    const huffCdic = header.compression === "huffCdic" ? loadHuffCdic(database, header, partStart) : undefined;
    const text = new ByteBuilder(limits.size);
    let packed = 0;
    for (let index = first; index < first + header.textRecordCount; index += 1) {
        const record = database.record(index);
        const input = record.subarray(0, textLength(record, header.extraDataFlags));
        packed += input.length;
        // Checked while a record is unpacked rather than after, since a few
        // bytes of nested phrases can stand for gigabytes.
        const limit = Math.max(0, Math.min(limits.size, packed * limits.ratio) - text.length);
        if (header.compression === "none") {
            text.append(input);
        } else {
            text.append(huffCdic ? huffCdic.unpack(input, limit) : unpackPalmDoc(input, limit));
        }
    }
    // Some writers leave bytes past the recorded length in the last record.
    return text.bytes().subarray(0, header.textLength);
}

/**
 * The length of a record's text without the extra data after it. Each flag
 * above the lowest adds an entry that ends in its own size, written
 * backward; the lowest adds a few bytes counted in the last one left.
 */
export function textLength(record: Uint8Array, flags: number): number {
    let end = record.length;
    for (let rest = flags >> 1; rest !== 0; rest >>= 1) {
        if (rest & 1) {
            end -= entrySize(record, end);
        }
    }
    if (flags & 1 && end > 0) {
        end -= (record[end - 1]! & 3) + 1;
    }
    return Math.max(0, end);
}

/** The size of the entry ending at `end`: seven bits a byte, up to four, the last read having its high bit set. */
function entrySize(record: Uint8Array, end: number): number {
    let size = 0;
    for (let index = 0; index < 4 && end - index > 0; index += 1) {
        const byte = record[end - index - 1]!;
        size |= (byte & 0x7f) << (7 * index);
        if (byte & 0x80) {
            break;
        }
    }
    return size;
}

/**
 * PalmDOC compression. A byte is itself, a count of bytes to copy (1 to
 * 8), the start of a reference back (0x80 to 0xBF), or a space and a
 * letter (0xC0 and up).
 */
export function unpackPalmDoc(input: Uint8Array, limit: number): Uint8Array {
    const output = new ByteBuilder(limit);
    let position = 0;
    while (position < input.length) {
        const byte = input[position]!;
        position += 1;
        if (byte >= 1 && byte <= 8) {
            if (position + byte > input.length) {
                throw new MobiError("A text record ends in the middle of a run.");
            }
            output.append(input.subarray(position, position + byte));
            position += byte;
        } else if (byte >= 0x80 && byte < 0xc0) {
            const pair = ((byte << 8) | (input[position] ?? 0)) & 0x3fff;
            const distance = pair >> 3;
            if (position >= input.length || distance === 0 || distance > output.length) {
                throw new MobiError("A text record refers back past its start.");
            }
            position += 1;
            output.repeat(distance, (pair & 7) + 3);
        } else if (byte >= 0xc0) {
            output.push(0x20);
            output.push(byte ^ 0x80);
        } else {
            output.push(byte);
        }
    }
    return output.bytes();
}

function loadHuffCdic(database: PalmDatabase, header: MobiHeader, partStart: number): HuffCdic {
    const first = database.resolve(header.huffRecord, partStart);
    if (first === undefined || header.huffCount < 1 || header.huffCount > database.count - first) {
        throw new MobiError("The book's HUFF records are missing.");
    }
    const records = Array.from({ length: header.huffCount }, (_, index) => database.record(first + index));
    return new HuffCdic(records[0]!, records.slice(1));
}

/**
 * HUFF/CDIC compression: codes of 1 to 32 bits that name phrases, which may
 * be packed themselves. A phrase is unpacked once and kept, and one that
 * contains itself is refused. Codes are kept as 32 bits, aligned left.
 */
export class HuffCdic {
    private readonly codes: { length: number; isWhole: boolean; max: number }[] = [];
    private readonly min: number[] = [0];
    private readonly max: number[] = [0];
    private readonly phrases: { bytes: Uint8Array; state: "packed" | "unpacking" | "ready" }[] = [];

    constructor(huff: Uint8Array, cdics: Uint8Array[]) {
        const bytes = new Bytes(huff, "HUFF record");
        if (!bytes.has("HUFF", 0) || bytes.uint32(4) !== 0x18) {
            throw new MobiError("The book's HUFF record has an unknown header.");
        }
        const byFirstByte = bytes.uint32(8);
        const byLength = bytes.uint32(12);
        for (let index = 0; index < 256; index += 1) {
            const value = bytes.uint32(byFirstByte + index * 4);
            const length = value & 0x1f;
            const isWhole = (value & 0x80) !== 0;
            if (length === 0 || (length <= 8 && !isWhole)) {
                throw new MobiError("The book's HUFF table is damaged.");
            }
            this.codes.push({ length, isWhole, max: ((value >>> 8) + 1) * 2 ** (32 - length) - 1 });
        }
        for (let length = 1; length <= 32; length += 1) {
            const offset = byLength + (length - 1) * 8;
            this.min.push(bytes.uint32(offset) * 2 ** (32 - length));
            this.max.push((bytes.uint32(offset + 4) + 1) * 2 ** (32 - length) - 1);
        }
        for (const cdic of cdics) {
            const bytes = new Bytes(cdic, "CDIC record");
            if (!bytes.has("CDIC", 0) || bytes.uint32(4) !== 0x10 || bytes.uint32(12) > 16) {
                throw new MobiError("One of the book's CDIC records is damaged.");
            }
            const count = Math.min(2 ** bytes.uint32(12), bytes.uint32(8) - this.phrases.length);
            for (let index = 0; index < count; index += 1) {
                const offset = bytes.uint16(16 + index * 2);
                const header = bytes.uint16(16 + offset);
                this.phrases.push({
                    bytes: bytes.slice(18 + offset, header & 0x7fff),
                    state: header & 0x8000 ? "ready" : "packed",
                });
            }
        }
    }

    unpack(input: Uint8Array, limit: number, depth = 0): Uint8Array {
        // Real dictionaries nest a few levels at most.
        if (depth >= 32) {
            throw new MobiError("The book's CDIC phrases nest too deeply.");
        }
        const output = new ByteBuilder(limit);
        const bits = input.length * 8;
        const byte = (index: number) => input[index] ?? 0;
        for (let position = 0; ;) {
            const at = position >> 3;
            const shift = position & 7;
            const word = (byte(at) << 24) | (byte(at + 1) << 16) | (byte(at + 2) << 8) | byte(at + 3);
            const code = ((word << shift) | (byte(at + 4) >> (8 - shift))) >>> 0;
            const known = this.codes[code >>> 24]!;
            let { length, max } = known;
            if (!known.isWhole) {
                while (length < 32 && code < this.min[length]!) {
                    length += 1;
                }
                max = this.max[length]!;
            }
            position += length;
            if (position > bits) {
                return output.bytes();
            }
            const phrase = max >= code ? this.phrases[Math.floor((max - code) / 2 ** (32 - length))] : undefined;
            if (!phrase || phrase.state === "unpacking") {
                throw new MobiError("The book's HUFF-compressed text is damaged.");
            }
            if (phrase.state === "packed") {
                phrase.state = "unpacking";
                phrase.bytes = this.unpack(phrase.bytes, limit - output.length, depth + 1);
                phrase.state = "ready";
            }
            output.append(phrase.bytes);
        }
    }
}

/** Whether an error is damage, rather than a limit or DRM, so that another copy of the book is worth trying. */
export function isDamage(error: unknown): boolean {
    return error instanceof MobiError && !(error instanceof MobiLimitError);
}
