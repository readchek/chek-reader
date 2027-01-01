/**
 * Decides what a reference becomes. `sheet` is true when the reference
 * is an `@import`, which loads CSS. Returning null refuses it.
 */
export type CssRewrite = (href: string, sheet: boolean) => string | null;
/**
 * Rewrites every reference in `css`, a style sheet or the value of a
 * `style` attribute, with `rewrite`. A reference it refuses becomes
 * `about:invalid`, which loads nothing.
 */
export declare function rewriteCss(source: string, rewrite: CssRewrite): string;
