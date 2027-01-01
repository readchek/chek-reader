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
