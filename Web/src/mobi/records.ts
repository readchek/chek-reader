// The indexes and resources in a book's records after its text.

import { inflateZlib } from "../zip.js";
import { Bytes, MobiError, MobiLimitError, limits, startsWith } from "./bytes.js";
import type { PalmDatabase } from "./header.js";

/** An index entry: its name, and the values of each tag. */
export interface IndexEntry {
    name: Uint8Array;
    tags: Map<number, number[]>;
}

/** A row of an index's tag table. */
interface TagRow {
    tag: number;
    valuesPerEntry: number;
    mask: number;
    /** Marks the end of one control byte's tags. */
    endsControlByte: boolean;
}

/**
 * An index, as the table of contents and KF8's file tables are stored: a
 * header record with a table of tags, then records of entries, then
 * records of the strings the entries name by offset.
 */
export class MobiIndex {
    readonly entries: IndexEntry[] = [];
    /** Each string record's offsets start 0x10000 after the one before's. */
    readonly strings = new Map<number, Uint8Array>();

    constructor(database: PalmDatabase, index: number) {
        const header = new Bytes(database.record(index), "index header");
        if (!header.has("INDX", 0)) {
            throw new MobiError("One of the book's indexes is missing.");
        }
        const recordCount = header.uint32(24);
        const stringCount = header.uint32(52);
        if (recordCount + stringCount > database.count - index - 1) {
            throw new MobiError("One of the book's indexes has more records than the file.");
        }
        const { rows, controlBytes } = readTagRows(header);
        for (let number = 0; number < recordCount; number += 1) {
            this.readEntries(new Bytes(database.record(index + 1 + number), "index record"), rows, controlBytes);
        }
        for (let number = 0; number < stringCount; number += 1) {
            this.readStrings(database.record(index + 1 + recordCount + number), number * 0x10000);
        }
    }

    private readEntries(bytes: Bytes, rows: TagRow[], controlBytes: number) {
        const table = bytes.uint32(20);
        const count = bytes.uint32(24);
        if (!bytes.has("INDX", 0) || !bytes.has("IDXT", table) || !bytes.contains(table + 4, count * 2)) {
            throw new MobiError("One of the book's index records is damaged.");
        }
        if (this.entries.length + count > limits.entries) {
            throw new MobiLimitError("One of the book's indexes is longer than the reader allows.");
        }
        for (let entry = 0; entry < count; entry += 1) {
            const start = bytes.uint16(table + 4 + entry * 2);
            // The last entry ends where the table starts.
            const end = entry + 1 < count ? bytes.uint16(table + 6 + entry * 2) : table;
            const nameEnd = start + 1 + bytes.uint8(start);
            if (nameEnd > end || end > table) {
                throw new MobiError("One of the book's index entries is out of place.");
            }
            this.entries.push({
                name: bytes.slice(start + 1, nameEnd - start - 1),
                tags: readTags(bytes.data.subarray(nameEnd, end), rows, controlBytes),
            });
        }
    }

    private readStrings(record: Uint8Array, base: number) {
        let offset = 0;
        while (offset < record.length && record[offset] !== 0) {
            const number = readNumber(record, offset);
            if (!number || number.value > record.length - number.end) {
                return;
            }
            this.strings.set(base + offset, record.subarray(number.end, number.end + number.value));
            offset = number.end + number.value;
        }
    }
}

function readTagRows(header: Bytes): { rows: TagRow[]; controlBytes: number } {
    const start = header.uint32(4);
    if (!header.has("TAGX", start)) {
        throw new MobiError("One of the book's indexes has no tag table.");
    }
    const length = header.uint32(start + 4);
    const controlBytes = header.uint32(start + 8);
    if (length < 12 || !header.contains(start, length) || controlBytes > 16) {
        throw new MobiError("One of the book's indexes has a damaged tag table.");
    }
    const rows: TagRow[] = [];
    for (let offset = start + 12; offset + 4 <= start + length; offset += 4) {
        const [tag, valuesPerEntry, mask, end] = header.slice(offset, 4);
        rows.push({ tag: tag!, valuesPerEntry: valuesPerEntry!, mask: mask!, endsControlByte: end === 1 });
    }
    return { rows, controlBytes };
}

