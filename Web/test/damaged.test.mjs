// Damaged-input tests: small valid files built here, damaged by seeded
// mutations, then read. Reading one either works or fails with the
// package's own error. It never throws anything else and never runs on.
//
// They follow the Swift package's DamagedInput tests and read the same
// environment:
//
//   CHEK_READER_FUZZ_ITERATIONS  mutations for each seed file (default 150)
//   CHEK_READER_FUZZ_SEED        the number the mutations are drawn from
//   CHEK_READER_FUZZ_DIR         where the case being read is kept
//   CHEK_READER_FUZZ_REPLAY      the path of one kept case, to read only it
//
// Each case is written to a file before it's read and removed after, so a
// case that fails, or hangs the process, is still there to look at. Its
// name is `<suite>.<seed file>-<iteration>.bin`, and the failure names it.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { resolveHref } from "../dist/href.js";
import { comicPageIndex, pdfPageIndex } from "../dist/locator.js";
import { markdownHtml } from "../dist/markdown.js";
import { DrmError } from "../dist/epub.js";
import { KindleBook, MobiError } from "../dist/mobi.js";
import { TextBook, decodeText } from "../dist/text.js";
import { ZipArchive, ZipError } from "../dist/zip.js";
import { book as mobiBook, joint, kf8, mobi6, packedBook, palmDocBook } from "./mobi-fixture.mjs";

const iterations = Number(process.env.CHEK_READER_FUZZ_ITERATIONS) || 150;
const defaultSeed = 0x00c4e6b00c5eed01n;
// A seed that isn't a number falls back to the default, as it does in Swift.
const baseSeed = (() => {
    try {
        return BigInt(process.env.CHEK_READER_FUZZ_SEED || defaultSeed);
    } catch {
        return defaultSeed;
    }
})();
const replay = process.env.CHEK_READER_FUZZ_REPLAY;
const directory = process.env.CHEK_READER_FUZZ_DIR || join(tmpdir(), "chek-reader-damaged-input-web");
mkdirSync(directory, { recursive: true });

const mask = (1n << 64n) - 1n;

/** xorshift64*, as the Swift tests use, so a seed means the same sequence each run. */
class Random {
    constructor(seed) {
        this.state = (seed & mask) || 0x9e3779b97f4a7c15n;
    }

    next() {
        let x = this.state;
        x ^= x >> 12n;
        x ^= (x << 25n) & mask;
        x ^= x >> 27n;
        this.state = x;
        return Number(((x * 0x2545f4914f6cdd1dn) & mask) >> 11n);
    }

    /** A whole number from 0 up to, not including, `bound`. */
    below(bound) {
        return bound <= 0 ? 0 : this.next() % bound;
    }

    pick(values) {
        return values[this.below(values.length)];
    }
}

/** A sequence of its own for each suite, seed file and iteration. */
function randomFor(suite, name, iteration) {
    let hash = 0xcbf29ce484222325n;
    for (const byte of Buffer.from(`${suite}.${name}`)) {
        hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & mask;
    }
    return new Random(baseSeed ^ hash ^ (BigInt(iteration) * 0x9e3779b97f4a7c15n));
}

const interesting = [0, 1, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff];

/** One to four changes to `bytes`: flipped bits, overwritten numbers, cuts, repeats and splices. */
function mutate(bytes, random) {
    let data = Buffer.from(bytes);
    for (let round = random.below(4); round >= 0; round -= 1) {
        const at = random.below(data.length);
        switch (random.below(11)) {
            case 0:
                if (data.length > 0) data[at] ^= 1 << random.below(8);
                break;
            case 1:
                if (data.length > 0) data[at] = random.below(256);
                break;
            case 2:
                data = data.subarray(0, at);
                break;
            case 3:
                data = data.subarray(at);
                break;
            case 4: {
                const length = random.below(Math.min(64, data.length - at) + 1);
                data = Buffer.concat([data.subarray(0, at), data.subarray(at + length)]);
                break;
            }
            case 5: {
                const junk = Buffer.from(Array.from({ length: random.below(32) + 1 }, () => random.below(256)));
                data = Buffer.concat([data.subarray(0, at), junk, data.subarray(at)]);
                break;
            }
            case 6:
                if (at + 2 <= data.length) data.writeUInt16LE(random.pick(interesting) & 0xffff, at);
                break;
            case 7:
                if (at + 4 <= data.length) data.writeUInt32LE(random.pick(interesting), at);
                break;
            case 8: {
                const length = random.below(Math.min(256, data.length - at) + 1);
                const chunk = data.subarray(at, at + length);
                const copies = Array.from({ length: random.below(8) + 1 }, () => chunk);
                data = Buffer.concat([data.subarray(0, at), ...copies, data.subarray(at)]);
                break;
            }
            case 9: {
                const from = random.below(data.length);
                const length = random.below(Math.min(128, data.length - from) + 1);
                data = Buffer.concat([data.subarray(0, at), data.subarray(from, from + length), data.subarray(at)]);
                break;
            }
            default:
                if (data.length > 0) data.fill(random.pick([0, 0xff, 0x20, 0x3c]), at, Math.min(data.length, at + random.below(16) + 1));
        }
    }
    return data;
}

