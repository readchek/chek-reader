// Opens FictionBooks with the web reader in a real browser engine, since
// they're read with the browser's own XML parser. The expectations are
// the Swift package's FB2ModuleTests: the two make the same documents. It
// reads the committed Web/dist, so build that first.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { crc32, deflateRawSync } from "node:zlib";
import playwright from "playwright";

const dist = new URL("../../../Web/dist/", import.meta.url);
const engine = playwright[process.env.READER_BROWSER ?? "webkit"];
const jpeg = "/9j/4AAQ\n    SkZJRg==";
let browser;
let page;

before(async () => {
    browser = await engine.launch();
    page = await browser.newPage();
    await page.route("**/*", async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === "/") {
            await route.fulfill({ contentType: "text/html", body: "<!doctype html><title>t</title>" });
        } else {
            await route.fulfill({ contentType: "text/javascript", body: await readFile(new URL(pathname.slice(6), dist)) });
        }
    });
    await page.goto("http://reader.test/");
});

after(async () => {
    await browser?.close();
});

/** Opens a book from its bytes and returns all there is to know about it. */
function open(book) {
    return page.evaluate(async (base64) => {
        const { FictionBook } = await import("/dist/index.js");
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        let opened;
        try {
            opened = await FictionBook.open(new Blob([bytes]));
        } catch (error) {
            return { error: error.constructor.name, message: error.message };
        }
        const texts = {};
        for (const { href } of opened.readingOrder) {
            texts[href] = await (await opened.resource(href)).text();
            const parsed = new DOMParser().parseFromString(texts[href], "application/xml");
            if (parsed.getElementsByTagName("parsererror").length > 0) throw new Error(`${href} isn't well-formed`);
        }
        return {
            metadata: opened.metadata,
            order: opened.readingOrder.map(({ href }) => href),
            positions: opened.readingOrder.map(({ positions }) => positions),
            toc: opened.toc,
            texts,
            cover: opened.has("images/cover.jpg") ? (await opened.resource("images/cover.jpg")).size : null,
            coverType: opened.typeOf("images/cover.jpg"),
            styles: await (await opened.resource("styles/fb2.css")).text(),
        };
    }, Buffer.from(book).toString("base64"));
}

const head = `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">`;
const minimal = (body, extra = "") => `${head}
<description><title-info><book-title>Small</book-title></title-info></description>
<body>${body}</body>
${extra}
</FictionBook>`;
const book = `${head}
<description>
  <title-info>
    <author><first-name>Ada</first-name><middle-name>K.</middle-name><last-name>Writer</last-name></author>
    <author><nickname>Ghost</nickname></author>
    <book-title>The Lighthouse</book-title>
    <coverpage><image l:href="#cover.jpg"/></coverpage>
    <lang>en</lang>
  </title-info>
</description>
<body>
  <title><p>The Lighthouse</p></title>
  <epigraph><p>Light.</p><text-author>Someone</text-author></epigraph>
  <section id="ch1">
    <title><p>Chapter One</p><p>The Shore</p></title>
    <p>See <a l:href="#part2">part two</a> and a note<a l:href="#n1" type="note">[1]</a>.</p>
    <section><title><p>Part One</p></title><p>Text &amp; more.</p></section>
    <section id="part2"><title><p>Part Two</p></title><p>On to <a l:href="#ch2">chapter two</a>.</p></section>
  </section>
  <section id="ch2">
    <title><p>Chapter Two</p></title>
    <image l:href="#cover.jpg"/>
    <poem><stanza><v>Line one</v></stanza></poem>
    <p><emphasis>em</emphasis> <strong>strong</strong> <strikethrough>gone</strikethrough> <unknown>kept</unknown></p>
  </section>
</body>
<body name="notes">
  <title><p>Notes</p></title>
  <section id="n1"><title><p>1</p></title><p>A note. <a l:href="#ch1">Back</a></p></section>
</body>
<binary id="cover.jpg" content-type="image/jpeg">${jpeg}</binary>
</FictionBook>`;

test("a book becomes a document for each section, then one for its notes", async () => {
    const opened = await open(book);
    assert.deepEqual(opened.metadata, {
        title: "The Lighthouse",
        authors: ["Ada K. Writer", "Ghost"],
        language: "en",
        readingProgression: "ltr",
    });
    assert.deepEqual(opened.order, ["text/section-0001.xhtml", "text/section-0002.xhtml", "text/notes.xhtml"]);
    assert.deepEqual(opened.toc, [
        {
            title: "Chapter One The Shore",
            href: "text/section-0001.xhtml",
            children: [
                { title: "Part One", href: "text/section-0001.xhtml#fb2-section-1", children: [] },
                { title: "Part Two", href: "text/section-0001.xhtml#part2", children: [] },
            ],
        },
        { title: "Chapter Two", href: "text/section-0002.xhtml", children: [] },
        { title: "Notes", href: "text/notes.xhtml", children: [] },
    ]);
    assert.equal(opened.cover, 10);
    assert.equal(opened.coverType, "image/jpeg");
    assert.match(opened.styles, /\.epigraph/);
});

