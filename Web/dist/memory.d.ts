import type { BookMetadata, Publication, ReadingOrderItem, TocItem } from "./publication.js";
export declare const xhtmlType = "application/xhtml+xml";
/** A document for the reading order. It's XHTML unless it has another type. */
export interface MemoryDocument {
    href: string;
    content: string | Uint8Array<ArrayBuffer>;
    type?: string;
    /** Whether it's a fixed-layout page rather than reflowable text. */
    fixed?: boolean;
}
/** A publication of converted documents and the resources they show, by path. */
export declare class MemoryBook implements Publication {
    readonly metadata: BookMetadata;
    readonly toc: TocItem[];
    private readonly resources;
    readonly readingOrder: ReadingOrderItem[];
    protected constructor(metadata: BookMetadata, documents: MemoryDocument[], toc: TocItem[], resources: Map<string, Blob>);
    resource(path: string): Promise<Blob>;
    has(path: string): boolean;
    typeOf(path: string): string;
    indexOf(path: string): number;
    get positionCount(): number;
}
