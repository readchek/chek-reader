// Opens hostile books with the web reader in a real browser engine and
// checks that nothing in them runs, leaves the page or reaches the
// network. It's here, not in Web/test, because those tests have no
// browser. It reads the committed Web/dist, so build that first.
//
// Every book is opened twice: with the frame's page as it ships, and with
// its content security policy taken out, so the cleaning in frame.js is
// checked on its own. No header adds a policy either way.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import playwright from "playwright";

const dist = new URL("../../../Web/dist/", import.meta.url);
const engine = playwright[process.env.READER_BROWSER ?? "webkit"];
const app = "http://reader.test";
const outside = "http://outside.test";
const types = { html: "text/html", js: "text/javascript" };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
let browser;

before(async () => {
    browser = await engine.launch();
});

after(async () => {
    await browser?.close();
});

// The app's page: a book view over a publication the test describes.
const host = `<!doctype html><meta charset="utf-8"><style>#book { position: fixed; inset: 0 }</style><div id="book"></div>
<script type="module">
import { BookView, defaultBookPreferences } from "/dist/index.js";
const bytes = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const files = window.files;
const order = Object.keys(files).filter((path) => /\\.x?html$/.test(path));
window.heard = { messages: [], links: [], errors: [], shown: 0 };
addEventListener("message", (event) => window.heard.messages.push(event.data));
const book = {
    metadata: { title: "Test", authors: [], language: "en", readingProgression: "ltr" },
    readingOrder: order.map((href) => ({ href, type: files[href].type, fixed: false, positions: 1 })),
    toc: [],
    positionCount: order.length,
    resource: async (path) => new Blob([files[path].base64 ? bytes(files[path].base64) : files[path].text], { type: files[path].type }),
    has: (path) => path in files,
    typeOf: (path) => files[path].type,
    indexOf: (path) => order.indexOf(path),
};
window.view = new BookView(document.getElementById("book"), book, {
    externalLink: (url) => window.heard.links.push(url),
    error: (error) => window.heard.errors.push(String(error)),
    location: (place) => { window.heard.shown += 1; window.heard.place = place; },
}, { frameUrl: "/dist/frame/frame.html", preferences: defaultBookPreferences }, null);
</script>`;

/**
 * Opens a book made of `files`, by path, and waits for its first page.
 * Returns the page, the frame showing the book and the addresses of every
 * request that left the app's origin.
 */
async function open(files, { policy, init }) {
    const page = await browser.newPage({ viewport: { width: 400, height: 600 } });
    const requests = [];
    await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.protocol === "blob:") {
            // A picture, font or sheet the frame made in memory. WebKit reports these here; nothing leaves the page.
            await route.continue();
        } else if (url.origin !== app) {
            requests.push(url.href);
            // A page that would run a script and speak for the frame, if the frame went there.
            await route.fulfill({ contentType: "text/html", body: `<script>parent.postMessage({ ran: "outside page" }, "*"); parent.postMessage({ chekFrame: true, type: "link", href: "https://forged.example/", external: true }, "*")</script>` });
        } else if (url.pathname === "/") {
            await route.fulfill({ contentType: "text/html", body: host });
        } else {
            let body = await readFile(new URL(url.pathname.replace("/dist/", ""), dist));
            if (!policy && url.pathname.endsWith("frame.js")) {
                const without = body.toString().replace("document.head.appendChild(policy);", "");
                assert.notEqual(without, body.toString());
                body = without;
            }
            await route.fulfill({ contentType: types[url.pathname.split(".").pop()], body });
        }
    });
    await page.addInitScript((files) => {
        window.files = files;
    }, files);
    if (init) {
        await page.addInitScript(init);
    }
    await page.goto(`${app}/`);
    await page.waitForFunction(() => window.heard?.shown > 0 || window.heard?.errors.length > 0);
    assert.deepEqual(await page.evaluate(() => window.heard.errors), []);
    // Time for anything the book set off: loads, animations, a refresh.
    await page.waitForTimeout(700);
    const frame = page.frames().find((candidate) => candidate.url().endsWith("frame.html"));
    return { page, frame, requests };
}

