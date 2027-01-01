/** The type of the picture that starts with `bytes`, or `application/octet-stream` when it's none the reader names. */
export declare function pictureType(bytes: Uint8Array): string;
/** `blob` with the type its bytes say it has, whatever type it came with. */
export declare function typedPicture(blob: Blob): Promise<Blob>;
