import type { BookMetadata, Publication, ReadingOrderItem, TocItem } from "./publication.js";
export declare const xhtmlType = "application/xhtml+xml";
/** A converted document: its path and XHTML. */
export interface TextDocument {
    href: string;
    xhtml: string;
}
/** A publication of converted documents and the resources they show, by path. */
export declare class MemoryBook implements Publication {
    readonly metadata: BookMetadata;
    readonly toc: TocItem[];
    private readonly resources;
    readonly readingOrder: ReadingOrderItem[];
    protected constructor(metadata: BookMetadata, documents: TextDocument[], toc: TocItem[], resources: Map<string, Blob>);
    resource(path: string): Promise<Blob>;
    has(path: string): boolean;
    typeOf(path: string): string;
    indexOf(path: string): number;
    get positionCount(): number;
}
