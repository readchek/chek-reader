// Builds small MOBI and KF8 files, so no books are committed. They're the
// books the Swift package's MOBI tests open, from its MOBIFixture.

import { deflateSync } from "node:zlib";

const none = 0xffffffff;

const be16 = (value) => Buffer.from([value >> 8, value & 0xff]);

export function be32(...values) {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    return bytes;
}

/** A Palm database holding `records`. */
function database(records) {
    const head = Buffer.alloc(78);
    head.write("Fixture", 0);
    head.write("BOOKMOBI", 60);
    head.writeUInt16BE(records.length, 76);
    const list = [];
    let offset = 78 + records.length * 8 + 2;
    records.forEach((record, index) => {
        list.push(be32(offset, index));
        offset += record.length;
    });
    return Buffer.concat([head, ...list, Buffer.alloc(2), ...records]);
}

/** PalmDOC compression: back references, a space and a letter, and literal runs. */
export function palmDoc(input) {
    const output = [];
    const isPlain = (byte) => byte === 0 || (byte >= 9 && byte < 0x80);
    for (let position = 0; position < input.length;) {
        let length = 0;
        let distance = 0;
        for (let start = Math.max(0, position - 2047); start < position; start += 1) {
            let same = 0;
            while (same < 10 && position + same < input.length && input[start + same] === input[position + same]) same += 1;
            if (same > length) [length, distance] = [same, position - start];
        }
        if (length >= 3) {
            output.push(...be16(0x8000 | (distance << 3) | (length - 3)));
            position += length;
        } else if (input[position] === 0x20 && input[position + 1] >= 0x40 && input[position + 1] < 0x80) {
            output.push(input[position + 1] ^ 0x80);
            position += 2;
        } else if (isPlain(input[position])) {
            output.push(input[position]);
            position += 1;
        } else {
            const run = [];
            for (; run.length < 8 && position < input.length && !isPlain(input[position]); position += 1) run.push(input[position]);
            output.push(run.length, ...run);
        }
    }
    return Buffer.from(output);
}

/** A number as index entries hold it. */
function number(value) {
    const groups = [value & 0x7f];
    for (let rest = value >> 7; rest > 0; rest >>= 7) groups.unshift(rest & 0x7f);
    groups[groups.length - 1] |= 0x80;
    return groups;
}

/**
 * An index's records. `tags` are pairs of a tag and how many values it
 * has, each with a bit of one control byte. `labels` go in a string
 * record, and tag 3 of an entry, a label, is written as its offset there.
 */
export function index(tags, entries, labels = []) {
    const header = (start, count, strings) =>
        Buffer.concat([Buffer.from("INDX"), be32(0xc0, 0, 0, 0, start, count, 65001, none, 0, 0, 0, 0, strings), Buffer.alloc(0xc0 - 56)]);
    const strings = [];
    const offsets = {};
    for (const label of labels) {
        offsets[label] = strings.length;
        strings.push(...number(Buffer.byteLength(label)), ...Buffer.from(label));
    }
    const main = Buffer.concat([
        header(0, 1, labels.length > 0 ? 1 : 0),
        Buffer.from("TAGX"),
        be32(12 + 4 * (tags.length + 1), 1),
        ...tags.map(([tag, count], bit) => Buffer.from([tag, count, 1 << bit, 0])),
        Buffer.from([0, 0, 0, 1]),
    ]);
    const body = [];
    const positions = [];
    for (const [name, values] of entries) {
        positions.push(0xc0 + body.length);
        const present = tags.filter(([tag]) => tag in values);
        body.push(name.length, ...Buffer.from(name), present.reduce((bits, tag) => bits | (1 << tags.indexOf(tag)), 0));
        for (const [tag] of present) {
            const written = tag === 3 && typeof values[3] === "string" ? [offsets[values[3]]] : values[tag];
            body.push(...written.flatMap(number));
        }
    }
    const record = Buffer.concat([
        header(0xc0 + body.length, entries.length, 0),
        Buffer.from(body),
        Buffer.from("IDXT"),
        ...positions.map(be16),
        Buffer.alloc(3),
    ]);
    return labels.length > 0 ? [main, record, Buffer.from([...strings, 0])] : [main, record];
}

