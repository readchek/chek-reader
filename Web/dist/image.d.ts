/** The type of the picture that starts with `bytes`, or `application/octet-stream` when it's none the reader names. */
export declare function pictureType(bytes: Uint8Array): string;
/** `blob` with the type its bytes say it has, whatever type it came with. */
export declare function typedPicture(blob: Blob): Promise<Blob>;
/**
 * The size in pixels of the picture that starts with `bytes`, which can be
 * only the beginning of its file, or undefined when they don't say: more of
 * the file may be needed, or it's a kind this doesn't read. JPEG, PNG, GIF
 * and WebP are read. Sizes are as stored: a photo turned on its side by its
 * metadata gives none, since a browser shows it turned.
 */
export declare function pictureSize(bytes: Uint8Array): {
    width: number;
    height: number;
} | undefined;
