import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { resolveHref } from "../dist/href.js";
import { rewriteCss } from "../dist/prepare.js";
import { ZipArchive, ZipError } from "../dist/zip.js";

test("hrefs resolve from their document to paths from the root", () => {
    assert.equal(resolveHref("chapter-2.xhtml", "epub/text/chapter-1.xhtml"), "epub/text/chapter-2.xhtml");
    assert.equal(resolveHref("../images/a%20b.png", "epub/text/chapter-1.xhtml"), "epub/images/a b.png");
    assert.equal(resolveHref("#note-3", "epub/text/notes.xhtml"), "epub/text/notes.xhtml#note-3");
    assert.equal(resolveHref("/cover.xhtml?x=1", "epub/text/a.xhtml"), "cover.xhtml");
});

test("hrefs outside the publication resolve to nothing", () => {
    assert.equal(resolveHref("https://example.com/", "a.xhtml"), null);
    assert.equal(resolveHref("../../secret", "epub/a.xhtml"), null);
});

test("CSS references are rewritten, and data URLs are left alone", () => {
    const css = `@import "base.css"; a { background: url( 'img/x.png' ) } b { src: url(data:font/woff2;base64,AA) }`;
    const rewritten = rewriteCss(css, (href) => (href === "base.css" ? "chek:base" : href.startsWith("img/") ? "chek:x" : null));
    assert.equal(rewritten, `@import "chek:base"; a { background: url( "chek:x" ) } b { src: url("data:font/woff2;base64,AA") }`);
    assert.equal(rewriteCss("a { b: url(../../out.png) }", () => null), `a { b: url("about:invalid") }`);
});

// A ZIP built here, one stored entry and one deflated, as EPUBs have.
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
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return new Blob([...locals, directory, end]);
}

test("a ZIP's stored and deflated entries read back", async () => {
    const archive = await ZipArchive.open(zip([
        ["mimetype", "application/epub+zip", false],
        ["OEBPS/content.opf", "<package>".repeat(50), true],
    ]));
    assert.deepEqual(archive.paths.sort(), ["OEBPS/content.opf", "mimetype"]);
    assert.equal(await archive.text("mimetype"), "application/epub+zip");
    assert.equal(await archive.text("OEBPS/content.opf"), "<package>".repeat(50));
});

test("an archive that's still on its way is read a part at a time", async () => {
    const filler = Array.from({ length: 20_000 }, (_, index) => `${index * 7919} `).join("");
    const file = zip([["first", "1", false], ["filler", filler, false], ["chapter.xhtml", "<p>Text</p>".repeat(90), true], ["more", filler, false]]);
    const reads = [];
    const archive = await ZipArchive.open({
        size: file.size,
        read: async (start, end) => {
            reads.push(end - start);
            return file.slice(start, end);
        },
    });
    assert.equal(await archive.text("chapter.xhtml"), "<p>Text</p>".repeat(90));
    assert.equal(await archive.text("first"), "1");
    // The end of the file, then each entry in one read.
    assert.equal(reads.length, 3);
    assert.ok(reads[0] <= 22 + 0xffff && reads[1] < 400 && reads[2] < 400, `${reads}`);
});

test("an entry whose own header is longer than the directory's still reads", async () => {
    const whole = Buffer.from(await zip([["a", "the text", false], ["b", "after", false]]).arrayBuffer());
    // 300 bytes of extra field that only the local header has.
    const grown = Buffer.concat([whole.subarray(0, 31), Buffer.alloc(300), whole.subarray(31)]);
    grown.writeUInt16LE(300, 28);
    grown.writeUInt32LE(whole.readUInt32LE(whole.length - 6) + 300, grown.length - 6);
    const archive = await ZipArchive.open(new Blob([grown]));
    assert.equal(await archive.text("a"), "the text");
});

test("a ZIP over the limits is refused", async () => {
    const files = [["a", "1", false], ["b", "2", false]];
    await assert.rejects(ZipArchive.open(zip(files), { entries: 1, entrySize: 100 }), ZipError);
    const archive = await ZipArchive.open(zip([["big", "x".repeat(200), true]]), { entries: 10, entrySize: 100 });
    await assert.rejects(archive.text("big"), ZipError);
    await assert.rejects(ZipArchive.open(new Blob(["not a zip"])), ZipError);
});

test("a damaged entry fails with ZipError, not the runtime's own error", async () => {
    const whole = Buffer.from(await zip([["a.xhtml", "<p>Some text that deflates.</p>".repeat(40), true]]).arrayBuffer());
    // The deflated data starts after the 30-byte header and the 7-byte name.
    const cut = Buffer.from(whole);
    cut.fill(0xff, 37, 45);
    await assert.rejects((await ZipArchive.open(new Blob([cut]))).text("a.xhtml"), ZipError);
    // Data that ends early: the directory gives it fewer bytes than it has.
    const short = Buffer.from(whole);
    short.writeUInt32LE(10, short.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 20);
    await assert.rejects((await ZipArchive.open(new Blob([short]))).text("a.xhtml"), ZipError);
});

test("a stored entry is held to the limit by its data, not the size its directory gives", async () => {
    const bytes = Buffer.from(await zip([["big", "x".repeat(200), false]]).arrayBuffer());
    bytes.writeUInt32LE(5, bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    const archive = await ZipArchive.open(new Blob([bytes]), { entries: 10, entrySize: 100 });
    assert.equal(archive.size("big"), 5);
    await assert.rejects(archive.read("big"), ZipError);
});
