// MOBI and AZW3 books, opened as the Swift package opens them: the same
// files, paths and ids, so a place saved in an app is the same place here.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DrmError } from "../dist/epub.js";
import { KindleBook, MobiError } from "../dist/mobi.js";
import { HuffCdic, textLength, unpackPalmDoc } from "../dist/mobi/text.js";
import { be32, book, font, huffCdic, joint, jpeg, kf8, mobi6, packedBook, palmDoc, palmDocBook } from "./mobi-fixture.mjs";

const open = (bytes) => KindleBook.open(new Blob([bytes]));
const read = async (opened, href) => (await opened.resource(href)).text();
const opens = (text, options) => open(book(text, options));

test("a MOBI book is split at its page breaks, with its links and pictures", async () => {
    const { text, offsets: { contents, one, two }, ...options } = mobi6();
    const opened = await opens(text, options);
    assert.equal(opened.metadata.title, "Fixture Title");
    assert.equal(opened.metadata.language, "en");
    assert.deepEqual(
        opened.readingOrder.map(({ href, type }) => [href, type]),
        [1, 2, 3].map((part) => [`text/part000${part}.html`, "text/html"]),
    );
    assert.equal(await read(opened, "text/part0001.html"), `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Fixture Title</title></head>
<body>
<a id="filepos${contents}"></a><p>Contents</p><a href="part0002.html#filepos${one}">Chapter One</a><br/><a href="part0003.html#filepos${two}">Chapter &amp; Two</a>
</body>
</html>
`);
    const second = await read(opened, "text/part0002.html");
    assert.ok(second.includes(`<a id="filepos${one}"></a><h1>Chapter One</h1><p>Hello <img src="../images/0001.jpg"/> world.</p>`), second);
    const third = await read(opened, "text/part0003.html");
    assert.ok(third.includes(`<a id="filepos${two}"></a><h1>Chapter Two</h1><p>Bye.</p>x\n</body>`), third);
    assert.deepEqual(opened.toc, [
        { title: "Chapter One", href: `text/part0002.html#filepos${one}`, children: [] },
        { title: "Chapter & Two", href: `text/part0003.html#filepos${two}`, children: [] },
    ]);
    const picture = await opened.resource("images/0001.jpg");
    assert.equal(picture.type, "image/jpeg");
    assert.deepEqual(Buffer.from(await picture.arrayBuffer()), jpeg);
});

test("contents titles run to the end of their link", async () => {
    const cases = [
        ['<a filepos={{one}}>Chapter <b>One</b></a><br/><a filepos={{two}}><i>Chapter</i> Two</a>', ["Chapter One", "Chapter Two"]],
        ['<a filepos={{one}}>Chapter <a id="p1"/>One</a><br/><a filepos={{two}}>Chapter<a name="x"/> Two</a>', ["Chapter One", "Chapter Two"]],
        ['<a filepos={{one}}>Chapter <a name="p1"></a>One</a><br/><a filepos={{two}}>Chapter Two</a>', ["Chapter", "Chapter Two"]],
        ["<A filepos={{one}}>Chapter One</A><br/><A filepos={{two}}>Chapter Two</A>", ["Chapter One", "Chapter Two"]],
        ["<a filepos={{one}}>Chapter One<br/><a filepos={{two}}>Chapter Two", []],
    ];
    for (const [links, titles] of cases) {
        const { text, ...options } = mobi6(links);
        assert.deepEqual((await opens(text, options)).toc.map(({ title }) => title), titles, links);
    }
});

test("compressed text, its index and its metadata are read", async () => {
    const opened = await open(palmDocBook());
    assert.deepEqual(
        Object.values(opened.metadata),
        ["Updated Title", ["Ada Writer"], "pt-BR", "rtl"],
    );
    assert.deepEqual(opened.toc.map(({ title, children }) => [title, children.map(({ title }) => title)]), [["One", ["Two"]]]);
    assert.ok((await read(opened, "text/part0003.html")).includes("<p>Bye.</p>x"));

    const packed = await open(packedBook());
    assert.equal(packed.readingOrder.length, 2);
    assert.ok((await read(packed, "text/part0001.html")).includes("<p>Hello there. Hello there. </p>"));
});

