/** Where a scrolled column is: how far it's scrolled, how far the held page is from the top of the view, and the view's size. */
export interface HoldPlace {
    scroll: number;
    page: number;
    width: number;
    height: number;
}

/**
 * Keeps a scrolled column where it was opened while pages above load and
 * take their real heights, until the reader moves it.
 *
 * The browser doesn't say who scrolled. Keys, a scroll bar, a screen reader
 * and an app's own buttons all end in the same event, so a column that is
 * somewhere other than where it was put has been moved, and is let go.
 */
export class ScrollHold {
    private held: { put: () => void; at: HoldPlace } | undefined;

    constructor(private readonly place: () => HoldPlace) {}

    /** Puts the column with `put`, and again on each `restore`. */
    hold(put: () => void) {
        put();
        this.held = { put, at: this.place() };
    }

    /** Puts the column back after its pages change size. */
    restore() {
        if (this.held) this.hold(this.held.put);
    }

    /**
     * Lets go if the column was moved. A page above growing moves the page
     * alone, or the scroll alone when the browser makes up for it; only
     * scrolling moves both. Resizing the view can move both too, and says
     * nothing about the reader, so the next `restore` settles it. Places are rounded, so 2 pixels aren't a move.
     */
    check() {
        if (!this.held) return;
        const now = this.place();
        const { at } = this.held;
        if (now.width !== at.width || now.height !== at.height) return;
        if (Math.abs(now.scroll - at.scroll) > 2 && Math.abs(now.page - at.page) > 2) this.release();
    }

    release() {
        this.held = undefined;
    }
}
