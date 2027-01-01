import assert from "node:assert/strict";
import { test } from "node:test";
import { pictureType, typedPicture } from "../dist/image.js";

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
