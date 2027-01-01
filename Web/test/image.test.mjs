import assert from "node:assert/strict";
import { test } from "node:test";
import { pictureSize, pictureType, typedPicture } from "../dist/image.js";

test("a picture's type is read from its bytes", async () => {
    const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === "string" ? Array.from(part, (c) => c.charCodeAt(0)) : part)));
    assert.equal(pictureType(bytes([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
    assert.equal(pictureType(bytes([0x89], "PNG\r\n", [0x1a], "\n")), "image/png");
    assert.equal(pictureType(bytes("GIF89a")), "image/gif");
    assert.equal(pictureType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ")), "image/webp");
    assert.equal(pictureType(bytes([0, 0, 0, 28], "ftypavif", [0, 0, 0, 0], "mif1miaf")), "image/avif");
    assert.equal(pictureType(bytes([0, 0, 0, 28], "ftypmif1", [0, 0, 0, 0], "mif1avif")), "image/avif");
    assert.equal(pictureType(bytes([0, 0, 0, 24], "ftypisom", [0, 0, 0, 0], "isommp41")), "application/octet-stream");
    assert.equal(pictureType(bytes(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)), "application/octet-stream");
    assert.equal(pictureType(bytes()), "application/octet-stream");

    // Whatever a server calls it, a document never keeps a type a browser would open as one.
    const svg = await typedPicture(new Blob([`<svg xmlns="http://www.w3.org/2000/svg"/>`], { type: "image/svg+xml" }));
    assert.equal(svg.type, "application/octet-stream");
    const html = await typedPicture(new Blob(["GIF89a<script>alert(1)</script>"], { type: "text/html" }));
    assert.equal(html.type, "image/gif");
    assert.equal(await html.text(), "GIF89a<script>alert(1)</script>");
});

test("a picture's size is read from the start of its file", () => {
    const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === "string" ? Array.from(part, (c) => c.charCodeAt(0)) : part)));
    const size = { width: 800, height: 3000 };
    const png = bytes([0x89], "PNG\r\n", [0x1a], "\n", [0, 0, 0, 13], "IHDR", [0, 0, 3, 0x20, 0, 0, 0x0b, 0xb8]);
    assert.deepEqual(pictureSize(png), size);
    assert.equal(pictureSize(png.slice(0, 20)), undefined);
    assert.deepEqual(pictureSize(bytes("GIF89a", [0x20, 3, 0xb8, 0x0b])), size);
    assert.deepEqual(pictureSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0, 0x1f, 3, 0, 0xb7, 0x0b, 0])), size);
    // Turned by its Exif data, so a browser shows it another way round.
    assert.equal(pictureSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 8, 0, 0, 0, 0x1f, 3, 0, 0xb7, 0x0b, 0])), undefined);
    const lossless = 799 | (2999 << 14);
    assert.deepEqual(pictureSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8L", [0, 0, 0, 0, 0x2f], [0, 8, 16, 24].map((by) => (lossless >>> by) & 255), [0, 0, 0, 0, 0])), size);
    assert.deepEqual(pictureSize(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ", [0, 0, 0, 0, 0, 0, 0, 0x9d, 1, 0x2a, 0x20, 3, 0xb8, 0x0b])), size);

    const start = [0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1];
    const tables = [0xff, 0xc4, 0, 3, 0];
    const frame = [0xff, 0xc2, 0, 11, 8, 0x0b, 0xb8, 3, 0x20, 3, 1];
    assert.deepEqual(pictureSize(bytes(start, tables, [0xff], frame)), size);
    assert.equal(pictureSize(bytes(start, tables)), undefined);
    assert.equal(pictureSize(bytes(start, [0xff, 0xe1, 0, 8], "Exif", [0, 0], frame)), undefined);
    // Lengths that lie end the search rather than hold it up.
    assert.equal(pictureSize(bytes(start, [0xff, 0xdb, 0, 0], frame)), undefined);
    assert.equal(pictureSize(bytes(start, [0, 0, 0, 0], frame)), undefined);
    assert.equal(pictureSize(bytes("<svg width='800' height='3000'/>")), undefined);
    assert.equal(pictureSize(bytes()), undefined);
});