/** What a test needs to know about the document the frame shows. */
function contents(frame) {
    return frame.evaluate(() => {
        const elements = Array.from(document.querySelectorAll("*"));
        return {
            names: elements.map((element) => element.localName),
            handlers: elements.flatMap((element) => Array.from(element.attributes)
                .filter((attribute) => /^on/i.test(attribute.name)).map((attribute) => `${element.localName} ${attribute.name}`)),
            scripts: elements.filter((element) => element.localName === "script").map((element) => element.getAttribute("src")),
            text: document.body?.textContent ?? "",
        };
    });
}

/** Checks that nothing ran, the frame is where it was and nothing left the app's origin. */
async function contained({ page, frame, requests }) {
    assert.deepEqual(requests, [], "a request left the app");
    assert.ok(!frame.isDetached() && frame.url().endsWith("/dist/frame/frame.html"), `the frame went to ${frame.url()}`);
    // The reader's own frames, one a chapter, and none of the book's making.
    assert.deepEqual(page.frames().slice(1).filter((child) => !child.url().endsWith("/dist/frame/frame.html")).map((child) => child.url()), []);
    const heard = await page.evaluate(() => window.heard);
    assert.deepEqual(heard.messages.filter((message) => message?.ran), [], "a script ran");
    const found = await contents(frame);
    assert.deepEqual(found.handlers, []);
    assert.deepEqual(found.scripts, [`${app}/dist/frame/reader.js`]);
    for (const name of ["iframe", "object", "embed", "base", "frame", "form[action]"]) {
        assert.equal(await frame.locator(name).count(), 0, `a ${name} is in the page`);
    }
    assert.equal(await frame.locator("meta[http-equiv]").count(), 0);
    return { heard, found };
}

const ran = (what) => `parent.postMessage({ ran: '${what}' }, '*')`;
const html = (body, head = "") => ({ type: "text/html", text: `<!doctype html><html><head><title>t</title>${head}</head><body><p>hello</p>${body}</body></html>` });
const xhtml = (body, head = "") => ({
    type: "application/xhtml+xml",
    text: `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><head><title>t</title>${head}</head><body><p>hello</p>${body}</body></html>`,
});
// HTML that reads one way the first time and another the second: the
// style element's text becomes elements once it's serialized and parsed again.
const twice = (inner) => html(`<form><math><mtext></form><form><mglyph><style></math>${inner}`);

// Drawn from, a link's copy hides it from click handlers.
const svgNs = 'xmlns="http://www.w3.org/2000/svg" xmlns:x="u:x" width="300" height="200"';
// What an attribute seems to be, in a namespace that means nothing, in front of what it is.
const decoy = (to) => `<set x:attributeName="r" attributeName="href" x:to="5" to="${to}" begin="0s"/>`;

