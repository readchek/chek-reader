// Finds every reference CSS makes to another resource and rewrites it.
//
// CSS can spell a reference many ways: `url(x)`, `url("x")`, `\75rl(x)`,
// `@import"x"`, `image-set("x" 1x)`. This reads CSS the way a browser
// does, token by token as CSS Syntax describes, so a reference a browser
// would load is never one this missed. Everything else is copied as it is.
//
// The reader uses it twice: prepare.ts points references at the
// publication's own resources, and the frame checks what it's about to
// show. The frame is a classic script that can't import, so the build
// puts a copy of this file's output in frame.js. Keep it free of imports.

/**
 * Decides what a reference becomes. `sheet` is true when the reference
 * is an `@import`, which loads CSS. Returning null refuses it.
 */
export type CssRewrite = (href: string, sheet: boolean) => string | null;

interface Block {
    /** The character that ends the block. */
    close: string;
    /** The function's name in lowercase, or "" for brackets and braces. */
    name: string;
    /** Whether this is the `url()` of an `@import`. */
    sheet: boolean;
}

// Functions whose strings are addresses.
const addressed = new Set(["url", "src", "image-set", "-webkit-image-set", "image", "-moz-image-rect"]);
// The functions allowed directly inside those. Any other, such as
// `var()`, could put a string there that this never saw.
const nested = new Set([
    "url", "type", "image-set", "-webkit-image-set", "calc", "rgb", "rgba", "hsl", "hsla",
    "linear-gradient", "radial-gradient", "conic-gradient",
    "repeating-linear-gradient", "repeating-radial-gradient", "repeating-conic-gradient",
]);

function isNewline(c: string | undefined): boolean {
    return c === "\n" || c === "\r" || c === "\f";
}

function isSpace(c: string | undefined): boolean {
    return c === " " || c === "\t" || isNewline(c);
}

function isDigit(c: string | undefined): boolean {
    return c !== undefined && c >= "0" && c <= "9";
}

function isHex(c: string | undefined): boolean {
    return c !== undefined && /[0-9a-fA-F]/.test(c);
}

function isNameStart(c: string | undefined): boolean {
    return c !== undefined && (/[A-Za-z_]/.test(c) || c >= "\u0080");
}

function isNameChar(c: string | undefined): boolean {
    return isNameStart(c) || isDigit(c) || c === "-";
}

/** Whether the backslash at `at` starts an escape. */
function isEscape(css: string, at: number): boolean {
    return css[at] === "\\" && !isNewline(css[at + 1]);
}

/** Whether an identifier starts at `at`. */
function startsName(css: string, at: number): boolean {
    const c = css[at];
    if (c === "-") {
        return isNameStart(css[at + 1]) || css[at + 1] === "-" || isEscape(css, at + 1);
    }
    return isNameStart(c) || isEscape(css, at);
}

/** Whether a number starts at `at`. */
function startsNumber(css: string, at: number): boolean {
    let next = at;
    if (css[next] === "+" || css[next] === "-") {
        next += 1;
    }
    return isDigit(css[next]) || (css[next] === "." && isDigit(css[next + 1]));
}

/** Reads the escape whose backslash is just before `at`. */
function escape(css: string, at: number): { value: string; end: number } {
    if (at >= css.length) {
        return { value: "\uFFFD", end: at };
    }
    if (!isHex(css[at])) {
        const point = css.codePointAt(at)!;
        return { value: String.fromCodePoint(point), end: at + (point > 0xffff ? 2 : 1) };
    }
    let end = at;
    while (end < at + 6 && isHex(css[end])) {
        end += 1;
    }
    const point = parseInt(css.slice(at, end), 16);
    if (css[end] === "\r" && css[end + 1] === "\n") {
        end += 2;
    } else if (isSpace(css[end])) {
        end += 1;
    }
    const valid = point !== 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff);
    return { value: valid ? String.fromCodePoint(point) : "\uFFFD", end };
}

/** Reads the name that starts at `at`, with its escapes read. */
function name(css: string, at: number): { value: string; end: number } {
    let value = "";
    let end = at;
    for (;;) {
        if (isNameChar(css[end])) {
            value += css[end];
            end += 1;
        } else if (isEscape(css, end)) {
            const escaped = escape(css, end + 1);
            value += escaped.value;
            end = escaped.end;
        } else {
            return { value, end };
        }
    }
}

/** Reads the string whose opening quote is at `at`. A line break ends a string badly. */
function string(css: string, at: number): { value: string; end: number; bad: boolean } {
    const quote = css[at];
    let value = "";
    let end = at + 1;
    while (end < css.length) {
        const c = css[end]!;
        if (c === quote) {
            return { value, end: end + 1, bad: false };
        }
        if (isNewline(c)) {
            return { value, end, bad: true };
        }
        if (c !== "\\") {
            value += c;
            end += 1;
        } else if (end + 1 >= css.length) {
            end += 1;
        } else if (isNewline(css[end + 1])) {
            // A backslash before a line break continues the string.
            end += css[end + 1] === "\r" && css[end + 2] === "\n" ? 3 : 2;
        } else {
            const escaped = escape(css, end + 1);
            value += escaped.value;
            end = escaped.end;
        }
    }
    return { value, end, bad: false };
}

/** Reads the rest of an unquoted `url(`, from `at`, just past its leading spaces. */
function bareUrl(css: string, at: number): { value: string; end: number; bad: boolean } {
    let value = "";
    let end = at;
    let bad = false;
    while (end < css.length) {
        const c = css[end]!;
        if (c === ")") {
            return { value, end: end + 1, bad };
        }
        if (isEscape(css, end)) {
            const escaped = escape(css, end + 1);
            value += escaped.value;
            end = escaped.end;
            continue;
        }
        if (isSpace(c) && !bad) {
            while (isSpace(css[end])) {
                end += 1;
            }
            // Only the end may follow a space.
            bad = end < css.length && css[end] !== ")";
            continue;
        }
        if (c === '"' || c === "'" || c === "(" || c === "\\" || c === "\u007f" || (c < " " && !isSpace(c))) {
            bad = true;
        }
        value += c;
        end += 1;
    }
    return { value, end, bad };
}

