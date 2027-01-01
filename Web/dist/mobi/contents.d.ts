import type { TocItem } from "../publication.js";
export interface ContentsEntry {
    title: string;
    href: string;
    depth: number;
}
/** Nests entries by depth. Ones deeper than 32 stay at that depth, so a hostile book can't nest without bound. */
export declare function nested(entries: ContentsEntry[]): TocItem[];
