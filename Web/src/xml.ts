// An XML document as a plain tree, for formats that are converted rather
// than shown. Names are matched without their namespace prefix, as in the
// Swift package's MarkupNode, since publications use prefixes
// inconsistently.

/** The document isn't XML the reader can read. */
export class XmlError extends Error {}

/** How deep elements may nest, as in the Swift package's limits. */
const maxDepth = 256;

/** An element: its local name, its attributes by qualified name, and what's in it. */
export interface MarkupNode {
    name: string;
    attributes: Map<string, string>;
    children: (MarkupNode | string)[];
}

/** Reads an XML document from its bytes, in the encoding it's in. */
export function parseXml(bytes: Uint8Array): MarkupNode {
    const text = decodeXml(bytes);
    // Publications have no use for their own entities, and declaring them
    // is how a small document expands without bound.
    if (text.includes("<!ENTITY")) {
        throw new XmlError("The document declares entities, which aren't allowed in publications.");
    }
    const document = new DOMParser().parseFromString(text, "application/xml");
    if (document.getElementsByTagName("parsererror").length > 0 || !document.documentElement) {
        throw new XmlError("The document isn't well-formed XML.");
    }
    return read(document.documentElement, 1);
}

function read(element: Element, depth: number): MarkupNode {
    if (depth > maxDepth) {
        throw new XmlError("The document's elements are nested too deeply.");
    }
    const node: MarkupNode = { name: element.localName, attributes: new Map(), children: [] };
    for (const { name, value } of Array.from(element.attributes)) {
        node.attributes.set(name, value);
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1) {
            node.children.push(read(child as Element, depth + 1));
        } else if (child.nodeType === 3 || child.nodeType === 4) {
            const last = node.children.length - 1;
            const before = node.children[last];
            if (typeof before === "string") {
                node.children[last] = before + (child.nodeValue ?? "");
            } else {
                node.children.push(child.nodeValue ?? "");
            }
        }
    }
    return node;
}

/**
 * The document's text, by its byte order mark, how it stores its first
 * `<`, or the encoding it declares, such as the `windows-1251` many
 * FictionBooks are in. Bytes that don't decode become U+FFFD. Its XML
 * declaration is left out, since the encoding it names no longer holds.
 */
export function decodeXml(bytes: Uint8Array): string {
    const [a, b] = bytes;
    let encoding = "utf-8";
    if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0)) {
        encoding = "utf-16le";
    } else if ((a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c)) {
        encoding = "utf-16be";
    } else if (a !== 0xef) {
        // The declaration is ASCII in every other encoding books use.
        const start = String.fromCharCode(...bytes.subarray(0, 1024));
        const declared = /^<\?xml\s[^>]*?\sencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(start)?.[1]?.toLowerCase();
        // One that reads as ASCII isn't UTF-16, whatever it says.
        if (declared && !/^(utf|ucs|iso-10646)/.test(declared)) {
            encoding = declared;
        }
    }
    let decoder: TextDecoder;
    try {
        decoder = new TextDecoder(encoding);
    } catch {
        throw new XmlError(`The document is in the encoding ${encoding}, which can't be read here.`);
    }
    return decoder.decode(bytes).replace(/^\uFEFF?<\?xml\s[^]*?\?>/, "");
}

/** The child elements, or only those named `name`. */
export function elements(node: MarkupNode, name?: string): MarkupNode[] {
    return node.children.filter(
        (child): child is MarkupNode => typeof child !== "string" && (name === undefined || child.name === name),
    );
}

/** The first child element named `name`. */
export function element(node: MarkupNode | undefined, name: string): MarkupNode | undefined {
    return node?.children.find((child): child is MarkupNode => typeof child !== "string" && child.name === name);
}

/** The attribute with local name `name`. One without a prefix wins. */
export function attribute(node: MarkupNode, name: string): string | undefined {
    const plain = node.attributes.get(name);
    if (plain !== undefined) {
        return plain;
    }
    for (const [key, value] of node.attributes) {
        if (key.endsWith(`:${name}`) && !key.startsWith("xmlns:")) {
            return value;
        }
    }
    return undefined;
}

/** All the text inside an element, including its descendants'. */
export function textOf(node: MarkupNode): string {
    return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

// What Swift counts as whitespace, which isn't quite what `\s` is.
const space = "\\t-\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000";
const spaces = new RegExp(`[${space}]+`, "g");
const blank = new RegExp(`^[${space}]*$`);

/** Whether `text` is only whitespace. */
export function isBlank(text: string): boolean {
    return blank.test(text);
}

/** `text` with runs of whitespace as single spaces, trimmed, or undefined when nothing's left. */
export function collapsed(text: string): string | undefined {
    return text.replace(spaces, " ").replace(/^ | $/g, "") || undefined;
}
