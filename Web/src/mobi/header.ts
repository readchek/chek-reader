// The Palm database a MOBI or AZW3 file is, and the headers in the first
// record of the book, or of each of the two books in a joint file.

import { DrmError } from "../epub.js";
import { decodeWindows1252 } from "../text.js";
import { Bytes, MobiError, MobiLimitError, limits } from "./bytes.js";

/** The file's records, each running to the start of the next. */
export class PalmDatabase {
    private readonly offsets: number[] = [];

    constructor(private readonly data: Uint8Array) {
        const bytes = new Bytes(data, "record list");
        const count = bytes.uint16(76);
        if (count === 0) {
            throw new MobiError("The book has no records.");
        }
        if (count > limits.entries) {
            throw new MobiLimitError("The book has more records than the reader allows.");
        }
        const listEnd = 78 + count * 8;
        for (let index = 0; index < count; index += 1) {
            this.offsets.push(bytes.uint32(78 + index * 8));
        }
        this.offsets.push(data.length);
        // Offsets ascend from the end of the list to the end of the file.
        // Anything else would have records overlap or overrun.
        for (let index = 0; index < count; index += 1) {
            if (this.offsets[index]! < listEnd || this.offsets[index]! > this.offsets[index + 1]!) {
                throw new MobiError(`The book's record ${index} is outside the file or out of order.`);
            }
        }
    }

    get count(): number {
        return this.offsets.length - 1;
    }

    record(index: number): Uint8Array {
        if (index < 0 || index >= this.count) {
            throw new MobiError(`The book refers to record ${index}, but has only ${this.count}.`);
        }
        return this.data.subarray(this.offsets[index], this.offsets[index + 1]);
    }

    /**
     * The record an index field names, or undefined when it names none or
     * one outside the file. Joint files can write indices before their
     * second book as negative numbers, so the addition wraps in 32 bits.
     */
    resolve(field: number, partStart: number): number | undefined {
        const index = (partStart + field) % 0x1_0000_0000;
        return field === none || index >= this.count ? undefined : index;
    }
}

/** What an index field holds when there's nothing to name. */
export const none = 0xffff_ffff;

/** The metadata records this reader uses. */
export const tags = {
    author: 100,
    kf8Boundary: 121,
    fixedLayout: 122,
    updatedTitle: 503,
    language: 524,
    pageProgression: 527,
};

/** The headers of one book. Record indices are relative to its first record. */
export class MobiHeader {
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
    private readonly fullName: Uint8Array;
    private readonly locale: number;
    private readonly isUtf8: boolean;
    private readonly metadata: { type: number; data: Uint8Array }[];

    constructor(record: Uint8Array) {
        const bytes = new Bytes(record, "header record");
        const compression = { 1: "none", 2: "palmDoc", 17480: "huffCdic" } as const;
        const type = bytes.uint16(0);
        if (!Object.hasOwn(compression, type)) {
            throw new MobiError(`The book is compressed in a way the reader doesn't know (${type}).`);
        }
        this.compression = compression[type as keyof typeof compression];
        this.textLength = bytes.uint32(4);
        this.textRecordCount = bytes.uint16(8);
        // The only encryption these books define is Mobipocket DRM.
        if (bytes.uint16(12) !== 0) {
            throw new DrmError("This book is protected by Mobipocket DRM, which Chek Reader doesn't open.");
        }
        if (!bytes.has("MOBI", 16)) {
            throw new MobiError("The file has no MOBI header.");
        }
        const length = bytes.uint32(20);
        if (length < 0x18) {
            throw new MobiError("The MOBI header is too short.");
        }
        this.isUtf8 = bytes.uint32(28) === 65001;
        this.version = bytes.uint32(36);

        // Fields past the header's own length belong to something else.
        const end = 16 + length;
        const field = (offset: number) =>
            offset + 4 <= end && bytes.contains(offset, 4) ? bytes.uint32(offset) : none;
        const nameOffset = field(0x54);
        const nameLength = field(0x58);
        this.fullName = bytes.contains(nameOffset, nameLength) ? bytes.slice(nameOffset, nameLength) : new Uint8Array();
        this.locale = field(0x5c);
        this.firstImage = field(0x6c);
        this.huffRecord = field(0x70);
        this.huffCount = field(0x74);
        // Older and shorter headers have other data here.
        this.extraDataFlags = length >= 0xe4 && this.version >= 5 && bytes.contains(0xf2, 2) ? bytes.uint16(0xf2) : 0;
        this.ncx = field(0xf4);
        this.fdst = this.isKf8 ? field(0xc0) : none;
        this.fragments = this.isKf8 ? field(0xf8) : none;
        this.skeletons = this.isKf8 ? field(0xfc) : none;
        const flags = field(0x80);
        this.metadata = flags !== none && flags & 0x40 ? readMetadata(bytes, end) : [];
    }