test("the documents are the Swift package's, byte for byte", async () => {
    const { texts } = await open(book);
    assert.equal(
        texts["text/section-0002.xhtml"],
        `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head><meta charset="utf-8"/><title>Chapter Two</title><link rel="stylesheet" type="text/css" href="../styles/fb2.css"/></head>
<body>
<section id="ch2"><h1 class="title">Chapter Two</h1><img src="../images/cover.jpg" alt=""/><div class="poem"><div class="stanza"><div class="v">Line one</div></div></div><p><em>em</em> <strong>strong</strong> <del>gone</del> kept</p></section>
</body>
</html>
`,
    );
    const first = texts["text/section-0001.xhtml"];
    assert.ok(first.includes(`<h1 class="title">The Lighthouse</h1><blockquote class="epigraph"><p>Light.</p><p class="text-author">Someone</p></blockquote>`));
    assert.ok(first.includes(`<h1 class="title">Chapter One<br/>The Shore</h1>`));
    assert.ok(first.includes(`<a href="#part2">part two</a>`));
    assert.ok(first.includes(`<a href="notes.xhtml#n1" class="note" epub:type="noteref">[1]</a>`));
    assert.ok(first.includes(`<a href="section-0002.xhtml#ch2">chapter two</a>`));
    assert.ok(first.includes("Text &amp; more."));
    assert.ok(texts["text/notes.xhtml"].includes(`<h2 class="title">1</h2><p>A note. <a href="section-0001.xhtml#ch1">Back</a></p>`));
});

test("links that run scripts lose their target", async () => {
    for (const href of ["javascript:alert(1)", " JavaScript:alert(1)", "java&#9;script:alert(1)", "&#13;javascript&#13;:alert(1)"]) {
        const { texts } = await open(minimal(`<section><p><a l:href="${href}">run</a></p></section>`));
        assert.ok(texts["text/section-0001.xhtml"].includes("<a>run</a>"), href);
    }
});

test("a picture's id can't leave the images folder, and one that's missing is left out", async () => {
    const { texts } = await open(minimal(
        `<section><image l:href="#../evil"/><image l:href="#missing"/><image l:href="#broken"/></section>`,
        `<binary id="../evil" content-type="image/png">${jpeg}</binary><binary id="broken" content-type="image/png">!!!</binary>`,
    ));
    assert.deepEqual(texts["text/section-0001.xhtml"].match(/<img[^>]*>/g), [`<img src="../images/_evil.png" alt=""/>`]);
});

test("books in the encodings they declare are read", async () => {
    const xml = (encoding) => minimal("<section><p>~</p></section>").replace("utf-8", encoding);
    const around = (encoding, bytes) => {
        const [start, end] = xml(encoding).split("~");
        return Buffer.concat([Buffer.from(start), Buffer.from(bytes), Buffer.from(end)]);
    };
    for (const document of [
        around("windows-1251", [0xcc, 0xe0, 0xff, 0xea]),
        around("KOI8-R", [0xed, 0xc1, 0xd1, 0xcb]),
        Buffer.from(`\uFEFF${xml("utf-16").replace("~", "Маяк")}`, "utf16le"),
        around("utf-8", Buffer.from("Маяк")),
    ]) {
        assert.ok((await open(document)).texts["text/section-0001.xhtml"].includes("<p>Маяк</p>"));
    }
});

test("zipped books open from their .fb2 file", async () => {
    const files = [["readme.txt", "Not the book"], ["__MACOSX/._book.fb2", "resource fork"], ["book.fb2", book]];
    assert.equal((await open(zip(files))).metadata.title, "The Lighthouse");
    assert.equal((await open(zip(files.slice(0, 2)))).error, "FictionBookError");
});

test("files that aren't a FictionBook are refused", async () => {
    assert.equal((await open("<html><body><p>Hi</p></body></html>")).error, "FictionBookError");
    assert.equal((await open(`${head}</FictionBook>`)).error, "FictionBookError");
    assert.equal((await open(book.slice(0, 900))).error, "XmlError");
    assert.equal((await open(`<!DOCTYPE a [<!ENTITY x "y">]>${minimal("<p>&x;</p>").slice(39)}`)).error, "XmlError");
    assert.equal((await open(minimal("<section>".repeat(300) + "</section>".repeat(300)))).error, "XmlError");
});

test("damaged books open or fail with the reader's own errors", async () => {
    let state = 20270101;
    const random = (bound) => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return (state >>> 8) % bound;
    };
    const marks = ["<", ">", "\"", "&", "</p>", "<section>", "</section>", "id=\"ch2\"", "#", "\0", "<title>", "<binary id=\"a\">"];
    for (let round = 0; round < 150; round += 1) {
        let text = book;
        for (let change = random(3); change >= 0; change -= 1) {
            const at = random(text.length);
            text = text.slice(0, at) + (random(2) ? marks[random(marks.length)] : "") + text.slice(at + random(12));
        }
        const { error } = await open(text);
        assert.ok(error === undefined || ["FictionBookError", "XmlError", "ZipError"].includes(error), `${error}: ${text}`);
    }
});

function zip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text] of files) {
        const data = Buffer.from(text);
        const packed = deflateRawSync(data);
        const shared = Buffer.alloc(26);
        shared.writeUInt16LE(20, 0);
        shared.writeUInt16LE(8, 4);
        shared.writeUInt32LE(crc32(data), 10);
        shared.writeUInt32LE(packed.length, 14);
        shared.writeUInt32LE(data.length, 18);
        shared.writeUInt16LE(name.length, 22);
        const local = Buffer.concat([Buffer.from("PK\x03\x04"), shared, Buffer.from(name), packed]);
        const rest = Buffer.alloc(14);
        rest.writeUInt32LE(offset, 10);
        locals.push(local);
        centrals.push(Buffer.from("PK\x01\x02\x14\0"), shared, rest, Buffer.from(name));
        offset += local.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06");
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}
