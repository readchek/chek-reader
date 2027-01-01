// Chek Reader for the web: the same reading engine as the Swift package,
// for any web app. It draws pages into an element you give it, and leaves
// controls, storage and networking to the app.

export { type Locator, comicLocator, comicPageIndex, pageHref, pdfHref, pdfLocator, pdfPageIndex } from "./locator.js";
export { nextScreen, previousScreen, screenPages, screenStart } from "./spreads.js";
export { type Edge, type PageSize, type PagedPlace, type Turn, looksLikeStrip, turn } from "./flow.js";
export {
    type ComicEnds,
    type ComicEvents,
    type ComicFlow,
    type ComicLocation,
    type ComicOptions,
    ComicView,
    type PageSource,
    type ReadingDirection,
    type Spreads,
} from "./comic.js";
export { pictureSize } from "./image.js";
export type { BookMetadata, Publication, ReadingOrderItem, TocItem } from "./publication.js";
export { DrmError, Epub, EpubError } from "./epub.js";
export { FictionBook, FictionBookError } from "./fb2.js";
export { KindleBook, MobiError } from "./mobi.js";
export { TextBook } from "./text.js";
export { XmlError } from "./xml.js";
export {
    type BookEvents,
    type BookLocation,
    type BookOptions,
    BookView,
} from "./book.js";
export { type BookPreferences, defaultBookPreferences } from "./preferences.js";
export { type ByteSource, ZipError } from "./zip.js";
