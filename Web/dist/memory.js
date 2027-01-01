// A publication made when it opens rather than read from an archive: the
// formats that are converted to XHTML, with every resource in memory.
export const xhtmlType = "application/xhtml+xml";
/** A publication of converted documents and the resources they show, by path. */
export class MemoryBook {
    metadata;
    toc;
    resources;
    readingOrder;
    constructor(metadata, documents, toc, resources) {
        this.metadata = metadata;
        this.toc = toc;
        this.resources = resources;
        const encoder = new TextEncoder();
        this.readingOrder = documents.map(({ href, content, type = xhtmlType, fixed = false }) => {
            const bytes = typeof content === "string" ? encoder.encode(content) : content;
            this.resources.set(href, new Blob([bytes], { type }));
            return { href, type, fixed, positions: fixed ? 1 : Math.max(1, Math.ceil(bytes.length / 1024)) };
        });
    }
    async resource(path) {
        const blob = this.resources.get(path);
        if (!blob) {
            throw new Error(`The book has no resource at ${path}.`);
        }
        return blob;
    }
    has(path) {
        return this.resources.has(path);
    }
    typeOf(path) {
        return this.resources.get(path)?.type ?? "application/octet-stream";
    }
    indexOf(path) {
        return this.readingOrder.findIndex((item) => item.href === path);
    }
    get positionCount() {
        return this.readingOrder.reduce((sum, item) => sum + item.positions, 0);
    }
}
