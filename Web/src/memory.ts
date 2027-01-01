// A publication made when it opens rather than read from an archive: the
// formats that are converted to XHTML, with every resource in memory.

import type { BookMetadata, Publication, ReadingOrderItem, TocItem } from "./publication.js";

export const xhtmlType = "application/xhtml+xml";

/** A document for the reading order. It's XHTML unless it has another type. */
export interface MemoryDocument {
    href: string;
    content: string | Uint8Array<ArrayBuffer>;
    type?: string;
    /** Whether it's a fixed-layout page rather than reflowable text. */
    fixed?: boolean;
}

/** A publication of converted documents and the resources they show, by path. */
export class MemoryBook implements Publication {
    readonly readingOrder: ReadingOrderItem[];

    protected constructor(
        readonly metadata: BookMetadata,
        documents: MemoryDocument[],
        readonly toc: TocItem[],
        private readonly resources: Map<string, Blob>,
    ) {
        const encoder = new TextEncoder();
        this.readingOrder = documents.map(({ href, content, type = xhtmlType, fixed = false }) => {
            const bytes = typeof content === "string" ? encoder.encode(content) : content;
            this.resources.set(href, new Blob([bytes], { type }));
            return { href, type, fixed, positions: fixed ? 1 : Math.max(1, Math.ceil(bytes.length / 1024)) };
        });
    }

    async resource(path: string): Promise<Blob> {
        const blob = this.resources.get(path);
        if (!blob) {
            throw new Error(`The book has no resource at ${path}.`);
        }
        return blob;
    }

    has(path: string): boolean {
        return this.resources.has(path);
    }

    typeOf(path: string): string {
        return this.resources.get(path)?.type ?? "application/octet-stream";
    }

    indexOf(path: string): number {
        return this.readingOrder.findIndex((item) => item.href === path);
    }

    get positionCount(): number {
        return this.readingOrder.reduce((sum, item) => sum + item.positions, 0);
    }
}
