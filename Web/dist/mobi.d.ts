import { MemoryBook } from "./memory.js";
export { MobiError } from "./mobi/bytes.js";
/** A MOBI or AZW3 book, opened as a publication of HTML or XHTML documents. */
export declare class KindleBook extends MemoryBook {
    /**
     * Opens a MOBI or AZW3 file. A joint file holds the book twice, and its
     * newer half is read, or the older one when that's damaged. Fails with
     * `DrmError` when the book is protected.
     */
    static open(file: Blob): Promise<KindleBook>;
}
