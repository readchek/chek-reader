// What a comic asks its source for, and when, in a real browser. It's here,
// not in Web/test, because those tests have no browser. It reads the
// committed Web/dist, so build that first.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import playwright from "playwright";

const dist = new URL("../../../Web/dist/", import.meta.url);
const engine = playwright[process.env.READER_BROWSER ?? "webkit"];
let browser;

before(async () => {
    browser = await engine.launch();
});

after(async () => {
    await browser?.close();
});

/** Opens 12 pages of `width` by `height` whose loads wait for `window.answer(index)`. */
async function open({ width, height, sizes, start = 0, viewport = { width: 400, height: 600 } }) {
    const page = await browser.newPage({ viewport });
    await page.route("**/*", async (route) => {
        const { pathname, protocol } = new URL(route.request().url());
        if (protocol === "blob:") {
            // The page's pictures. WebKit reports these here, and Chromium doesn't.
            await route.continue();
        } else if (pathname === "/") {
            await route.fulfill({ contentType: "text/html", body: `<div id="comic" style="position: fixed; inset: 0"></div>` });
        } else {
            await route.fulfill({ contentType: "text/javascript", body: await readFile(new URL(pathname.slice(1), dist)) });
        }
    });
    await page.goto("http://reader.test/");
    await page.evaluate(async ({ width, height, sizes, start }) => {
        const { ComicView } = await import("/index.js");
        const canvas = Object.assign(document.createElement("canvas"), { width, height });
        canvas.getContext("2d").fillRect(0, 0, width, height);
        const picture = await new Promise((resolve) => canvas.toBlob(resolve));
        window.asked = [];
        const waiting = new Map();
        window.answer = (index) => waiting.get(index)(picture);
        const source = {
            count: 12,
            load: (index) => {
                window.asked.push(index);
                return new Promise((resolve) => waiting.set(index, resolve));
            },
            ...(sizes ? { size: async () => ({ width, height }) } : {}),
        };
        window.flows = [];
        const location = () => queueMicrotask(() => window.flows.push(window.view.currentFlow));
        window.view = new ComicView(document.getElementById("comic"), source, { location }, {}, start);
    }, { width, height, sizes, start });
    return page;
}

const asked = (page) => page.evaluate(() => [...window.asked].sort((a, b) => a - b));

test("a comic whose page sizes are known asks for the page it opens at, then the ones around it", async () => {
    const page = await open({ width: 200, height: 300, sizes: true, start: 7 });
    await page.waitForSelector(".chek-comic-stage");
    assert.deepEqual(await asked(page), [7]);
    await page.evaluate(() => window.answer(7));
    await page.waitForFunction(() => window.asked.length === 5);
    assert.deepEqual(await asked(page), [6, 7, 8, 9, 10]);
    await page.close();
});

test("a comic whose page sizes aren't known loads a few pages to tell", async () => {
    const page = await open({ width: 200, height: 300, sizes: false });
    await page.waitForFunction(() => window.asked.length === 6);
    assert.deepEqual(await asked(page), [0, 1, 2, 3, 4, 5]);
    assert.equal(await page.evaluate(() => document.querySelector(".chek-comic-stage")), null);
    await page.evaluate(() => [0, 1, 2, 3, 4, 5].forEach(window.answer));
    await page.waitForSelector(".chek-comic-stage img[src]");
    await page.close();
});

test("a strip whose page sizes are known scrolls, each page at its own shape before it loads", async () => {
    const page = await open({ width: 100, height: 400, sizes: true });
    await page.waitForSelector(".chek-comic-strip");
    const shape = await page.evaluate(() => {
        const box = document.querySelector("[data-page='1']").getBoundingClientRect();
        return Math.round(box.height / box.width);
    });
    assert.equal(shape, 4);
    await page.close();
});

test("a strip opened in a window wide enough for two pages is never taken for pages", async () => {
    const page = await open({ width: 100, height: 400, sizes: false, viewport: { width: 900, height: 600 } });
    await page.waitForFunction(() => window.asked.length === 6);
    // Two frames, so the view has been told its size.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.equal(await page.evaluate(() => document.querySelector(".chek-comic-stage")), null);
    await page.evaluate(() => [0, 1, 2, 3, 4, 5].forEach(window.answer));
    await page.waitForSelector(".chek-comic-strip");
    assert.deepEqual(await page.evaluate(() => [...new Set(window.flows)]), ["scrolled"]);
    await page.close();
});

test("one page that never comes doesn't keep the others from showing", async () => {
    for (const [height, shown] of [[300, ".chek-comic-stage img[src]"], [800, ".chek-comic-strip img[src]"]]) {
        const page = await open({ width: 200, height, sizes: false, viewport: { width: 900, height: 600 } });
        await page.waitForFunction(() => window.asked.length === 6);
        await page.evaluate(() => [0, 1, 2, 3, 5].forEach(window.answer));
        await page.waitForSelector(shown, { timeout: 10_000 });
        await page.close();
    }
});
