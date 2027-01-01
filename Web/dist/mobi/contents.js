// A book's contents: a flat list with depths, nested.
/** Nests entries by depth. Ones deeper than 32 stay at that depth, so a hostile book can't nest without bound. */
export function nested(entries) {
    const roots = [];
    const open = [];
    for (const { title, href, depth: written } of entries) {
        const depth = Math.min(Math.max(written, 0), 32);
        while (open.length > 0 && open[open.length - 1].depth >= depth) {
            open.pop();
        }
        const item = { title, href, children: [] };
        (open[open.length - 1]?.item.children ?? roots).push(item);
        open.push({ item, depth });
    }
    return roots;
}