/** An entry's values, from its control bytes and the numbers after them. */
function readTags(data: Uint8Array, rows: TagRow[], controlBytes: number): Map<number, number[]> {
    if (controlBytes > data.length) {
        throw new MobiError("One of the book's index entries is cut short.");
    }
    let position = controlBytes;
    const next = (end = data.length) => {
        const number = readNumber(data, position, end);
        if (!number) {
            throw new MobiError("One of the book's index entries has a damaged number.");
        }
        position = number.end;
        return number.value;
    };
    // Which tags are present, and how many values, or bytes of them, each has.
    const present: { tag: number; count?: number; length?: number }[] = [];
    let controlByte = 0;
    for (const { tag, valuesPerEntry, mask, endsControlByte } of rows) {
        if (endsControlByte) {
            controlByte += 1;
            continue;
        }
        if (controlByte >= controlBytes) {
            throw new MobiError("One of the book's indexes has a damaged tag table.");
        }
        const value = data[controlByte]! & mask;
        const lowest = mask & -mask;
        if (value === 0) {
            continue;
        }
        if (value === mask && mask !== lowest) {
            // Every bit of a longer mask means a length in bytes comes first.
            present.push({ tag, length: next() });
        } else {
            present.push({ tag, count: (value / lowest) * valuesPerEntry });
        }
    }
    const tags = new Map<number, number[]>();
    for (const { tag, count = 0, length } of present) {
        const values: number[] = [];
        if (length === undefined) {
            while (values.length < count) {
                values.push(next());
            }
        } else {
            const end = position + length;
            if (end > data.length) {
                throw new MobiError("One of the book's index entries is cut short.");
            }
            while (position < end) {
                values.push(next(end));
            }
        }
        tags.set(tag, values);
    }
    return tags;
}

/** A number of up to five bytes, seven bits each, the last having its high bit set. */
function readNumber(data: Uint8Array, start: number, end = data.length): { value: number; end: number } | undefined {
    let value = 0;
    for (let index = start; index < Math.min(end, start + 5); index += 1) {
        value = value * 0x80 + (data[index]! & 0x7f);
        if (data[index]! & 0x80) {
            return { value, end: index + 1 };
        }
    }
    return undefined;
}

/** A picture or font. */
export interface MobiResource {
    path: string;
    type: string;
    data: Uint8Array;
}

// Records among the pictures that hold something else. They keep their
// number, and reading goes on past them.
const skipped = ["FLIS", "FCIS", "SRCS", "FDST", "DATP", "AUDI", "VIDE", "RESC", "CMET", "PAGE", "CRES", "CONT", "kind"];

/** The pictures and fonts from record `first`, by their number from 1, as the markup names them. */
export async function readResources(
    database: PalmDatabase,
    first: number | undefined,
    end: number,
): Promise<Map<number, MobiResource>> {
    const resources = new Map<number, MobiResource>();
    if (!first) {
        return resources;
    }
    for (let index = first; index < end; index += 1) {
        const data = database.record(index);
        const number = index - first + 1;
        if (startsWith(data, "\xE9\x8E\x0D\x0A") || startsWith(data, "BOUN")) {
            break;
        }
        if (skipped.some((signature) => startsWith(data, signature))) {
            continue;
        }
        if (startsWith(data, "FONT")) {
            // A book reads without its fonts.
            const font = await readFont(data).catch(() => undefined);
            if (font) {
                resources.set(number, { ...font, path: `fonts/${padded(number)}.${font.path}` });
            }
            continue;
        }
        const extension = pictureExtension(data);
        if (extension) {
            const type = `image/${extension === "jpg" ? "jpeg" : extension}`;
            resources.set(number, { path: `images/${padded(number)}.${extension}`, type, data });
        }
    }
    return resources;
}

/** A number padded to four digits, as files are named. */
export function padded(number: number): string {
    return String(number).padStart(4, "0");
}

function pictureExtension(data: Uint8Array): string | undefined {
    if (startsWith(data, "\xFF\xD8\xFF")) {
        return "jpg";
    }
    if (startsWith(data, "\x89PNG\r\n\x1A\n")) {
        return "png";
    }
    if (startsWith(data, "GIF87a") || startsWith(data, "GIF89a")) {
        return "gif";
    }
    if (startsWith(data, "BM") && data.length >= 14) {
        return "bmp";
    }
    return startsWith(data, "RIFF") && startsWith(data, "WEBP", 8) ? "webp" : undefined;
}

const fontTypes: [signature: string, extension: string][] = [
    ["\0\x01\0\0", "ttf"],
    ["true", "ttf"],
    ["ttcf", "ttf"],
    ["OTTO", "otf"],
    ["wOFF", "woff"],
    ["wOF2", "woff2"],
];

/** An embedded font: its start may be scrambled with a key in the record, and all of it may be compressed. */
async function readFont(record: Uint8Array): Promise<MobiResource> {
    const bytes = new Bytes(record, "FONT record");
    const size = bytes.uint32(4);
    const flags = bytes.uint32(8);
    const start = bytes.uint32(12);
    if (start < 24) {
        throw new MobiError("The font's data is out of place.");
    }
    let data = bytes.slice(start, record.length - start);
    if (flags & 2) {
        const key = bytes.slice(bytes.uint32(20), bytes.uint32(16));
        data = data.map((byte, index) => (index < 1040 && key.length > 0 ? byte ^ key[index % key.length]! : byte));
    }
    if (flags & 1) {
        if (size > Math.min(limits.size, Math.max(data.length, 1) * limits.ratio)) {
            throw new MobiLimitError("The font is larger than the reader allows.");
        }
        data = await inflateZlib(data, size);
    }
    const extension = fontTypes.find(([signature]) => startsWith(data, signature))?.[1];
    if (!extension) {
        throw new MobiError("The font isn't TrueType, OpenType or WOFF.");
    }
    return { path: extension, type: `font/${extension}`, data };
}
