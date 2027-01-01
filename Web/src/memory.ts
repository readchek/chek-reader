// A publication made when it opens rather than read from an archive: the
// formats that are converted to XHTML, with every resource in memory.

import type { BookMetadata, Publication, ReadingOrderItem, TocItem } from "./publication.js";

export const xhtmlType = "application/xhtml+xml";

/** A converted document: its path and XHTML. */
export interface TextDocument {
    href: string;
    xhtml: string;
}

/** A publication of converted documents and the resources they show, by path. */
export class MemoryBook implements Publication {
    readonly readingOrder: ReadingOrderItem[];

    protected constructor(
        readonly metadata: BookMetadata,
        documents: TextDocument[],
        readonly toc: TocItem[],
        private readonly resources: Map<string, Blob>,
    ) {
        const encoder = new TextEncoder();
        this.readingOrder = documents.map(({ href, xhtml }) => {
            const bytes = encoder.encode(xhtml);
            this.resources.set(href, new Blob([bytes], { type: xhtmlType }));
            return { href, type: xhtmlType, fixed: false, positions: Math.max(1, Math.ceil(bytes.length / 1024)) };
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