/** The records of one book, its header first. Indices in it count from there. */
export function records(text, options = {}) {
    const {
        compression = 1, encoding = 65001, version = 6, fullName = "Fixture Title", locale = 9, encryption = 0,
        exth = [], flags = 0, trailer = [], recordSize = 4096, textLength,
        ncx = [], skeletons = [], fragments = [], fdst, images = [], huff = [], noEnd = false,
    } = options;
    const bytes = Buffer.from(text);
    const all = [undefined];
    for (let start = 0; start < Math.max(bytes.length, 1); start += recordSize) {
        const chunk = bytes.subarray(start, start + recordSize);
        all.push(Buffer.concat([compression === 2 ? palmDoc(chunk) : chunk, Buffer.from(trailer)]));
    }
    const textRecords = all.length - 1;
    const place = (group) => (group.length > 0 ? all.push(...group) - group.length : none);
    const at = {
        ncx: place(ncx), skeletons: place(skeletons), fragments: place(fragments),
        fdst: place(fdst ? [fdst] : []), huff: place(huff), images: place(images),
    };
    if (!noEnd) all.push(Buffer.concat([Buffer.from("FLIS"), Buffer.alloc(32)]), Buffer.from([0xe9, 0x8e, 0x0d, 0x0a]));

    const head = Buffer.alloc(16 + 0xf8);
    head.writeUInt16BE(compression, 0);
    head.writeUInt32BE(textLength ?? bytes.length, 4);
    head.writeUInt16BE(textRecords, 8);
    head.writeUInt16BE(recordSize, 10);
    head.writeUInt16BE(encryption, 12);
    head.write("MOBI", 16);
    const fields = {
        0x14: 0xf8, 0x18: 2, 0x1c: encoding, 0x24: version, 0x5c: locale, 0x6c: at.images, 0x70: at.huff, 0x74: huff.length,
        0x80: exth.length > 0 ? 0x40 : 0, 0xc0: at.fdst, 0xf4: at.ncx, 0xf8: at.fragments, 0xfc: at.skeletons, 0x104: none,
    };
    for (const [offset, value] of Object.entries(fields)) head.writeUInt32BE(value, Number(offset));
    head.writeUInt16BE(flags, 0xf2);
    const body = Buffer.concat(exth.map(([type, value]) => {
        const data = typeof value === "number" ? be32(value) : Buffer.from(value);
        return Buffer.concat([be32(type, data.length + 8), data]);
    }));
    const metadata = exth.length > 0 ? [Buffer.from("EXTH"), be32(body.length + 12, exth.length), body, Buffer.alloc(-body.length & 3)] : [];
    const name = Buffer.from(fullName);
    const nameOffset = Buffer.concat([head, ...metadata]).length;
    head.writeUInt32BE(nameOffset, 0x54);
    head.writeUInt32BE(name.length, 0x58);
    all[0] = Buffer.concat([head, ...metadata, name, Buffer.alloc(2)]);
    return all;
}

export function book(text, options) {
    return database(records(text, options));
}

/** A joint file: a MOBI 6 book, then the same one as KF8 with its own headers. */
export function joint(older, newer) {
    const first = records(older.text, { ...older, exth: [[121, 0]], noEnd: true });
    first.push(Buffer.from("BOUNDARY"));
    // The second header's index, now that it's known.
    const at = first[0].indexOf(be32(121, 12));
    first[0].writeUInt32BE(first.length, at + 8);
    return database([...first, ...records(newer.text, newer)]);
}

export const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake jpeg")]);
export const font = Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.from("font")]);

/** `font` as a book holds it, compressed and then scrambled with a key. */
export function fontRecord() {
    const key = [0x5a, 0xa5, 0x3c];
    return Buffer.concat([
        Buffer.from("FONT"),
        be32(font.length, 3, 24 + 3, 3, 24),
        Buffer.from(key),
        Buffer.from(deflateSync(font).map((byte, index) => byte ^ key[index % 3])),
    ]);
}

/** Fills in `{{name}}` with where `places[name]` starts in the finished text. */
function withOffsets(template, places) {
    // Ten digits each, as the marks are, so filling them in moves nothing.
    const text = template.replace(/\{\{(\w+)\}\}/g, (_, name) => name.padEnd(10, "?"));
    const offsets = Object.fromEntries(Object.entries(places).map(([name, place]) => [name, text.indexOf(place)]));
    return {
        text: Object.entries(offsets).reduce((text, [name, at]) => text.replaceAll(name.padEnd(10, "?"), String(at).padStart(10, "0")), text),
        offsets,
    };
}

const chapterLinks = '<a filepos={{one}}>Chapter One</a><br/><a filepos="{{two}}">Chapter &amp; Two</a>';

/** A MOBI 6 book with a contents page, two chapters, links and a picture. */
export function mobi6(links = chapterLinks) {
    const { text, offsets } = withOffsets(
        '<html><head><guide><reference type="toc" title="Contents" filepos={{contents}} /></guide></head><body>'
        + `<p>Contents</p>${links}`
        + '<mbp:pagebreak/><h1>Chapter One</h1><p>Hello <img recindex="00001" /> world.</p>'
        + "<mbp:pagebreak/><h1>Chapter Two</h1><p>Bye.</p><mbp:nu>x</mbp:nu></body></html>",
        { contents: "<p>Contents", one: "<h1>Chapter One", two: "<h1>Chapter Two" },
    );
    return { text, offsets, images: [jpeg], exth: [[201, 0]] };
}