test("Windows-1252 text and a fixed layout are read", async () => {
    const text = Buffer.from([...Buffer.from("<p>"), 0x93, 0x48, 0x69, 0x94, 0x20, 0x80, 0xe9, 0x81, ...Buffer.from("</p>")]);
    const opened = await opens(text, { encoding: 1252, locale: 0x0c, exth: [[122, "true"]] });
    assert.equal(opened.metadata.language, "fr");
    assert.deepEqual([opened.readingOrder[0].fixed, opened.readingOrder[0].positions], [true, 1]);
    assert.ok((await read(opened, "text/part0001.html")).includes("<p>“Hi” €é\uFFFD</p>"));
});

/** The KF8 half's files, wherever they're opened from. */
async function checkKf8(opened, [insert0, insert1]) {
    assert.deepEqual(opened.readingOrder.map(({ href }) => href), ["text/part0000.xhtml", "text/part0001.xhtml"]);
    const first = await read(opened, "text/part0000.xhtml");
    assert.ok(first.startsWith('<?xml version="1.0" encoding="utf-8"?><html'));
    assert.ok(first.includes('<link href="../styles/flow0001.css" rel="stylesheet" type="text/css"/>'));
    assert.ok(first.includes(`<body aid="0"><h1 id="kf8pos-${insert0}">One</h1><p>See <a href="part0001.xhtml#kf8pos-${insert1}">two</a>.</p>`), first);
    assert.ok(first.includes('<img src="../images/0001.jpg" alt=""/></body></html>'));
    assert.equal(
        await read(opened, "text/part0001.xhtml"),
        `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1 id="kf8pos-${insert1}">Two</h1><p id="p2">Second</p></body></html>`,
    );
    assert.deepEqual(opened.toc, [{
        title: "One",
        href: `text/part0000.xhtml#kf8pos-${insert0}`,
        children: [{ title: "Two", href: "text/part0001.xhtml#p2", children: [] }],
    }]);
}

test("an AZW3 book is put back together, with its styles and fonts", async () => {
    const { text, inserts, ...options } = kf8();
    const opened = await opens(text, options);
    assert.deepEqual(opened.metadata.authors, ["Ada Writer"]);
    await checkKf8(opened, inserts);
    const styles = await opened.resource("styles/flow0001.css");
    assert.equal(styles.type, "text/css");
    assert.ok((await styles.text()).includes("src: url(../fonts/0002.ttf); }\nh1 { color: red; }"));
    assert.deepEqual(Buffer.from(await (await opened.resource("fonts/0002.ttf")).arrayBuffer()), font);

    // A picture can't load others when a page shows it, so it holds them.
    assert.equal(
        await read(opened, "images/flow0002.svg"),
        `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/jpeg;base64,${jpeg.toString("base64")}"/></svg>`,
    );

    // A link to something the book doesn't have stays as it was.
    const bare = await opens(text, { ...options, images: [] });
    assert.ok((await read(bare, "text/part0000.xhtml")).includes("kindle:embed:0001"));
    await assert.rejects(opens(text, { ...options, skeletons: [] }), MobiError);
});

test("a joint file opens its newer half, or the older when that's damaged", async () => {
    const newer = kf8();
    await checkKf8(await open(joint(mobi6(), newer)), newer.inserts);
    const opened = await open(joint(mobi6(), { ...newer, skeletons: [] }));
    assert.equal(opened.readingOrder[0].href, "text/part0001.html");
    assert.equal(opened.readingOrder.length, 3);
});

