// MOBI 6: one HTML stream, with page breaks between chapters. Links are
// `filepos` attributes holding byte offsets into it, and pictures are
// `recindex` attributes holding numbers. An anchor goes in at every linked
// offset, then the stream is split at its page breaks and its links and
// pictures are rewritten.
import { escapeXhtml } from "../text.js";
import { collapsed } from "../xml.js";
import { nested } from "./contents.js";
import { attributesOf, startTag, tagsIn } from "./markup.js";
import { padded } from "./records.js";
export function convertMobi6(text, book) {
    const tags = tagsIn(text);
    // Every linked offset: links, guide references and the contents.
    const targets = new Set(book.contents.map(({ position }) => position));
    let guide;
    for (const tag of tags) {
        const attributes = attributesOf(tag, text);
        const position = filepos(attributes);
        if (position === undefined) {
            continue;
        }
        targets.add(position);
        if (tag.name === "reference" && attributes.some(([name, value]) => name === "type" && value?.toLowerCase() === "toc")) {
            guide ??= position;
        }
    }
    // An offset inside a tag moves to the tag's start, so an anchor never splits one.
    const anchors = [...targets]
        .filter((target) => target <= text.length)
        .sort((a, b) => a - b)
        .map((target) => ({ target, position: tagAround(tags, target)?.start ?? target }));
    const skips = skippedIn(text, tags);
    const pieces = [[]];
    const pieceOf = new Map();
    let cursor = 0;
    let next = 0;
    // Copies text up to `end`, with the anchors in it. Ones in a part that's
    // skipped land just after it.
    const copy = (end) => {
        const piece = pieces[pieces.length - 1];
        for (; next < anchors.length && anchors[next].position < end; next += 1) {
            const { target, position } = anchors[next];
            piece.push(text.slice(cursor, Math.max(position, cursor)), `<a id="filepos${target}"></a>`);
            cursor = Math.max(position, cursor);
            pieceOf.set(target, pieces.length - 1);
        }
        piece.push(text.slice(cursor, Math.max(end, cursor)));
        cursor = Math.max(end, cursor);
    };
    for (const skip of skips) {
        copy(skip.start);
        if (skip.isPageBreak) {
            pieces.push([]);
        }
        cursor = Math.max(cursor, skip.end);
    }
    // One past the end, so anchors at the very end are placed too.
    copy(text.length + 1);
    // Page breaks in a row leave nothing between them, which would show as blank pages.
    const numbers = new Map();
    const parts = [];
    pieces.forEach((piece, index) => {
        const part = piece.join("");
        if (/[^ \t\n\r\f]/.test(part) || (parts.length === 0 && index === pieces.length - 1)) {
            parts.push(part);
            numbers.set(index, parts.length);
        }
    });
    const hrefOf = (target) => {
        const number = numbers.get(pieceOf.get(target) ?? -1);
        return number === undefined ? undefined : `${fileName(number)}#filepos${target}`;
    };
    const entries = book.contents.length > 0
        ? book.contents.flatMap(({ position, title, depth }) => {
            const href = hrefOf(position);
            return href ? [{ title, href: `text/${href}`, depth }] : [];
        })
        : guide === undefined
            ? []
            : guideEntries(text, tags, skips, guide, hrefOf, book.decode);
    return {
        documents: parts.map((part, index) => ({
            href: `text/${fileName(index + 1)}`,
            // Served as HTML rather than XHTML, since it's rarely well-formed.
            type: "text/html",
            content: page(book.title, book.language, book.decode(rewrite(part, hrefOf, book.picture))),
        })),
        toc: nested(entries),
    };
}
function fileName(number) {
    return `part${padded(number)}.html`;
}
/** A `filepos` attribute's value, which may be padded with zeros. */
function filepos(attributes) {
    return leadingNumber(attributes.find(([name]) => name === "filepos")?.[1]);
}
function leadingNumber(value) {
    const digits = /^[0-9]+/.exec(value ?? "")?.[0];
    return digits === undefined ? undefined : Number(digits);
}
/** The tag that `offset` is strictly inside. */
function tagAround(tags, offset) {
    let low = 0;
    let high = tags.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (tags[middle].start < offset) {
            low = middle + 1;
        }
        else {
            high = middle;
        }
    }
    const tag = tags[low - 1];
    return tag && offset < tag.end ? tag : undefined;
}
/**
 * What to leave out: the document's own `html`, `head` and `body` tags,
 * since each part gets its own, the guide, and page breaks.
 */
