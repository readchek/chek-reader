import type { BookMetadata, TocItem } from "./publication.js";
import { type TextDocument } from "./text.js";
/** Converts a Markdown file into chapters, contents and metadata. */
export declare function renderMarkdown(text: string, fileName: string | undefined): {
    metadata: BookMetadata;
    documents: TextDocument[];
    toc: TocItem[];
};
/**
 * A heading's text without its Markdown, for titles. Links keep their text;
 * brackets that aren't links, and underscores inside words, stay.
 */
export declare function plain(text: string): string;
/** Makes unique, URL-friendly ids from heading text, as GitHub does. */
export declare class Slugs {
    private readonly used;
    make(text: string): string;
}
/** Markdown blocks as XHTML, without chapters or link rewriting. For tests. */
export declare function markdownHtml(text: string): string;
