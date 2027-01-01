/** A tag, comment or other construct, from its `<` to just after its `>`. */
export interface Tag {
    start: number;
    end: number;
    kind: "start" | "end" | "other";
    /** The element's name in lowercase, such as `img` or `mbp:pagebreak`. */
    name: string;
    selfClosing: boolean;
}
/** An attribute: its name in lowercase, and its value as written, without quotes. */
export type Attribute = [name: string, value: string | undefined];
/** Every tag in `text`, in order. */
export declare function tagsIn(text: string): Tag[];
/** The attributes of a start tag. */
export declare function attributesOf(tag: Tag, text: string): Attribute[];
/** A start tag written from its parts. */
export declare function startTag(name: string, attributes: Attribute[], selfClosing: boolean): string;