/**
 * Reads `iterations` damaged copies of each seed file with `body`, which
 * returns nothing or throws. Returns how many it read.
 */
async function run(suite, seeds, body) {
    if (replay) {
        // Only the kept case, when it's one of this suite's. The count the
        // tests check is the whole run's, so it's reported as that.
        const match = /^([^.]+)\.(.+)-(\d+)\.bin$/.exec(basename(replay));
        if (match && match[1] === suite) {
            await body(readFileSync(replay), Number(match[3]), match[2]);
        }
        return iterations * Object.keys(seeds).length;
    }
    let count = 0;
    for (const [name, bytes] of Object.entries(seeds)) {
        for (let iteration = 0; iteration < iterations; iteration += 1) {
            const data = mutate(bytes, randomFor(suite, name, iteration));
            const path = join(directory, `${suite}.${name}-${iteration}.bin`);
            writeFileSync(path, data);
            try {
                await body(data, iteration, name);
            } catch (error) {
                error.message = `${suite} ${name} iteration ${iteration}, kept at ${path}: ${error.message}`;
                throw error;
            }
            rmSync(path);
            count += 1;
        }
    }
    return count;
}

// A ZIP of stored and deflated entries, as EPUBs are.
function zip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text, deflate] of files) {
        const nameBytes = Buffer.from(name);
        const data = Buffer.from(text);
        const stored = deflate ? deflateRawSync(data) : data;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(deflate ? 8 : 0, 8);
        local.writeUInt32LE(crc32(data), 14);
        local.writeUInt32LE(stored.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(deflate ? 8 : 0, 10);
        central.writeUInt32LE(crc32(data), 16);
        central.writeUInt32LE(stored.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes, stored);
        centrals.push(central, nameBytes);
        offset += local.length + nameBytes.length + stored.length;
    }
    const directoryBytes = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directoryBytes.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directoryBytes, end]);
}

const book = [
    ["mimetype", "application/epub+zip", false],
    ["META-INF/container.xml", '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>', true],
    ["OEBPS/content.opf", "<package><manifest>" + '<item id="c" href="c.xhtml"/>'.repeat(20) + "</manifest></package>", true],
    ["OEBPS/c.xhtml", "<html><body>" + "<p>Some text.</p>".repeat(200) + "</body></html>", true],
    ["OEBPS/cover.png", Buffer.from(Array.from({ length: 600 }, (_, index) => (index * 7) % 256)), false],
];

const tight = { entries: 8, entrySize: 4096 };

test("damaged ZIP archives fail with ZipError", { timeout: 300_000 }, async () => {
    const seeds = { stored: zip(book.map(([name, data]) => [name, data, false])), deflated: zip(book) };
    const count = await run("zip", seeds, async (data, iteration) => {
        // Odd iterations read under small limits, so those are met too.
        const limits = iteration % 2 === 1 ? tight : undefined;
        try {
            const archive = await ZipArchive.open(new Blob([data]), limits);
            for (const path of archive.paths) {
                assert.equal(archive.has(path), true);
                try {
                    const blob = await archive.read(path);
                    assert.ok(blob.size <= (limits?.entrySize ?? 256 * 1024 * 1024), `${path} is ${blob.size} bytes, past the limit`);
                } catch (error) {
                    assert.ok(error instanceof ZipError, `reading ${JSON.stringify(path)} threw ${error?.constructor?.name}: ${error?.message}`);
                }
            }
        } catch (error) {
            if (error instanceof assert.AssertionError) throw error;
            assert.ok(error instanceof ZipError, `opening threw ${error?.constructor?.name}: ${error?.message}`);
        }
    });
    assert.equal(count, iterations * 2);
});

