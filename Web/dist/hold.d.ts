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
export declare class ScrollHold {
    private readonly place;
    private held;
    constructor(place: () => HoldPlace);
    /** Puts the column with `put`, and again on each `restore`. */
    hold(put: () => void): void;
    /** Puts the column back after its pages change size. */
    restore(): void;
    /**
     * Lets go if the column was moved. A page above growing moves the page
     * alone, or the scroll alone when the browser makes up for it; only
     * scrolling moves both. Resizing the view can move both too, and says
     * nothing about the reader, so the next `restore` settles it. Places are rounded, so 2 pixels aren't a move.
     */
    check(): void;
    release(): void;
}