/** `text` as a CSS string. */
function quoted(text: string): string {
    return `"${text.replace(/["\\\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;
}

/**
 * Rewrites every reference in `css`, a style sheet or the value of a
 * `style` attribute, with `rewrite`. A reference it refuses becomes
 * `about:invalid`, which loads nothing.
 */
export function rewriteCss(source: string, rewrite: CssRewrite): string {
    // Browsers read a null character as U+FFFD.
    const css = source.replace(/\0/g, "\uFFFD");
    const out: string[] = [];
    let copied = 0;
    const replace = (from: number, to: number, text: string) => {
        out.push(css.slice(copied, from), text);
        copied = to;
    };
    const swap = (href: string, sheet: boolean) => quoted(rewrite(href.trim(), sheet) ?? "about:invalid");

    const stack: Block[] = [];
    // Just after `@import`, where a string is a style sheet's address.
    let importing = false;
    // In `@namespace`, whose address is a name and is never loaded.
    let namespace = false;
    // At the start of a rule or declaration, the only place an at-rule starts.
    let fresh = true;
    let at = 0;
    while (at < css.length) {
        const c = css[at]!;
        if (c === "/" && css[at + 1] === "*") {
            const end = css.indexOf("*/", at + 2);
            at = end < 0 ? css.length : end + 2;
            continue;
        }
        if (isSpace(c)) {
            at += 1;
            continue;
        }
        if (css.startsWith("<!--", at) || css.startsWith("-->", at)) {
            // One token each, and at the top of a sheet they mean nothing.
            // Read as names, they'd join what follows, as in `<!--url(`.
            at += css[at] === "<" ? 4 : 3;
            continue;
        }
        const imported = importing;
        importing = false;
        const starting = fresh && (stack.length === 0 || stack[stack.length - 1]!.close === "}");
        fresh = false;
        if (c === '"' || c === "'") {
            const read = string(css, at);
            const top = stack[stack.length - 1];
            if (!read.bad && !namespace) {
                if (imported) {
                    replace(at, read.end, swap(read.value, true));
                } else if (top && addressed.has(top.name)) {
                    replace(at, read.end, swap(read.value, top.sheet));
                }
            }
            at = read.end;
        } else if (c === "@" && startsName(css, at + 1)) {
            const read = name(css, at + 1);
            const keyword = read.value.toLowerCase();
            importing = keyword === "import";
            namespace = starting && keyword === "namespace";
            at = read.end;
        } else if (c === "#" && (isNameChar(css[at + 1]) || isEscape(css, at + 1))) {
            at = name(css, at + 1).end;
        } else if (startsNumber(css, at)) {
            at += css[at] === "+" || css[at] === "-" ? 1 : 0;
            while (isDigit(css[at])) {
                at += 1;
            }
            if (css[at] === "." && isDigit(css[at + 1])) {
                at += 2;
                while (isDigit(css[at])) {
                    at += 1;
                }
            }
            const sign = css[at + 1] === "+" || css[at + 1] === "-" ? 1 : 0;
            if ((css[at] === "e" || css[at] === "E") && isDigit(css[at + 1 + sign])) {
                at += 2 + sign;
                while (isDigit(css[at])) {
                    at += 1;
                }
            }
            // A unit is part of the number, so `1url(` isn't a `url(`.
            if (startsName(css, at)) {
                at = name(css, at).end;
            }
        } else if ((c === "u" || c === "U") && css[at + 1] === "+" && (isHex(css[at + 2]) || css[at + 2] === "?")) {
            // Some browsers still read `U+26-3F` as one token.
            const part = (from: number) => {
                let end = from;
                while (end < from + 6 && (isHex(css[end]) || css[end] === "?")) {
                    end += 1;
                }
                return end;
            };
            at = part(at + 2);
            if (css[at] === "-" && isHex(css[at + 1])) {
                at = part(at + 1);
            }
        } else if (startsName(css, at)) {
            const read = name(css, at);
            if (css[read.end] !== "(") {
                at = read.end;
                continue;
            }
            const called = read.value.toLowerCase();
            let inside = read.end + 1;
            if (called === "url") {
                while (isSpace(css[inside])) {
                    inside += 1;
                }
                if (css[inside] !== '"' && css[inside] !== "'") {
                    const url = bareUrl(css, inside);
                    if (!namespace) {
                        replace(at, url.end, `url(${url.bad ? quoted("about:invalid") : swap(url.value, imported)})`);
                    }
                    at = url.end;
                    continue;
                }
            }
            const top = stack[stack.length - 1];
            if (top && addressed.has(top.name) && !nested.has(called)) {
                replace(at, read.end, "chek-refused");
            }
            stack.push({ close: ")", name: called, sheet: called === "url" && imported });
            at = read.end + 1;
        } else {
            if (c === "(" || c === "[" || c === "{") {
                stack.push({ close: c === "(" ? ")" : c === "[" ? "]" : "}", name: "", sheet: false });
            } else if (stack.length > 0 && stack[stack.length - 1]!.close === c) {
                stack.pop();
            }
            if (c === ";" || c === "{" || c === "}") {
                namespace = false;
                fresh = true;
            }
            at += 1;
        }
    }
    if (out.length === 0) {
        return source;
    }
    out.push(css.slice(copied));
    return out.join("");
}
