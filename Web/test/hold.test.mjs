import assert from "node:assert/strict";
import { test } from "node:test";
import { ScrollHold } from "../dist/hold.js";

// A column of pages, as the browser would lay it out: `above` is the height
// of what comes before the held page.
function column(above) {
    const state = { above, scroll: 0, width: 900 };
    const hold = new ScrollHold(() => ({ scroll: state.scroll, page: state.above - state.scroll, width: state.width, height: 700 }));
    hold.hold(() => (state.scroll = state.above));
    return { state, hold };
}

test("a page above growing puts the column back", () => {
    const { state, hold } = column(1000);
    state.above = 1600;
    hold.check();
    hold.restore();
    assert.equal(state.scroll, 1600);
});

test("the browser making up for the growth isn't a move", () => {
    const { state, hold } = column(1000);
    state.above = 1600;
    state.scroll = 1600;
    hold.check();
    state.above = 1700;
    hold.restore();
    assert.equal(state.scroll, 1700);
});

test("scrolling lets go, whatever scrolled", () => {
    const { state, hold } = column(1000);
    state.scroll = 1500;
    hold.check();
    state.above = 1600;
    hold.restore();
    assert.equal(state.scroll, 1500);
});

test("resizing the view isn't a move, even when it scrolls the column", () => {
    const { state, hold } = column(1000);
    state.width = 500;
    state.above = 600;
    state.scroll = 550;
    hold.check();
    hold.restore();
    assert.equal(state.scroll, 600);
});
