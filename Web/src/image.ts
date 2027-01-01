// Says what kind of picture a blob holds by reading its first bytes.
//
// A page's blob comes from the app's page source, often a server, with
// whatever type the server gave it. A browser trusts a blob's type: one
// called SVG or HTML, opened by its object URL, is a document that runs
// its scripts in the app's own origin. So the reader never makes an
// object URL from a type it was given, only from one it read here.

const brands = ["avif", "avis"];

function has(bytes: Uint8Array, at: number, text: string): boolean {
    for (let index = 0; index < text.length; index += 1) {
        if (bytes[at + index] !== text.charCodeAt(index)) {
            return false;
        }
    }
    return true;
}

/** The type of the picture that starts with `bytes`, or `application/octet-stream` when it's none the reader names. */
export function pictureType(bytes: Uint8Array): string {
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return "image/jpeg";
    }
    if (has(bytes, 0, "\x89PNG\r\n\x1a\n")) {
        return "image/png";
    }
    if (has(bytes, 0, "GIF87a") || has(bytes, 0, "GIF89a")) {
        return "image/gif";
    }
    if (has(bytes, 0, "RIFF") && has(bytes, 8, "WEBP")) {
        return "image/webp";
    }
    if (has(bytes, 4, "ftyp")) {
        // The box names a main brand, a version, then the brands it's compatible with.
        const end = Math.min(bytes.length, ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0);
        for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) {
            if (brands.some((brand) => has(bytes, at, brand))) {
                return "image/avif";
            }
        }
    }
    return "application/octet-stream";
}

/** `blob` with the type its bytes say it has, whatever type it came with. */
export async function typedPicture(blob: Blob): Promise<Blob> {
    const type = pictureType(new Uint8Array(await blob.slice(0, 64).arrayBuffer()));
    return blob.type === type ? blob : blob.slice(0, blob.size, type);
}

/**
 * The size in pixels of the picture that starts with `bytes`, which can be
 * only the beginning of its file, or undefined when they don't say: more of
 * the file may be needed, or it's a kind this doesn't read. JPEG, PNG, GIF
 * and WebP are read. Sizes are as stored: a photo turned on its side by its
 * metadata gives none, since a browser shows it turned.
 */
export function pictureSize(bytes: Uint8Array): { width: number; height: number } | undefined {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const found = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : undefined);
    const type = pictureType(bytes);
    if (type === "image/png") {
        // IHDR comes first, always.
        return bytes.length >= 24 ? found(view.getUint32(16), view.getUint32(20)) : undefined;
    }
    if (type === "image/gif") {
        return bytes.length >= 10 ? found(view.getUint16(6, true), view.getUint16(8, true)) : undefined;
    }
    if (type === "image/webp") {
        if (bytes.length < 30) {
            return undefined;
        }
        if (has(bytes, 12, "VP8X")) {
            const at = (offset: number) => view.getUint16(offset, true) + (bytes[offset + 2]! << 16);
            // An Exif chunk, flagged here, can turn the picture.
            return bytes[20]! & 0x08 ? undefined : found(at(24) + 1, at(27) + 1);
        }
        if (has(bytes, 12, "VP8L") && bytes[20] === 0x2f) {
            const bits = view.getUint32(21, true);
            return found((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
        }
        if (has(bytes, 12, "VP8 ") && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
            return found(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
        }
        return undefined;
    }
    if (type !== "image/jpeg") {
        return undefined;
    }
    for (let at = 2; at + 9 <= bytes.length;) {
        if (bytes[at] !== 0xff) {
            return undefined;
        }
        const marker = bytes[at + 1]!;
        if (marker === 0xff) {
            // Padding before a marker.
            at += 1;
            continue;
        }
        if (marker === 0xe1 && has(bytes, at + 4, "Exif")) {
            return undefined;
        }
        // A start of frame, other than the three markers among them that aren't.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return found(view.getUint16(at + 7), view.getUint16(at + 5));
        }
        const length = view.getUint16(at + 2);
        if (length < 2) {
            return undefined;
        }
        at += 2 + length;
    }
    return undefined;
}