const plain = [
    "Title: The Lighthouse", "Author: Ada Writer", "", "CHAPTER I", "", "The keeper climbed", "the stairs.", "",
    "It was late & dark.", "", "CHAPTER II", "", "Morning <came>.", "", "Café déjà vu — “quoted”.",
].join("\n");

const markdown = [
    "---", 'title: "Field Notes"', "author: Ada Writer", "lang: en", "---", "Intro *text* with `code` and a [link](#second-part \"t\").",
    "", "# First", "", "> quoted", "> > deeper", "", "- one", "- two", "  1. nested", "", "| a | b |", "|:--|--:|", "| 1 | 2 |",
    "", "```js", "let a = 1 < 2;", "```", "", "Sub", "---", "", "<div>raw <b>html</b></div>", "", "![image](a.png) <https://example.com> &amp; &#x41;",
    "", "# Second Part", "", "Back to [first](#first). **Strong _nested_ ~~gone~~**  ", "break\\", "[^1]: note",
].join("\n");

/** Every contents entry names something the book holds. */
function checkContents(opened) {
    const walk = (items, depth) => {
        assert.ok(depth < 64, "the contents nest without end");
        for (const item of items) {
            assert.equal(typeof item.title, "string");
            assert.ok(opened.has(item.href.split("#")[0]), `the contents name ${item.href}, which the book doesn't hold`);
            walk(item.children, depth + 1);
        }
    };
    walk(opened.toc, 0);
}

/** What every converted book must hold, whatever it was made from. */
async function checkBook(opened) {
    assert.ok(opened.readingOrder.length >= 1);
    assert.ok(Number.isInteger(opened.positionCount) && opened.positionCount >= opened.readingOrder.length);
    for (const [index, item] of opened.readingOrder.entries()) {
        assert.equal(opened.indexOf(item.href), index);
        const xhtml = await (await opened.resource(item.href)).text();
        assert.ok(xhtml.startsWith("<?xml") && xhtml.trimEnd().endsWith("</html>"), `${item.href} isn't a whole document`);
        // XML can't hold these, so one that got through would leave the chapter unreadable.
        assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(xhtml), `${item.href} has a control character`);
    }
    checkContents(opened);
}

test("damaged plain text always opens", { timeout: 300_000 }, async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(plain, "utf16le")]);
    const count = await run("text", { utf8: Buffer.from(plain), utf16 }, async (data) => {
        assert.equal(typeof decodeText(data.buffer.slice(data.byteOffset, data.byteOffset + data.length)), "string");
        await checkBook(await TextBook.plainText(new Blob([data]), "book.txt"));
    });
    assert.equal(count, iterations * 2);
});

test("damaged MOBI and AZW3 books open or fail with MobiError", { timeout: 300_000 }, async () => {
    const [older, newer] = [mobi6(), kf8()];
    const seeds = {
        mobi6: mobiBook(older.text, older),
        palmdoc: palmDocBook(),
        huffcdic: packedBook(),
        kf8: mobiBook(newer.text, newer),
        joint: joint(older, newer),
    };
    let opens = 0;
    const count = await run("mobi", seeds, async (data) => {
        let opened;
        try {
            opened = await KindleBook.open(new Blob([data]));
        } catch (error) {
            assert.ok(error instanceof MobiError || error instanceof DrmError, `opening threw ${error?.stack}`);
            return;
        }
        opens += 1;
        checkContents(opened);
        for (const item of opened.readingOrder) {
            assert.ok(item.positions >= 1);
            await opened.resource(item.href);
        }
    });
    assert.equal(count, iterations * 5);
    assert.ok(replay || opens > 0);
});