for (const policy of [true, false]) {
    const mode = policy ? "with the frame's policy" : "without the frame's policy";

    test(`markup that reads differently a second time is cleaned, ${mode}`, async () => {
        const book = await open({ "c1.html": twice(`<img src="${outside}/img" onerror="${ran("onerror")}"><script>${ran("script")}</script>
            <script src="${outside}/script.js"></script><link rel="stylesheet" href="${outside}/sheet.css"><a id="link" href="${outside}/page">out</a>`) }, { policy });
        await book.frame.locator("#link").click({ force: true, timeout: 2000 }).catch(() => {});
        await book.page.waitForTimeout(300);
        const { heard } = await contained(book);
        assert.deepEqual(heard.links, []);
        await book.page.close();
    });

    test(`elements that leave the page are removed, ${mode}`, async () => {
        const book = await open({ "c1.html": twice(`<meta http-equiv="refresh" content="0;url=${outside}/refresh"><base href="${outside}/">
            <iframe src="${outside}/frame"></iframe><iframe srcdoc="&lt;script&gt;parent.${ran("srcdoc")}&lt;/script&gt;"></iframe>
            <object data="${outside}/object"></object><embed src="${outside}/embed">
            <form id="form" action="${outside}/form"><button id="go">go</button></form><form><button id="go2" formaction="${outside}/formaction">go</button></form>`) }, { policy });
        for (const id of ["#go", "#go2"]) {
            await book.frame.locator(id).click({ force: true, timeout: 2000 }).catch(() => {});
        }
        await book.page.waitForTimeout(300);
        await contained(book);
        await book.page.close();
    });

    test(`handlers, scripts and frames in XHTML are removed, ${mode}`, async () => {
        const book = await open({ "c1.xhtml": xhtml(`<img src="none.png" onerror="${ran("onerror")}"/><svg xmlns="http://www.w3.org/2000/svg" onload="${ran("onload")}"><script>${ran("svg script")}</script></svg>
            <details open="" ontoggle="${ran("ontoggle")}"><summary>s</summary></details><template><img src="x" onerror="${ran("template")}"/></template>
            <iframe srcdoc="&lt;script&gt;parent.${ran("srcdoc")}&lt;/script&gt;"/><script>${ran("script")}</script>`,
            `<meta http-equiv="refresh" content="0;url=${outside}/refresh"/><base href="${outside}/"/>`) }, { policy });
        await contained(book);
        await book.page.close();
    });

    for (const [name, attribute] of [["href", "href"], ["xlink:href", "xlink:href"]]) {
        test(`an SVG link given its target by an animation goes nowhere (${name}), ${mode}`, async () => {
            const book = await open({ "c1.xhtml": xhtml(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><a id="link">
                <set attributeName="${attribute}" to="${outside}/page" begin="0s"/><animate attributeName="${attribute}" values="javascript:${ran("animate")}" begin="0s" dur="1s" fill="freeze"/>
                <text x="10" y="50" font-size="40">CLICK</text></a></svg>`) }, { policy });
            await book.frame.locator("#link").click({ force: true });
            await book.page.waitForTimeout(500);
            const { heard } = await contained(book);
            assert.deepEqual(heard.links, []);
            assert.equal(await book.frame.locator("set, animate").count(), 0);
            await book.page.close();
        });
    }

    test(`links are followed by the reader only, ${mode}`, async () => {
        const book = await open({
            "c1.xhtml": xhtml(`<a id="script" href="javascript:${ran("link")}">a</a> <a id="data" href="data:text/html,&lt;script&gt;${ran("data")}&lt;/script&gt;">b</a>
                <a id="web" href="https://example.com/page">c</a> <a id="forged" data-chek-href="https://forged.example/" data-chek-external="">d</a>
                <map name="m"><area id="area" shape="rect" coords="0,0,5,5" href="${outside}/area"/></map> <a id="next" href="c2.xhtml">e</a>`),
            "c2.xhtml": xhtml("<p>second</p>"),
        }, { policy });
        for (const id of ["#script", "#data", "#web", "#forged"]) {
            await book.frame.locator(id).click({ force: true });
        }
        await book.frame.locator("#area").dispatchEvent("click");
        await book.page.waitForTimeout(300);
        const { heard } = await contained(book);
        // Links out of the book are the app's to open, and only web ones are passed on.
        const links = ["https://example.com/page", `${outside}/area`];
        assert.deepEqual(heard.links, links);
        // Nothing the frame's window says after it's ready is heard, as a page it was taken to would say it.
        await book.frame.evaluate(() => parent.postMessage({ chekFrame: true, type: "link", href: "https://forged.example/", external: true }, "*"));
        await book.page.waitForTimeout(200);
        assert.deepEqual(await book.page.evaluate(() => window.heard.links), links);
        await book.frame.locator("#next").click({ force: true });
        await book.page.waitForFunction(() => window.heard.place?.locator.href === "c2.xhtml");
        await book.page.close();
    });

    test(`no spelling of a CSS reference reaches the network, ${mode}`, async () => {
        const css = (from) => `
            @import"${from}/import-nospace.css";
            @import/**/"${from}/import-comment.css";
            @import url(${from}/import-url.css);
            @import '${from}/import-plain.css';
            @\\69mport "${from}/import-escaped.css";
            .a { background: url(${from}/url-plain) }
            .b { background: \\75rl(${from}/url-escaped) }
            .c { background: image-set("${from}/image-set" 1x) }
            .d { background: -webkit-image-set("${from}/webkit-image-set" 1x) }
            .e { background: url("${from}/url-paren(1)") }
            .f { background: u\\72l( "${from}/url-escaped-quoted" ) }
            .g { background: URL( '${from}/url-upper' ) }
            .h { background: url(\\68${from.slice(1)}/url-escaped-scheme) }
            .i { cursor: url(${from}/cursor), auto }
            .j { --image: "${from}/variable"; background: image-set(var(--image) 1x) }
            .k { --empty: ; background: var(--empty, @namespace) url(${from}/after-namespace) }
            @font-face { font-family: t; src: url(${from}/font) } .l { font-family: t }`;
        const divs = "abcdefghijkl".split("").map((name) => `<div class="${name}">${name}</div>`).join("");
        const book = await open({
            "c1.xhtml": xhtml(`${divs}<div style="background: \\75rl(${outside}/style-escaped)">m</div><div style="background-image: image-set('${outside}/style-image-set' 1x)">n</div>`,
                `<style>${css(`${outside}/inline`)}</style><link rel="stylesheet" href="s.css"/>`),
            "s.css": { type: "text/css", text: css(`${outside}/sheet`) },
        }, { policy });
        await contained(book);
        await book.page.close();
    });

    test(`no attribute reaches the network, ${mode}`, async () => {
        const book = await open({
            "c1.xhtml": {
                type: "application/xhtml+xml",
                text: `<?xml version="1.0"?><?xml-stylesheet href="${outside}/instruction.css" type="text/css"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><head><title>t</title>
                <link rel="icon" href="${outside}/icon"/><link rel="preload" as="image" href="${outside}/preload"/><link rel="stylesheet" href="${outside}/sheet.css"/></head>
                <body background="${outside}/body"><table background="${outside}/table"><tr><td background="${outside}/cell">x</td></tr></table>
                <img src="${outside}/img"/><img srcset="${outside}/srcset 1x"/><picture><source srcset="${outside}/source"/><img/></picture>
                <video poster="${outside}/poster" src="${outside}/video"></video><audio src="${outside}/audio" autoplay=""></audio><input type="image" src="${outside}/input"/>
                <a href="c1.xhtml" ping="${outside}/ping" id="link">ping</a>
                <svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><image href="${outside}/image" width="5" height="5"/><image xlink:href="${outside}/image-xlink" width="5" height="5"/>
                <filter id="f"><feImage href="${outside}/feimage"/><feImage xlink:href="${outside}/feimage-xlink"/></filter><rect width="10" height="10" filter="url(#f)"/>
                <use href="${outside}/use.svg#a"/><use href="drawing.svg#a"/>
                <rect width="10" height="10" fill="url(${outside}/fill#a)" style="filter: \\75rl(${outside}/filter#a)"/></svg>
                <img src="drawing.svg"/><img src="data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${outside}/data-image" width="5" height="5"/></svg>`)}"/>
                <div style="filter: url('data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg"><filter id="f"><feImage href="${outside}/data-filter"/></filter></svg>`)}#f')">d</div>
                </body></html>`,
            },
            "drawing.svg": {
                type: "image/svg+xml",
                text: `<?xml-stylesheet href="${outside}/drawing.css"?><svg xmlns="http://www.w3.org/2000/svg" onload="${ran("drawing")}"><script>${ran("drawing script")}</script>
                    <g id="a"><rect width="9" height="9"/><image href="${outside}/drawing-image" width="5" height="5"/></g></svg>`,
            },
        }, { policy });
        await book.frame.locator("#link").click({ force: true });
        await book.page.waitForTimeout(300);
        await contained(book);
        await book.page.close();
    });

    test(`a book's own styles, pictures and drawings still show, ${mode}`, async () => {
        const book = await open({
            "text/c1.xhtml": xhtml(`<p id="styled" class="styled">styled</p><img id="picture" src="../images/dot.png"/><img id="inline" src="data:image/png;base64,${png}"/>
                <table id="table" background="../images/dot.png"><tr><td>x</td></tr></table><p id="attribute" style="background: url(../images/dot.png)">y</p>
                <svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><rect id="shape" width="9" height="9"/></defs>
                <use id="use" href="#shape" fill="url(#g)"/><use id="sprite" href="../images/sprite.svg#a"/><image id="image" xlink:href="../images/dot.png" width="5" height="5"/>
                <circle r="5"><animate id="animation" attributeName="r" values="5;9;5" dur="2s" repeatCount="indefinite"/></circle></svg>`,
                `<link rel="stylesheet" href="../styles/main.css"/><style>@namespace epub "http://www.idpf.org/2007/ops"; #styled { text-decoration: underline }</style>`),
            "styles/main.css": { type: "text/css", text: `@import "base.css"; @namespace url(http://www.w3.org/1999/xhtml); .styled { background: url( '../images/dot.png' ); font-family: "Book" } @font-face { font-family: "Book"; src: url(../fonts/book.woff) format("woff") }` },
            "styles/base.css": { type: "text/css", text: `.styled { color: rgb(1, 2, 3) }` },
            "images/dot.png": { type: "image/png", base64: png },
            "images/sprite.svg": { type: "image/svg+xml", text: `<svg xmlns="http://www.w3.org/2000/svg"><rect id="a" width="9" height="9"/></svg>` },
            "fonts/book.woff": { type: "font/woff", base64: png },
        }, { policy });
        await contained(book);
        const shown = await book.frame.evaluate(() => {
            const style = (id) => getComputedStyle(document.getElementById(id));
            return {
                color: style("styled").color,
                decoration: style("styled").textDecorationLine,
                background: style("styled").backgroundImage,
                attribute: style("attribute").backgroundImage,
                table: document.getElementById("table").getAttribute("background"),
                picture: document.getElementById("picture").naturalWidth,
                inline: document.getElementById("inline").naturalWidth,
                use: document.getElementById("use").getAttribute("href"),
                fill: document.getElementById("use").getAttribute("fill"),
                sprite: document.getElementById("sprite").getAttribute("href"),
                image: document.getElementById("image").getAttribute("href") ?? document.getElementById("image").getAttribute("xlink:href"),
                animation: document.getElementById("animation") !== null,
            };
        });
        assert.equal(shown.color, "rgb(1, 2, 3)", "an imported style sheet applies");
        assert.equal(shown.decoration, "underline");
        assert.match(shown.background, /^url\("blob:/);
        assert.match(shown.attribute, /^url\("blob:/);
        assert.match(shown.table, /^blob:/);
        assert.equal(shown.picture, 1);
        assert.equal(shown.inline, 1);
        assert.equal(shown.use, "#shape");
        assert.equal(shown.fill, `url("#g")`);
        assert.match(shown.sprite, /^blob:.*#a$/);
        assert.match(shown.image, /^blob:/);
        assert.ok(shown.animation, "an animation of a number stays");
        await book.page.close();
    });

    test(`a form's fields don't hide its attributes, ${mode}`, async () => {
        for (const form of [
            `<form id="f" onclick="${ran("click")}" onanimationstart="${ran("animation")}" style="animation:q 1s;background:url(${outside}/form)"><input name="attributes"/>FORM</form>`,
            `<form id="f" onclick="${ran("click")}"><input name="localName"/><input name="closest"/><input name="remove"/>FORM</form>`,
        ]) {
            const book = await open({ "c1.xhtml": xhtml(form, "<style>@keyframes q{from{opacity:0}}</style>") }, { policy });
            await book.frame.locator("#f").click({ force: true });
            await book.page.waitForTimeout(200);
            await contained(book);
            await book.page.close();
        }
    });

    test(`an animation can't hide what it changes, ${mode}`, async () => {
        for (const [body, click] of [
            [`<svg ${svgNs}><image width="50" height="50">${decoy(`${outside}/image`)}</image></svg>`],
            [`<svg ${svgNs} id="s"><defs><a id="g">${decoy(`${outside}/used`)}<rect width="300" height="200"/></a></defs><use href="#g"/></svg>`, "#s"],
            [`<svg ${svgNs}><a>${decoy(`${outside}/form`)}<foreignObject width="300" height="200"><form xmlns="http://www.w3.org/1999/xhtml" id="f" style="width:300px;height:200px">TAP<input name="closest" style="display:none"/></form></foreignObject></a></svg>`, "#f"],
        ]) {
            const book = await open({ "c1.xhtml": xhtml(body) }, { policy });
            if (click) {
                await book.frame.locator(click).click({ force: true });
                await book.page.waitForTimeout(300);
            }
            await contained(book);
            await book.page.close();
        }
    });

    test(`links in SVG go to the app and never move the frame, ${mode}`, async () => {
        const link = '<a id="g" href="https://example.com/"><rect width="300" height="90"/></a>';
        const book = await open({ "c1.xhtml": xhtml(`<svg ${svgNs} id="s">${link}<use href="#g" y="100" id="u"/></svg>`) }, { policy });
        await book.frame.locator("#u").click({ force: true });
        await book.frame.locator("#g rect").click({ force: true });
        await book.frame.locator("#g").focus();
        await book.page.keyboard.press("Enter");
        await book.page.waitForTimeout(200);
        const { heard } = await contained(book);
        assert.deepEqual(heard.links, ["https://example.com/", "https://example.com/"]);
        await book.page.close();
    });

    test(`style sheets are read as the browser reads them, ${mode}`, async () => {
        for (const text of [
            `<!--url(a"b) {} .x{background:url(${outside}/cdo)} /*"*/`,
            `@charset "shift_jis";\n.y{content:"\u00c1\\"} .x{background:url(${outside}/charset)} /*"}*/`,
        ]) {
            const book = await open({ "c1.xhtml": xhtml('<div class="x">x</div>', '<link rel="stylesheet" href="s.css"/>'), "s.css": { type: "text/css", text } }, { policy });
            await contained(book);
            await book.page.close();
        }
    });

    test(`names that clash with the document's own don't stop a chapter, ${mode}`, async () => {
        const book = await open({ "c1.html": html(`<img name="head"><form name="createElement"></form><img name="documentElement"><p title="chek:%zz">text</p>`) }, { policy });
        await contained(book);
        await book.page.close();
    });
}

test("a chapter isn't laid out until its style sheets are read", async () => {
    // The second sheet is asked for only once the first is read, so without
    // the wait it comes after the reader's own script.
    const filler = Array.from({ length: 60_000 }, (_, i) => `.r${i} > b { color: rgb(${i % 255}, 0, 0) }`).join("\n");
    const book = await open({
        "c1.xhtml": xhtml("", '<link rel="stylesheet" href="s1.css"/>'),
        "s1.css": { type: "text/css", text: `@import "s2.css";\n${filler}` },
        "s2.css": { type: "text/css", text: `${filler}\np { font-size: 40px }` },
    }, {
        policy: true,
        // Notes in the frame what was there when the reader first set its own styles.
        init: () => {
            window.order = [];
            document.addEventListener("load", (event) => {
                if (event.target.localName === "link" && event.target.rel === "stylesheet") {
                    window.order.push("sheets");
                }
            }, true);
            new MutationObserver(() => {
                if (!window.order.includes("layout") && document.getElementById("chek-reader-preferences")) {
                    window.order.push("layout");
                }
            }).observe(document, { childList: true, subtree: true });
        },
    });
    assert.deepEqual(await book.frame.evaluate(() => window.order), ["sheets", "layout"]);
    await book.page.close();
});

test("a chapter whose frame couldn't be fetched says so, and opens when it's tried again", async () => {
    const chapter = (name) => xhtml(`<p>${name}</p>`);
    const book = await open({ "c1.xhtml": chapter("one"), "c2.xhtml": chapter("two"), "c3.xhtml": chapter("three") }, { policy: true });
    const { page } = book;
    const lose = (route) => route.abort();
    await page.route("**/frame.html", lose);
    await page.evaluate(() => view.next());
    await assert.rejects(page.evaluate(() => view.next()), /couldn't be loaded/);
    assert.equal(await page.evaluate(() => window.heard.place.locator.href), "c2.xhtml");
    await page.unroute("**/frame.html", lose);
    await page.evaluate(() => view.next());
    assert.equal(await page.evaluate(() => window.heard.place.locator.href), "c3.xhtml");
    await page.close();
});
