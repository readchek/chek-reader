// How books are shown. Apart from the view, so an app can keep a person's
// settings without loading the code that draws books.

/** Reading settings, as the Swift package's ReaderPreferences. */
export interface BookPreferences {
    /** Text size relative to the publication's, where 1 is unchanged. */
    fontScale: number;
    /** `default` keeps the publication's colors. */
    theme: "default" | "light" | "sepia" | "dark";
    /** `default` keeps the publication's fonts. */
    font: "default" | "serif" | "sans";
    /** Line height as a multiple of the text size; 0 keeps the publication's. */
    lineHeight: number;
    /** Multiplies the page margins; 1 keeps the standard ones. */
    marginScale: number;
}

export const defaultBookPreferences: BookPreferences = {
    fontScale: 1,
    theme: "default",
    font: "default",
    lineHeight: 0,
    marginScale: 1,
};
