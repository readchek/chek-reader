// A forgiving scanner for the HTML in MOBI and KF8 text. MOBI markup is
// rarely well-formed, and links are byte offsets into it, so it's rewritten
// in place rather than parsed into a tree. It's a string with a character
// for each byte.

/** A tag, comment or other construct, from its `<` to just after its `>`. */
export interface Tag {
    start: number;
    end: number;
    kind: "start" | "end" | "other";
    /** The element's name in lowercase, such as `img` or `mbp:pagebreak`. */
    name: string;
    selfClosing: boolean;
}

/** An attribute: its name in lowercase, and its value as written, without quotes. */
export type Attribute = [name: string, value: string | undefined];

const constructs: [start: string, end: string][] = [
    ["<!--", "-->"],
    ["<![CDATA[", "]]>"],
    ["<?", "?>"],
    ["<!", ">"],
];

const nameAt = /[A-Za-z][A-Za-z0-9:_.-]*/y;
const stopAt = /["'<>]/g;

/**
 * The tag that starts at `start`, or undefined when what's there isn't one,
 * as in `a < b`, or never ends. `unended` carries which constructs have no
 * end in the rest of the text, so a scan looks for each only once.
 */
function tagAt(text: string, start: number, unended: Set<string>): Tag | undefined {
    const next = text[start + 1];
    if (next === "!" || next === "?") {
        const [, end] = constructs.find(([open]) => text.startsWith(open, start))!;
        const at = unended.has(end) ? -1 : text.indexOf(end, start + 2);
        if (at < 0) {
            unended.add(end);
            return undefined;
        }
        return { start, end: at + end.length, kind: "other", name: "", selfClosing: false };
    }
    const isEnd = next === "/";
    nameAt.lastIndex = start + (isEnd ? 2 : 1);
    const name = nameAt.exec(text)?.[0];
    if (!name) {
        return undefined;
    }
    // The closing `>`, past any in quoted values.
    stopAt.lastIndex = nameAt.lastIndex;
    for (let stop = stopAt.exec(text); stop; stop = stopAt.exec(text)) {
        if (stop[0] === ">") {
            const end = stop.index + 1;
            return {
                start,
                end,
                kind: isEnd ? "end" : "start",
                name: name.toLowerCase(),
                selfClosing: !isEnd && text[end - 2] === "/",
            };
        }
        // A new tag before this one closes means this one is broken text.
        const close = stop[0] === "<" || unended.has(stop[0]) ? -1 : text.indexOf(stop[0], stop.index + 1);
        if (close < 0) {
            if (stop[0] !== "<") {
                unended.add(stop[0]);
            }
            return undefined;
        }
        stopAt.lastIndex = close + 1;
    }
    return undefined;
}

/** Every tag in `text`, in order. */
export function tagsIn(text: string): Tag[] {
    const tags: Tag[] = [];
    const unended = new Set<string>();
    for (let start = text.indexOf("<"); start >= 0;) {
        const tag = tagAt(text, start, unended);
        if (tag) {
            tags.push(tag);
        }
        start = text.indexOf("<", tag?.end ?? start + 1);
    }
    return tags;
}

/** The attributes of a start tag. */
export function attributesOf(tag: Tag, text: string): Attribute[] {
    if (tag.kind !== "start") {
        return [];
    }
    const inside = text.slice(tag.start + 1 + tag.name.length, tag.end - (tag.selfClosing ? 2 : 1));
    // A name, then perhaps a value in quotes or without.
    const pattern = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"?|'([^']*)'?|([^\s>]*)))?/g;
    return Array.from(inside.matchAll(pattern), ([, name, double, single, bare]) => [
        // Only ASCII letters: the rest are bytes, not characters.
        name!.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()),
        double ?? single ?? bare,
    ]);
}

/** A start tag written from its parts. */
export function startTag(name: string, attributes: Attribute[], selfClosing: boolean): string {
    const written = attributes.map(([name, value]) =>
        value === undefined ? ` ${name}` : ` ${name}="${value.replace(/"/g, "&quot;")}"`,
    );
    return `<${name}${written.join("")}${selfClosing ? "/>" : ">"}`;
}
