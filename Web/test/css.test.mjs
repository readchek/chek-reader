import assert from "node:assert/strict";
import { test } from "node:test";
import { rewriteCss } from "../dist/css.js";

/** The references `css` makes, as [href, whether it's a style sheet]. */
function references(css) {
    const found = [];
    rewriteCss(css, (href, sheet) => {
        found.push([href, sheet]);
        return null;
    });
    return found;
}

test("every spelling of a CSS reference is found", () => {
    for (const [css, href, sheet = false] of [
        [`a { b: url(x.png) }`, "x.png"],
        [`a { b: url( "x.png" ) }`, "x.png"],
        [`a { b: URL('x.png') }`, "x.png"],
        [`a { b: \\75rl(x.png) }`, "x.png"],
        [`a { b: u\\72 l(x.png) }`, "x.png"],
        [`a { b: \\000075RL("x.png") }`, "x.png"],
        [`a { b: url(\\78.png) }`, "x.png"],
        [`a { b: url(x\\).png) }`, "x).png"],
        [`a { b: url("x(1).png") }`, "x(1).png"],
        [`a { b: url("x\\\n.png") }`, "x.png"],
        [`a { b: image-set("x.png" 1x) }`, "x.png"],
        [`a { b: -webkit-image-set("x.png" 1x) }`, "x.png"],
        [`a { b: IMAGE-SET(url(x.png) 1x) }`, "x.png"],
        [`a { b: image-set(linear-gradient(red, blue) 1x, "x.png" type("image/png") 2x) }`, "x.png"],
        [`a { b: cross-fade(url(x.png), red) }`, "x.png"],
        [`a { b: src("x.png") }`, "x.png"],
        [`a { b: 1px/**/url(x.png) }`, "x.png"],
        [`a { b: U+26url(x.png) }`, "x.png"],
        [`<!--url(a"b) {} c { d: url(x.png) } /*"*/`, "x.png"],
        [`-->url(a"b) {} c { d: url(x.png) } /*"*/`, "x.png"],
        [`a { --e: ; b: var(--e, @namespace) url(x.png) }`, "x.png"],
        [`@font-face { src: local("Book"), url(x.woff) format("woff") }`, "x.woff"],
        [`@import "x.css";`, "x.css", true],
        [`@import'x.css';`, "x.css", true],
        [`@IMPORT/**/"x.css" screen;`, "x.css", true],
        [`@import url(x.css);`, "x.css", true],
        [`@import url("x.css") layer(base);`, "x.css", true],
        [`@\\69mport "x.css";`, "x.css", true],
        [`@import\n\t"x.css";`, "x.css", true],
    ]) {
        assert.deepEqual(references(css), [[href, sheet]], css);
    }
});

test("what isn't a CSS reference is left as it is", () => {
    for (const css of [
        `@charset "utf-8"; @namespace epub "http://www.idpf.org/2007/ops"; @namespace url(http://www.w3.org/1999/xhtml);`,
        `a[href="x.png"]::before { content: "url(x.png)"; font-family: "x.png"; quotes: "\\201C" "\\201D" }`,
        `/* url(x.png) @import "x.css"; */ a { color: rgb(1, 2, 3); width: calc(1px + 2em); transform: rotate(10deg) }`,
        `.a\\:b, #url, .url { grid-template-areas: "a b" }`,
        `a { b: 1url(x.png); c: #url(x.png) }`,
        `a { b: url(x.png y.png); c: url(x"y) }`,
        `a { b: "x.png\n }`,
    ]) {
        const found = references(css);
        // A `url()` a browser refuses loads nothing, and is replaced without being asked about.
        assert.deepEqual(found, [], css);
        assert.equal(rewriteCss(css, () => "kept").includes("kept"), false, css);
    }
    const untouched = `a[href="x"] { content: "\\201C"; color: red }`;
    assert.equal(rewriteCss(untouched, () => null), untouched);
});

test("a string can't reach an address through a function", () => {
    const css = `a { --image: "http://example.com/x.png"; b: image-set(var(--image) 1x); c: image-set(calc(1 * 1x) "y.png") }`;
    assert.equal(
        rewriteCss(css, (href) => `chek:${href}`),
        `a { --image: "http://example.com/x.png"; b: image-set(chek-refused(--image) 1x); c: image-set(calc(1 * 1x) "chek:y.png") }`,
    );
});

test("a rewritten reference can't end its own string", () => {
    assert.equal(rewriteCss(`a { b: url(x.png) }`, () => `"); } * { c: url(http://example.com/`), `a { b: url("\\22 ); } * { c: url(http://example.com/") }`);
    assert.deepEqual(references(rewriteCss(`a { b: url(x.png) }`, () => `"); } * { c: url(http://example.com/`)), [[`"); } * { c: url(http://example.com/`, false]]);
});