test("books the reader can't open say why", async () => {
    await assert.rejects(opens("<p>Secret</p>", { encryption: 2 }), DrmError);
    const { text, ...options } = mobi6();
    const whole = book(text, options);
    for (const length of [0, 10, 80, 120, whole.length - 20]) {
        await assert.rejects(open(whole.subarray(0, length)), MobiError, `${length} bytes`);
    }
    for (const offset of [0xfffffff0, 10, 0]) {
        const bytes = Buffer.from(whole);
        bytes.writeUInt32BE(offset, 78 + 8);
        await assert.rejects(open(bytes), MobiError, `record 1 at ${offset}`);
    }
});

test("text records unpack", () => {
    const unpack = (bytes, limit = 100) => Buffer.from(unpackPalmDoc(Uint8Array.from(bytes), limit));
    assert.deepEqual(
        unpack([0x41, 0x42, 0x43, 0x80, 0x1b, 0xc1, 0x02, 0xe9, 0xff, 0x00]),
        Buffer.concat([Buffer.from("ABCABCABC A"), Buffer.from([0xe9, 0xff, 0x00])]),
    );
    const text = Buffer.from("The quick brown fox — jumps over the lazy dog. ".repeat(30));
    assert.deepEqual(unpack(palmDoc(text), text.length), text);
    for (const damaged of [[0x80, 0x09], [0x05, 0x41], [0x41, 0x80]]) {
        assert.throws(() => unpack(damaged), MobiError);
    }
    assert.throws(() => unpack([0x41, 0x42, 0x43, 0x80, 0x1b], 5), MobiError);

    // A few bytes counted in the last of them, then an entry with its size.
    const record = Uint8Array.from([...Buffer.from("Hello"), 0xc3, 0x01, 0xaa, 0xbb, 0x83]);
    assert.deepEqual([3, 2, 0].map((flags) => textLength(record, flags)), [5, 7, 10]);
    assert.equal(textLength(Uint8Array.from([0x41, 0xff]), 2), 0);
});

test("phrases inside phrases unpack, and can't run away", async () => {
    const decoder = (phrases) => {
        const [huff, cdic] = huffCdic(phrases);
        return new HuffCdic(huff, [cdic]);
    };
    const unpack = (phrases, bytes, limit = 100) => Buffer.from(decoder(phrases).unpack(Uint8Array.from(bytes), limit)).toString();
    const hello = { 0: [Buffer.from("Hello"), false], 1: [Buffer.from(", "), false], 2: [[0, 1], true] };
    assert.equal(unpack(hello, [2, 2, 0]), "Hello, Hello, Hello");
    assert.throws(() => unpack(hello, [2, 2, 0], 10), MobiError);
    assert.throws(() => unpack({ 2: [[0, 2], true] }, [2]), MobiError);

    // A gigabyte from one byte of text is refused before it's unpacked.
    const thousand = (byte) => Buffer.alloc(1000, byte);
    const huge = huffCdic({ 0: [thousand(0x41), false], 1: [thousand(0), true], 2: [thousand(1), true] });
    await assert.rejects(opens([2], { compression: 17480, huff: huge, textLength: 1e9 }), MobiError);
});

test("markup that never ends is read once", async () => {
    const time = async (text) => {
        const bytes = book(text, { recordSize: 65000 });
        let best = Infinity;
        for (let round = 0; round < 3; round += 1) {
            const start = performance.now();
            await open(bytes);
            best = Math.min(best, performance.now() - start);
        }
        return best;
    };
    const contents = `<guide><reference type="toc" filepos=0000000060></guide>${" ".repeat(10)}`;
    const cases = ["<!--", "<?", "<![CDATA[", "<!x", "<head>", "<guide>", '<a "', "<a filepos=0000000060>t"];
    for (const pattern of cases) {
        // Eight times the markup takes sixty-four times as long when it's read again for every tag.
        const [short, long] = [4_000, 32_000].map((count) => contents + pattern.repeat(count));
        const [before, after] = [await time(short), await time(long)];
        assert.ok(after < Math.max(before, 2) * 32, `${pattern}: ${before} ms, then ${after} ms`);
    }
});
