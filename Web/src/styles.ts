// Style sheets for the views, added as constructed ones, which a content
// security policy without 'unsafe-inline' still allows, where a <style>
// element isn't.

// By document, since a constructed sheet works only in the one it's made in.
const sheets = new WeakMap<Document, Map<string, CSSStyleSheet>>();

/** Adds `styles` where `element` is: its shadow root, or else its document, once. */
export function adoptStyles(element: HTMLElement, styles: string): void {
    const document = element.ownerDocument;
    const root = element.getRootNode();
    // An element that isn't on the page yet has itself or a parent as its root.
    const target = "adoptedStyleSheets" in root ? (root as Document | ShadowRoot) : document;
    let made = sheets.get(document);
    if (!made) {
        made = new Map();
        sheets.set(document, made);
    }
    let sheet = made.get(styles);
    if (!sheet) {
        sheet = new (document.defaultView ?? window).CSSStyleSheet();
        sheet.replaceSync(styles);
        made.set(styles, sheet);
    }
    if (!target.adoptedStyleSheets.includes(sheet)) {
        target.adoptedStyleSheets = [...target.adoptedStyleSheets, sheet];
    }
}