    get isKf8(): boolean {
        return this.version >= 8;
    }

    get hasMetadata(): boolean {
        return this.metadata.length > 0;
    }

    /** Text in the book's encoding. Anything invalid becomes U+FFFD. */
    decode(bytes: Uint8Array): string {
        return this.isUtf8
            ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
            // The bytes Windows-1252 leaves undefined.
            : decodeWindows1252(bytes).replace(/[\u0081\u008D\u008F\u0090\u009D]/g, "\uFFFD");
    }

    /** Every value of a metadata record, leaving out empty ones. */
    strings(type: number): string[] {
        return this.metadata.filter((record) => record.type === type).flatMap(({ data }) => this.trimmed(data) ?? []);
    }

    /** A numeric metadata record. */
    integer(type: number): number | undefined {
        const data = this.metadata.find((record) => record.type === type)?.data;
        return data?.length === 4 ? new Bytes(data, "metadata").uint32(0) : undefined;
    }

    get title(): string {
        return this.strings(tags.updatedTitle)[0] ?? this.trimmed(this.fullName) ?? "";
    }

    get language(): string | null {
        return this.strings(tags.language)[0] ?? (this.locale === none ? null : (languages[this.locale & 0xff] ?? null));
    }

    private trimmed(bytes: Uint8Array): string | undefined {
        return this.decode(bytes).replace(/^[\s\p{Cc}\p{Cf}]+|[\s\p{Cc}\p{Cf}]+$/gu, "") || undefined;
    }
}

/** The typed metadata after the header. Damage keeps what came before it, since none of it is needed to read. */
function readMetadata(bytes: Bytes, offset: number): { type: number; data: Uint8Array }[] {
    const records: { type: number; data: Uint8Array }[] = [];
    if (!bytes.has("EXTH", offset) || !bytes.contains(offset, 12)) {
        return records;
    }
    const end = Math.min(bytes.length, offset + bytes.uint32(offset + 4));
    const count = bytes.uint32(offset + 8);
    let position = offset + 12;
    while (records.length < count && position + 8 <= end) {
        const length = bytes.uint32(position + 4);
        if (length < 8 || length > end - position) {
            break;
        }
        records.push({ type: bytes.uint32(position), data: bytes.slice(position + 8, length - 8) });
        position += length;
    }
    return records;
}

// Languages by the low byte of a Windows language id. The region rarely
// matters for reading.
const languages: Record<number, string> = {
    0x01: "ar", 0x02: "bg", 0x03: "ca", 0x04: "zh", 0x05: "cs", 0x06: "da", 0x07: "de", 0x08: "el",
    0x09: "en", 0x0a: "es", 0x0b: "fi", 0x0c: "fr", 0x0d: "he", 0x0e: "hu", 0x0f: "is", 0x10: "it",
    0x11: "ja", 0x12: "ko", 0x13: "nl", 0x14: "no", 0x15: "pl", 0x16: "pt", 0x17: "rm", 0x18: "ro",
    0x19: "ru", 0x1a: "hr", 0x1b: "sk", 0x1c: "sq", 0x1d: "sv", 0x1e: "th", 0x1f: "tr", 0x20: "ur",
    0x21: "id", 0x22: "uk", 0x23: "be", 0x24: "sl", 0x25: "et", 0x26: "lv", 0x27: "lt", 0x29: "fa",
    0x2a: "vi", 0x2b: "hy", 0x2c: "az", 0x2d: "eu", 0x2f: "mk", 0x36: "af", 0x37: "ka", 0x38: "fo",
    0x39: "hi", 0x3e: "ms", 0x3f: "kk", 0x41: "sw", 0x43: "uz", 0x44: "tt", 0x45: "bn", 0x46: "pa",
    0x47: "gu", 0x48: "or", 0x49: "ta", 0x4a: "te", 0x4b: "kn", 0x4c: "ml", 0x4d: "as", 0x4e: "mr",
    0x4f: "sa", 0x57: "kok",
};
