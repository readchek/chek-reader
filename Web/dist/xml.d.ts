/** The document isn't XML the reader can read. */
export declare class XmlError extends Error {
}
/** An element: its local name, its attributes by qualified name, and what's in it. */
export interface MarkupNode {
    name: string;
    attributes: Map<string, string>;
    children: (MarkupNode | string)[];
}
/** Reads an XML document from its bytes, in the encoding it's in. */
export declare function parseXml(bytes: Uint8Array): MarkupNode;
/**
 * The document's text, by its byte order mark, how it stores its first
 * `<`, or the encoding it declares, such as the `windows-1251` many
 * FictionBooks are in. Bytes that don't decode become U+FFFD. Its XML
 * declaration is left out, since the encoding it names no longer holds.
 */
export declare function decodeXml(bytes: Uint8Array): string;
/** The child elements, or only those named `name`. */
export declare function elements(node: MarkupNode, name?: string): MarkupNode[];
/** The first child element named `name`. */
export declare function element(node: MarkupNode | undefined, name: string): MarkupNode | undefined;
/** The attribute with local name `name`. One without a prefix wins. */
export declare function attribute(node: MarkupNode, name: string): string | undefined;
/** All the text inside an element, including its descendants'. */
export declare function textOf(node: MarkupNode): string;
/** Whether `text` is only whitespace. */
export declare function isBlank(text: string): boolean;
/** `text` with runs of whitespace as single spaces, trimmed, or undefined when nothing's left. */
export declare function collapsed(text: string): string | undefined;