function skippedIn(text, tags) {
    // Where each element that's left out whole ends, worked out from the end
    // so that looking for it isn't repeated for every start tag.
    const ends = [];
    const nextEnd = new Map();
    for (let index = tags.length - 1; index >= 0; index -= 1) {
        const { name, kind, end } = tags[index];
        ends[index] = nextEnd.get(name);
        if (kind === "end") {
            nextEnd.set(name, end);
        }
    }
    const skips = [];
    let until = 0;
    tags.forEach(({ start, end, kind, name }, index) => {
        if (start < until) {
            return;
        }
        if (name === "mbp:pagebreak") {
            skips.push({ start, end, isPageBreak: kind === "start" });
        }
        else if (kind === "start" && (name === "head" || name === "guide")) {
            until = ends[index] ?? end;
            skips.push({ start, end: until, isPageBreak: false });
        }
        else if (name === "html" || name === "body" || (kind === "other" && /^<(!doctype|\?xml)/i.test(text.slice(start, start + 9)))) {
            skips.push({ start, end, isPageBreak: false });
        }
    });
    return skips;
}
/** A part's markup with its pictures and links rewritten, and Mobipocket's own tags left out. */
function rewrite(part, hrefOf, picture) {
    const output = [];
    let cursor = 0;
    for (const tag of tagsIn(part)) {
        output.push(part.slice(cursor, tag.start));
        cursor = tag.end;
        if (tag.name.startsWith("mbp:")) {
            continue;
        }
        let attributes = attributesOf(tag, part);
        let changed = false;
        const numbered = (name) => name === "recindex" || name === "hirecindex" || name === "lorecindex";
        const number = leadingNumber(attributes.find(([name]) => numbered(name))?.[1]);
        const path = number === undefined ? undefined : picture(number);
        if (path) {
            attributes = attributes.filter(([name]) => !numbered(name) && name !== "src");
            attributes.push(["src", `../${path}`]);
            changed = true;
        }
        const position = filepos(attributes);
        if (position !== undefined) {
            const href = hrefOf(position);
            attributes = attributes.filter(([name]) => name !== "filepos" && !(href && name === "href"));
            if (href) {
                attributes.push(["href", href]);
            }
            changed = true;
        }
        output.push(changed ? startTag(tag.name, attributes, tag.selfClosing) : part.slice(tag.start, tag.end));
    }
    output.push(part.slice(cursor));
    return output.join("");
}
/** Contents from the links on the page the guide's `toc` reference names, up to the next page break. */
function guideEntries(text, tags, skips, guide, hrefOf, decode) {
    const start = tagAround(tags, guide)?.start ?? guide;
    const end = skips.find((skip) => skip.isPageBreak && skip.start > start)?.start ?? text.length;
    const entries = [];
    // A link's text runs to the next `</a>`, unless another link starts
    // first. Read from the end, so each is found in one pass.
    let nextClose;
    let nextLink;
    for (const tag of tags.filter((tag) => tag.start >= start && tag.end <= end).reverse()) {
        if (tag.name !== "a") {
            continue;
        }
        if (tag.kind === "end") {
            nextClose = tag.start;
            continue;
        }
        const position = filepos(attributesOf(tag, text));
        if (position === undefined) {
            continue;
        }
        const href = hrefOf(position);
        const close = nextClose === undefined ? tag.end : Math.min(nextClose, nextLink ?? nextClose);
        const title = plainText(text.slice(tag.end, close), decode);
        nextLink = tag.start;
        if (href && title) {
            entries.push({ title, href: `text/${href}`, depth: 0 });
        }
    }
    return entries.reverse();
}
const entities = [
    [/&lt;/g, "<"],
    [/&gt;/g, ">"],
    [/&quot;/g, '"'],
    [/&(?:#39|apos);/g, "'"],
    [/&nbsp;/g, " "],
    [/&amp;/g, "&"],
];
function plainText(markup, decode) {
    let cursor = 0;
    let text = "";
    for (const tag of tagsIn(markup)) {
        text += markup.slice(cursor, tag.start);
        cursor = tag.end;
    }
    text = decode(text + markup.slice(cursor));
    return collapsed(entities.reduce((text, [entity, character]) => text.replace(entity, character), text));
}
function page(title, language, body) {
    return `<!DOCTYPE html>
<html${language ? ` lang="${escapeXhtml(language)}"` : ""}>
<head><meta charset="utf-8"><title>${escapeXhtml(title)}</title></head>
<body>
${body}
</body>
</html>
`;
}