test("damaged Markdown always opens", { timeout: 300_000 }, async () => {
    const count = await run("markdown", { notes: Buffer.from(markdown) }, async (data) => {
        await checkBook(await TextBook.markdown(new Blob([data]), "notes.md"));
    });
    assert.equal(count, iterations);
});

// Markdown put together from its own syntax, which random bytes rarely spell.
const pieces = [
    "[", "]", "(", ")", "![", "](", "<", ">", "*", "**", "***", "_", "__", "~~", "`", "``", "```", "\\", "&", "&#", "&#x", ";",
    "#", "# ", "## ", "> ", "- ", "1. ", "    ", "\t", "|", "|-|", "---", "===", "\n", "\n\n", " ", "  \n", "a", "b c", "é", "👩‍👩‍👧", "\u0301",
    "<!--", "-->", "<?", "?>", "<div>", "</div>", "<![CDATA[", "]]>", "[^1]", "[^1]: ", "http://a.b", ":", "@", "\u0000", "\ufeff", "\r",
];

test("Markdown made of its own syntax always renders", { timeout: 300_000 }, async () => {
    const count = await run("syntax", { pieces: Buffer.alloc(0) }, async (_, iteration) => {
        const random = randomFor("syntax", "text", iteration);
        let text = "";
        for (let length = random.below(400) + 1; length > 0; length -= 1) {
            const piece = random.pick(pieces);
            text += random.below(8) === 0 ? piece.repeat(random.below(200) + 1) : piece;
        }
        assert.equal(typeof markdownHtml(text), "string");
        await checkBook(await TextBook.markdown(new Blob([text]), undefined));
    });
    assert.equal(count, iterations);
});

test("hrefs made of anything resolve inside the publication or not at all", { timeout: 300_000 }, async () => {
    const parts = ["..", ".", "/", "//", "#", "?", "%2e", "%2E%2e", "%2f", "%", "%zz", "%00", "a", "b.xhtml", " ", "\\", ":", "https:", "é", "%C3", "\u0000"];
    const count = await run("href", { parts: Buffer.alloc(0) }, async (_, iteration) => {
        const random = randomFor("href", "text", iteration);
        const make = () => Array.from({ length: random.below(12) }, () => random.pick(parts)).join("");
        const href = make();
        const resolved = resolveHref(href, random.pick(["epub/text/chapter.xhtml", "a.xhtml", "a/b/c/d.xhtml", ""]));
        if (resolved !== null) {
            const path = resolved.split("#")[0];
            assert.ok(path.length > 0 && !path.startsWith("/"), `${JSON.stringify(href)} gave ${JSON.stringify(resolved)}`);
            assert.ok(!path.split("/").some((part) => part === ".." || part === "." || part === ""),
                `${JSON.stringify(href)} gave ${JSON.stringify(resolved)}`);
        }
    });
    assert.equal(count, iterations);
});

test("locators of any shape name a page that exists or none", { timeout: 300_000 }, async () => {
    const values = [
        undefined, null, 0, 1, -1, 3, 0.5, 1.5, NaN, Infinity, -Infinity, 1e308, "", "3", "pages/3", "pages/0", "pages/99999999999999999999",
        "publication.pdf#page=2", "x#page=0&page=7", "#", [], ["page=4"], ["page=99999999999999999999"], [3], [null], {}, { position: 2 }, true,
    ];
    const count = await run("locator", { values: Buffer.alloc(0) }, async (_, iteration) => {
        const random = randomFor("locator", "value", iteration);
        const value = () => random.pick(values);
        const locations = random.below(4) === 0
            ? value()
            : { fragments: value(), progression: value(), totalProgression: value(), position: value() };
        const candidates = [value(), { href: value(), type: value(), locations }];
        // What an app stores comes back through JSON, which is how a locator of the wrong shape gets here.
        const locator = JSON.parse(JSON.stringify(random.pick(candidates)) ?? "null");
        const pages = random.pick([0, 1, 2, 10, 4096]);
        for (const index of [comicPageIndex(locator, pages), pdfPageIndex(locator, pages)]) {
            assert.ok(index === undefined || (Number.isInteger(index) && index >= 0 && index < pages),
                `${JSON.stringify(locator)} of ${pages} pages gave ${index}`);
        }
    });
    assert.equal(count, iterations);
});