/** A KF8 book of two files, a style sheet, a picture and a font. */
export function kf8() {
    const skeletons = [
        '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title>'
        + '<link href="kindle:flow:0001?mime=text/css" rel="stylesheet" type="text/css"/></head><body aid="0"></body></html>',
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body></body></html>',
    ];
    const fragments = [
        '<h1>One</h1><p>See <a href="kindle:pos:fid:0001:off:0000000000">two</a>.</p><img src="kindle:embed:0001?mime=image/jpeg" alt=""/>',
        '<h1>Two</h1><p id="p2">Second</p>',
    ];
    const css = "@font-face { font-family: F; src: url(kindle:embed:0002?mime=application/x-font-ttf); }\nh1 { color: red; }";
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="kindle:embed:0001?mime=image/jpeg"/></svg>';
    const main = skeletons[0] + fragments[0] + skeletons[1] + fragments[1];
    const start = skeletons[0].length + fragments[0].length;
    const inserts = skeletons.map((skeleton) => skeleton.indexOf("</body>"));
    return {
        text: main + css + svg,
        inserts,
        version: 8,
        fdst: Buffer.concat([Buffer.from("FDST"), be32(12, 3, ...[0, main.length, main.length + css.length, main.length + css.length + svg.length].flatMap((at, flow) => [at, at].slice(flow === 0 || flow === 3 ? 1 : 0)))]),
        skeletons: index([[1, 1], [6, 2]], [
            ["SKEL0000000", { 1: [1], 6: [0, skeletons[0].length] }],
            ["SKEL0000001", { 1: [1], 6: [start, skeletons[1].length] }],
        ]),
        fragments: index([[2, 1], [3, 1], [4, 1], [6, 2]], [
            [String(inserts[0]), { 2: [0], 3: [0], 4: [0], 6: [skeletons[0].length, fragments[0].length] }],
            [String(start + inserts[1]), { 2: [0], 3: [1], 4: [1], 6: [start + skeletons[1].length, fragments[1].length] }],
        ]),
        ncx: index([[3, 1], [4, 1], [6, 2]], [
            ["0", { 3: "One", 4: [0], 6: [0, 0] }],
            // Twelve bytes into the second fragment is its <p id="p2">.
            ["1", { 3: "Two", 4: [1], 6: [1, 12] }],
        ], ["One", "Two"]),
        images: [jpeg, fontRecord()],
        exth: [[100, "Ada Writer"]],
    };
}

/** HUFF and CDIC records where byte `b` stands for `phrases[b]`, its bytes and whether they're packed too. */
export function huffCdic(phrases) {
    const huff = Buffer.concat([
        Buffer.from("HUFF"),
        be32(0x18, 24, 24 + 1024, 0, 0),
        ...Array.from({ length: 256 }, () => be32((255 << 8) | 0x80 | 8)),
        Buffer.alloc(256),
    ]);
    const table = [];
    const entries = [];
    let offset = 512;
    for (let code = 255; code >= 0; code -= 1) {
        const [bytes, isPacked] = phrases[code] ?? [[], false];
        table.push(be16(offset));
        entries.push(be16(bytes.length | (isPacked ? 0 : 0x8000)), Buffer.from(bytes));
        offset += bytes.length + 2;
    }
    return [huff, Buffer.concat([Buffer.from("CDIC"), be32(0x10, 256, 8), ...table, ...entries])];
}

/** A HUFF/CDIC book in Windows-1252, with a phrase inside a phrase. */
export function packedBook() {
    return book([0, 2, 1, 2, 3], {
        compression: 17480,
        encoding: 1252,
        textLength: 1000,
        huff: huffCdic({
            0: [Buffer.from("<html><body><p>"), false],
            1: [Buffer.from("</p><mbp:pagebreak/><p>"), false],
            2: [[4, 4], true],
            3: [Buffer.from("</p></body></html>"), false],
            4: [Buffer.from("Hello there. "), false],
        }),
    });
}

/** A PalmDOC book over several records, each with extra data after its text, and contents in an index. */
export function palmDocBook() {
    const { text, offsets, images } = mobi6();
    return book(text, {
        compression: 2,
        recordSize: 100,
        flags: 3,
        trailer: [0x00, 0xaa, 0xbb, 0x83],
        images,
        exth: [[100, "Ada Writer"], [503, "Updated Title"], [524, "pt-BR"], [527, "rtl"]],
        ncx: index([[1, 1], [3, 1], [4, 1]], [
            ["0", { 1: [offsets.one], 3: "One", 4: [0] }],
            ["1", { 1: [offsets.two], 3: "Two", 4: [1] }],
        ], ["One", "Two"]),
    });
}
